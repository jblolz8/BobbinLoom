import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../src/engine/imageDefaults";
import type { ProviderConnection } from "../src/schemas";
import { executeImagePromptAndRender } from "../src/server/imagePipeline";
import {
  clearImageProgress,
  readImageProgress,
} from "../src/server/imageProgress";
import {
  A1111_IMAGE_PROMPT_CAP,
  A1111Provider,
  FORGE_COUPLE_BACKGROUND_WEIGHT,
  forgeCoupleMapping,
  promptGroups,
} from "../src/server/imageProvider/a1111Provider";
import { clearForgeCoupleCache } from "../src/server/imageProvider/shared";
import { TimeoutError } from "../src/server/provider/openaiClient";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import { makePng } from "./helpers/pngBuilder";

const A1111_BASE = "http://127.0.0.1:7860";
const SCRIPT_INFO_URL = `${A1111_BASE}/sdapi/v1/script-info`;
const PROGRESS_URL = `${A1111_BASE}/sdapi/v1/progress?skip_current_image=true`;
const TXT2IMG_URL = `${A1111_BASE}/sdapi/v1/txt2img`;
const INTERRUPT_URL = `${A1111_BASE}/sdapi/v1/interrupt`;
const A1111_CONN_ID = "a1111_forge_couple_test";

const PNG_B64 = makePng("forge-couple-test-fixture").toString("base64");

type FetchCall = {
  method: string;
  url: string;
  signal: AbortSignal | null;
  body?: Record<string, unknown>;
};

function makeConn(
  overrides: Partial<ProviderConnection> = {},
): ProviderConnection {
  return {
    id: A1111_CONN_ID,
    label: "Local WebUI",
    baseUrl: A1111_BASE,
    model: "sd_xl_base_1.0.safetensors",
    temperature: 0.8,
    maxTokens: 1200,
    contextWindow: 32768,
    kind: "image",
    apiStyle: "a1111",
    ...overrides,
  };
}

function makeConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: A1111_CONN_ID,
    label: "Local WebUI",
    baseUrl: A1111_BASE,
    apiKey: "",
    model: "sd_xl_base_1.0.safetensors",
    temperature: 0.8,
    maxTokens: 1200,
    contextWindow: 32768,
    maxRetries: 1,
    timeoutMs: 600_000,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeAbortError(): Error {
  return Object.assign(new Error("The operation was aborted"), {
    name: "AbortError",
  });
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function stubFetch(
  handler: (call: FetchCall) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    const call: FetchCall = {
      method: String(init.method ?? "GET"),
      url: String(input),
      signal: init.signal ?? null,
    };
    if (typeof init.body === "string") {
      call.body = JSON.parse(init.body) as Record<string, unknown>;
    }
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe("A1111Provider — Forge Couple & abort lifecycle", () => {
  beforeEach(() => {
    clearForgeCoupleCache();
  });

  afterEach(() => {
    clearImageProgress(A1111_CONN_ID);
  });

  it("BUG-113: a1111Provider_preAbortedSignal_skipsProbingPollingAndLeavesProgressClean", async () => {
    // Arrange
    const controller = new AbortController();
    controller.abort();

    const cfg = makeConfig();
    const conn = makeConn();
    let allowFollowUp = false;

    const { fetchImpl, calls } = stubFetch((call) => {
      if (!allowFollowUp) {
        if (call.signal?.aborted) {
          return Promise.reject(makeAbortError());
        }
        if (call.url === SCRIPT_INFO_URL) {
          return jsonResponse({ detail: "unexpected probe" }, 500);
        }
        if (call.url === PROGRESS_URL) {
          return jsonResponse({ progress: 0.1 });
        }
        if (call.url === TXT2IMG_URL) {
          return jsonResponse({
            images: [PNG_B64],
            info: JSON.stringify({ seed: 1 }),
          });
        }
        if (call.url === INTERRUPT_URL) {
          return jsonResponse({});
        }
        return jsonResponse({ detail: "Not Found" }, 404);
      }

      if (call.url === SCRIPT_INFO_URL) {
        return jsonResponse([{ name: "Forge Couple", is_alwayson: true }]);
      }
      if (call.url === PROGRESS_URL) {
        return jsonResponse({ progress: 0.5 });
      }
      if (call.url === TXT2IMG_URL) {
        return jsonResponse({
          images: [PNG_B64],
          info: JSON.stringify({ seed: 42 }),
        });
      }
      return jsonResponse({ detail: "Not Found" }, 404);
    });

    // Act & Assert — Step 1: direct A1111Provider call with pre-aborted signal
    const step1Error = await new A1111Provider(cfg, conn, fetchImpl)
      .generateImage({
        prompt: "scene, 1boy 1girl | 1girl, red hair | 1boy, dark coat",
        onProgress: () => {},
        signal: controller.signal,
      })
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(step1Error).not.toBeNull();
    const step1Message =
      step1Error instanceof Error
        ? `${step1Error.name} ${step1Error.message}`
        : String(step1Error);
    expect(step1Message).toMatch(/abort/i);
    expect(calls).toHaveLength(0);

    // Act & Assert — Step 2: executeImagePromptAndRender with pre-aborted signal
    const step2Result = await executeImagePromptAndRender({
      body: {
        promptOverride: "scene | 1girl | 1boy",
        negativeOverride: "blurry",
      },
      rawBody: null,
      imageConn: conn,
      promptConfig: null,
      settings: { ...DEFAULT_IMAGE_GENERATION_SETTINGS },
      buildPromptContext: () => ({
        settings: { ...DEFAULT_IMAGE_GENERATION_SETTINGS },
        input: { messageContent: "" },
      }),
      imageProvider: new A1111Provider(cfg, conn, fetchImpl),
      fetchImpl,
      signal: controller.signal,
      promptErrorFallback: "prompt failed",
      renderErrorFallback: "render failed",
    });

    expect(step2Result).toEqual({ ok: false, aborted: true });
    expect(calls).toHaveLength(0);
    expect(readImageProgress(conn.id)).toEqual({ active: false });

    // Act & Assert — Step 3: un-aborted follow-up on same baseUrl still probes & enables Forge Couple
    allowFollowUp = true;
    const freshController = new AbortController();

    await new A1111Provider(cfg, conn, fetchImpl).generateImage({
      prompt: "scene, 1boy 1girl | 1girl, red hair | 1boy, dark coat",
      onProgress: () => {},
      signal: freshController.signal,
    });

    expect(calls.some((call) => call.url === SCRIPT_INFO_URL)).toBe(true);
    const txt2imgCall = calls.find((call) => call.url === TXT2IMG_URL);
    expect(txt2imgCall).toBeDefined();
    const alwayson = txt2imgCall?.body?.alwayson_scripts as
      | Record<string, unknown>
      | undefined;
    expect(alwayson?.["Forge Couple"]).toBeDefined();
  });

  it("BUG-113: a1111Provider_abortDuringForgeCoupleProbeThenFollowUpRender_abortsCleanlyWithoutPoisoningCache", async () => {
    // Arrange
    const controller = new AbortController();
    const cfg = makeConfig();
    const conn = makeConn();
    const probeStarted = createDeferred<void>();
    const probeDeferred = createDeferred<Response>();
    const probeState: { signal: AbortSignal | null } = { signal: null };
    let phase: "aborting" | "followup" = "aborting";

    const { fetchImpl, calls } = stubFetch((call) => {
      if (call.url === SCRIPT_INFO_URL) {
        if (phase === "aborting") {
          probeState.signal = call.signal;
          probeStarted.resolve();
          if (call.signal?.aborted) {
            return Promise.reject(makeAbortError());
          }
          call.signal?.addEventListener(
            "abort",
            () => probeDeferred.reject(makeAbortError()),
            { once: true },
          );
          return probeDeferred.promise;
        }
        return jsonResponse([{ name: "Forge Couple", is_alwayson: true }]);
      }

      if (call.signal?.aborted) {
        return Promise.reject(makeAbortError());
      }
      if (call.url === PROGRESS_URL) {
        return jsonResponse({ progress: 0.25 });
      }
      if (call.url === TXT2IMG_URL) {
        return jsonResponse({
          images: [PNG_B64],
          info: JSON.stringify({ seed: 777 }),
        });
      }
      if (call.url === INTERRUPT_URL) {
        return jsonResponse({});
      }
      return jsonResponse({ detail: "Not Found" }, 404);
    });

    // Act — Step 1: abort while /sdapi/v1/script-info probe is in flight
    const step1Promise = executeImagePromptAndRender({
      body: {
        promptOverride: "rainy street | 1girl, red hair | 1boy, dark coat",
        negativeOverride: "",
      },
      rawBody: null,
      imageConn: conn,
      promptConfig: null,
      settings: { ...DEFAULT_IMAGE_GENERATION_SETTINGS },
      buildPromptContext: () => ({
        settings: { ...DEFAULT_IMAGE_GENERATION_SETTINGS },
        input: { messageContent: "" },
      }),
      imageProvider: new A1111Provider(cfg, conn, fetchImpl),
      fetchImpl,
      signal: controller.signal,
      promptErrorFallback: "prompt failed",
      renderErrorFallback: "render failed",
    });

    await probeStarted.promise;
    controller.abort();
    await Promise.resolve();
    await Promise.resolve();

    const wasProbeAborted = Boolean(probeState.signal?.aborted);
    if (!wasProbeAborted) {
      // Fail fast without waiting for the 5s FORGE_COUPLE_TIMEOUT_MS timer.
      probeDeferred.reject(new Error("probe-did-not-receive-abort"));
    }

    const step1Result = await step1Promise;
    const step1NonProbeCalls = calls.filter(
      (call) =>
        call.url === PROGRESS_URL ||
        call.url === TXT2IMG_URL ||
        call.url === INTERRUPT_URL,
    );

    // Assert — Step 1
    expect(wasProbeAborted).toBe(true);
    expect(step1Result).toEqual({ ok: false, aborted: true });
    expect(readImageProgress(conn.id)).toEqual({ active: false });
    expect(step1NonProbeCalls).toHaveLength(0);

    // Act — Step 2: un-aborted follow-up render on same connection / baseUrl
    phase = "followup";
    const followUpController = new AbortController();
    await new A1111Provider(cfg, conn, fetchImpl).generateImage({
      prompt: "rainy street | 1girl, red hair | 1boy, dark coat",
      signal: followUpController.signal,
    });

    // Assert — Step 2: /script-info probed again (cache not poisoned) & Forge Couple attached
    const scriptInfoCalls = calls.filter(
      (call) => call.url === SCRIPT_INFO_URL,
    );
    expect(scriptInfoCalls).toHaveLength(2);

    const txt2imgCalls = calls.filter((call) => call.url === TXT2IMG_URL);
    expect(txt2imgCalls).toHaveLength(1);
    const alwayson = txt2imgCalls[0].body?.alwayson_scripts as
      | Record<string, unknown>
      | undefined;
    expect(alwayson?.["Forge Couple"]).toBeDefined();
  });

  it("a1111Provider_forgeCoupleCrossingPromptCap_keepsGroupCountAlignedWithMapping [control below cap (9,995 chars after separator normalization)]", async () => {
    const prompt = `scene | ${"a".repeat(9_980)} | 1boy`;
    const { fetchImpl, calls } = stubFetch((call) => {
      if (call.url === SCRIPT_INFO_URL) {
        return jsonResponse([{ name: "Forge Couple", is_alwayson: true }]);
      }
      if (call.url === TXT2IMG_URL) {
        return jsonResponse({
          images: [PNG_B64],
          info: JSON.stringify({ seed: 100 }),
        });
      }
      return jsonResponse({ detail: "Not Found" }, 404);
    });
    const provider = new A1111Provider(makeConfig(), makeConn(), fetchImpl);

    await provider.generateImage({ prompt });

    const txt2imgCall = calls.find((call) => call.url === TXT2IMG_URL);
    expect(txt2imgCall).toBeDefined();
    const body = txt2imgCall?.body;
    expect(body).toBeDefined();
    expect(typeof body?.prompt).toBe("string");
    const sentPrompt = body?.prompt as string;
    expect(sentPrompt.length).toBeLessThanOrEqual(A1111_IMAGE_PROMPT_CAP);

    const alwayson = body?.alwayson_scripts as
      | Record<string, { args: unknown[] }>
      | undefined;
    const forgeCouple = alwayson?.["Forge Couple"];
    expect(forgeCouple).toBeDefined();
    const args = forgeCouple!.args;
    const sep = args[3];
    const mapping = args[7] as number[][];
    expect(typeof sep).toBe("string");
    expect(mapping).toHaveLength(3);
    expect(sentPrompt.split(sep as string)).toHaveLength(3);
    expect(promptGroups(sentPrompt)).toHaveLength(3);
  });

  it.each([
    {
      label: "compact '|' expansion crossing 10,000 cap (10,000 -> 10,004)",
      prompt: `scene|${"a".repeat(9_992)}|b`,
      requireForgeCouple: false,
    },
    {
      label: "delimiter ' | ' before group 3 straddling index 9,998..10,001",
      prompt: `scene | ${"a".repeat(9_991)} | 1boy, standing`,
      requireForgeCouple: false,
    },
    {
      label: "4 groups where group 4 starts past index 10,000",
      prompt: `scene | ${"a".repeat(5_000)} | ${"b".repeat(5_000)} | 1girl, hat`,
      requireForgeCouple: false,
    },
  ])(
    "BUG-114: a1111Provider_forgeCoupleCrossingPromptCap_keepsGroupCountAlignedWithMapping [$label]",
    async ({ prompt, requireForgeCouple }) => {
      // Arrange
      const { fetchImpl, calls } = stubFetch((call) => {
        if (call.url === SCRIPT_INFO_URL) {
          return jsonResponse([{ name: "Forge Couple", is_alwayson: true }]);
        }
        if (call.url === TXT2IMG_URL) {
          return jsonResponse({
            images: [PNG_B64],
            info: JSON.stringify({ seed: 100 }),
          });
        }
        return jsonResponse({ detail: "Not Found" }, 404);
      });
      const provider = new A1111Provider(makeConfig(), makeConn(), fetchImpl);

      // Act
      await provider.generateImage({ prompt });

      // Assert
      const txt2imgCall = calls.find((call) => call.url === TXT2IMG_URL);
      expect(txt2imgCall).toBeDefined();
      const body = txt2imgCall?.body;
      expect(body).toBeDefined();

      expect(typeof body?.prompt).toBe("string");
      const sentPrompt = body?.prompt as string;
      expect(sentPrompt.length).toBeLessThanOrEqual(A1111_IMAGE_PROMPT_CAP);

      const alwayson = body?.alwayson_scripts as
        | Record<string, { args: unknown[] }>
        | undefined;
      const forgeCouple = alwayson?.["Forge Couple"];

      if (requireForgeCouple) {
        expect(forgeCouple).toBeDefined();
      }

      if (forgeCouple) {
        const args = forgeCouple.args;
        const sep = args[3];
        const mapping = args[7] as number[][];
        expect(typeof sep).toBe("string");
        expect(Array.isArray(mapping)).toBe(true);
        expect(mapping.length).toBeGreaterThanOrEqual(3);
        expect(sentPrompt.split(sep as string)).toHaveLength(mapping.length);
        expect(promptGroups(sentPrompt)).toHaveLength(mapping.length);
        if (requireForgeCouple) {
          expect(mapping).toHaveLength(3);
        }
      }
    },
  );

  it("a1111Provider_forgeCoupleMappingScaleSweep_conservesUnitCanvasTilingWithoutDrift", () => {
    const violations: string[] = [];

    for (const direction of ["Horizontal", "Vertical"] as const) {
      for (let groupCount = 2; groupCount <= 65; groupCount += 1) {
        // Act
        const boxes = forgeCoupleMapping(direction, groupCount);

        // Assert every invariant natively in the hot loop (zero Chai wrapper overhead)
        if (boxes.length !== groupCount) {
          violations.push(
            `${direction}/${groupCount}: expected ${groupCount} boxes, got ${boxes.length}`,
          );
          continue;
        }
        const bg = boxes[0];
        if (
          bg.length !== 5 ||
          bg[0] !== 0 ||
          bg[1] !== 1 ||
          bg[2] !== 0 ||
          bg[3] !== 1 ||
          bg[4] !== FORGE_COUPLE_BACKGROUND_WEIGHT
        ) {
          violations.push(
            `${direction}/${groupCount}: invalid background box ${JSON.stringify(bg)}`,
          );
        }

        let sumSpan = 0;
        for (let i = 1; i < groupCount; i += 1) {
          const box = boxes[i];
          if (box.length !== 5) {
            violations.push(
              `${direction}/${groupCount}[${i}]: expected 5 elements, got ${box.length}`,
            );
            continue;
          }
          const [x1, x2, y1, y2, weight] = box;
          if (
            !Number.isFinite(x1) ||
            !Number.isFinite(x2) ||
            !Number.isFinite(y1) ||
            !Number.isFinite(y2) ||
            !Number.isFinite(weight) ||
            x1 < 0 ||
            x1 > 1 ||
            x2 < 0 ||
            x2 > 1 ||
            y1 < 0 ||
            y1 > 1 ||
            y2 < 0 ||
            y2 > 1 ||
            x2 < x1 ||
            y2 < y1 ||
            weight !== 1
          ) {
            violations.push(
              `${direction}/${groupCount}[${i}]: invalid box ${JSON.stringify(box)}`,
            );
          }

          if (direction === "Horizontal") {
            if (i === 1 && x1 !== 0) {
              violations.push(
                `${direction}/${groupCount}: first slice x1=${x1} !== 0`,
              );
            }
            if (i === groupCount - 1 && x2 !== 1) {
              violations.push(
                `${direction}/${groupCount}: last slice x2=${x2} !== 1`,
              );
            }
            if (i >= 2 && boxes[i - 1][1] !== x1) {
              violations.push(
                `${direction}/${groupCount}[${i}]: seam drift ${boxes[i - 1][1]} !== ${x1}`,
              );
            }
            sumSpan += x2 - x1;
          } else {
            if (i === 1 && y1 !== 0) {
              violations.push(
                `${direction}/${groupCount}: first slice y1=${y1} !== 0`,
              );
            }
            if (i === groupCount - 1 && y2 !== 1) {
              violations.push(
                `${direction}/${groupCount}: last slice y2=${y2} !== 1`,
              );
            }
            if (i >= 2 && boxes[i - 1][3] !== y1) {
              violations.push(
                `${direction}/${groupCount}[${i}]: seam drift ${boxes[i - 1][3]} !== ${y1}`,
              );
            }
            sumSpan += y2 - y1;
          }
        }

        if (Math.abs(sumSpan - 1) > 1e-12) {
          violations.push(
            `${direction}/${groupCount}: span conservation drift ${sumSpan}`,
          );
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("a1111Provider_internalTimeout_throwsTimeoutErrorAndSendsInterrupt", async () => {
    const interruptFired = createDeferred<void>();
    const { fetchImpl, calls } = stubFetch((call) => {
      if (call.url === TXT2IMG_URL) {
        const pending = createDeferred<Response>();
        call.signal?.addEventListener(
          "abort",
          () => pending.reject(makeAbortError()),
          { once: true },
        );
        return pending.promise;
      }
      if (call.url === INTERRUPT_URL) {
        interruptFired.resolve();
        return jsonResponse({});
      }
      return jsonResponse({ detail: "Not Found" }, 404);
    });

    const controller = new AbortController();
    const provider = new A1111Provider(
      makeConfig({ timeoutMs: 25 }),
      makeConn(),
      fetchImpl,
    );

    let caught: unknown;
    try {
      await provider.generateImage({
        prompt: "solo portrait",
        signal: controller.signal,
      });
    } catch (error) {
      caught = error;
    }

    await interruptFired.promise;
    expect(caught).toBeInstanceOf(TimeoutError);
    expect((caught as Error).message).toMatch(/timed out/i);
    const interruptCalls = calls.filter((c) => c.url === INTERRUPT_URL);
    expect(interruptCalls).toHaveLength(1);
  });

  it("a1111Provider_hungProgressPoll_abortsProgressSignalImmediatelyOnSettle", async () => {
    const progressStarted = createDeferred<void>();
    const progressState: { signal: AbortSignal | null } = { signal: null };
    const txt2imgDeferred = createDeferred<Response>();

    const { fetchImpl } = stubFetch((call) => {
      if (call.url === PROGRESS_URL) {
        progressState.signal = call.signal;
        progressStarted.resolve();
        const hung = createDeferred<Response>();
        call.signal?.addEventListener(
          "abort",
          () => hung.reject(makeAbortError()),
          { once: true },
        );
        return hung.promise;
      }
      if (call.url === TXT2IMG_URL) {
        return txt2imgDeferred.promise;
      }
      return jsonResponse({ detail: "Not Found" }, 404);
    });

    const provider = new A1111Provider(makeConfig(), makeConn(), fetchImpl);
    const renderPromise = provider.generateImage({
      prompt: "solo portrait",
      onProgress: () => {},
    });

    await progressStarted.promise;
    expect(progressState.signal?.aborted).toBe(false);

    txt2imgDeferred.resolve(
      jsonResponse({
        images: [PNG_B64],
        info: JSON.stringify({ seed: 12 }),
      }),
    );
    await renderPromise;

    expect(progressState.signal?.aborted).toBe(true);
  });
});
