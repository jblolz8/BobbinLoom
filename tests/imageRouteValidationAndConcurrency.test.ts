import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../src/engine/imageDefaults";
import type {
  ImageGenerationSettings,
  MessageImage,
  Playthrough,
} from "../src/schemas";
import { saveAppSettings } from "../src/server/appSettingsStore";
import { decodeBase64UploadToWebp } from "../src/server/imagePipeline";
import { readImageProgress } from "../src/server/imageProgress";
import { clearForgeCoupleCache } from "../src/server/imageProvider/shared";
import { isPendingImagePinned, saveImageBytes } from "../src/server/imageStore";
import { loadSharp, transcodeToWebp } from "../src/server/imageTranscode";
import { ProviderManager } from "../src/server/providerManager";
import {
  createConnection,
  deleteConnection,
  type ProviderConnectionDraft,
} from "../src/server/providerRegistry";
import { imageRoutes } from "../src/server/routes/images";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import {
  getPlaythroughRecord,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  cleanupTempDirs,
  imageRef,
  pngBytes,
  tempDir,
  writePlaythroughWithImages,
} from "./helpers/imageFixtures";

afterEach(cleanupTempDirs);
beforeEach(() => clearForgeCoupleCache());

type RecordedCall = {
  url: string;
  body: Record<string, unknown> | undefined;
};

type HarnessOptions = {
  imageApiStyle?: "a1111" | "venice" | "openai";
  imageBaseUrl?: string;
  imageLabel?: string;
  imageSeed?: number;
  imageVariants?: number;
  imageSettings?: Partial<ImageGenerationSettings>;
  customFetch?: (
    href: string,
    body: Record<string, unknown> | undefined,
  ) => Promise<Response | undefined>;
};

type MalformedRouteCase = {
  label: string;
  buildUrl: (ids: {
    playthroughId: string;
    messageId: string;
    characterId: string;
  }) => string;
  payload: unknown;
};

const MALFORMED_BODY_CASES: MalformedRouteCase[] = [
  {
    label: "scene prompt with non-int seed string",
    buildUrl: ({ playthroughId, messageId }) =>
      `/api/playthroughs/${playthroughId}/messages/${messageId}/image/prompt`,
    payload: { seed: "not-an-int" },
  },
  {
    label: "scene prompt with negative promptDurationMs",
    buildUrl: ({ playthroughId, messageId }) =>
      `/api/playthroughs/${playthroughId}/messages/${messageId}/image/prompt`,
    payload: { promptDurationMs: -1 },
  },
  {
    label: "scene generate with non-integer seed float",
    buildUrl: ({ playthroughId, messageId }) =>
      `/api/playthroughs/${playthroughId}/messages/${messageId}/image`,
    payload: { seed: 1.5 },
  },
  {
    label: "scene generate with top-level JSON array",
    buildUrl: ({ playthroughId, messageId }) =>
      `/api/playthroughs/${playthroughId}/messages/${messageId}/image`,
    payload: [],
  },
  {
    label: "portrait prompt with string includeStoryContext",
    buildUrl: ({ playthroughId, characterId }) =>
      `/api/playthroughs/${playthroughId}/characters/${characterId}/portrait/prompt`,
    payload: { includeStoryContext: "yes" },
  },
  {
    label: "portrait generate with numeric promptOverride",
    buildUrl: ({ playthroughId, characterId }) =>
      `/api/playthroughs/${playthroughId}/characters/${characterId}/portrait/generate`,
    payload: { promptOverride: 123 },
  },
  {
    label: "portrait generate with string seed",
    buildUrl: ({ playthroughId, characterId }) =>
      `/api/playthroughs/${playthroughId}/characters/${characterId}/portrait/generate`,
    payload: { seed: "42" },
  },
];

describe("imageRoutes validation", () => {
  it.each(MALFORMED_BODY_CASES)(
    "BUG-109: imageRoutes_malformedGenerateAndPortraitBodies_return400WithNoSideEffects ($label)",
    async (testCase) => {
      // Arrange
      const h = createHarness();
      const pt = seedDetailedCharacter(h.dataDir, h.playthrough);
      const msgId = pt.messages[0].id;
      const charId = "char_mira";

      // Act
      const res = await postJson(
        h.app,
        testCase.buildUrl({
          playthroughId: pt.id,
          messageId: msgId,
          characterId: charId,
        }),
        testCase.payload,
      );

      // Assert
      expect(res.statusCode).toBe(400);
      const json = res.json() as { error?: unknown };
      expect(typeof json.error).toBe("string");
      expect((json.error as string).length).toBeGreaterThan(0);
      expect(h.calls).toHaveLength(0);

      const persisted = getPlaythroughRecord(h.dataDir, pt.id);
      expect(persisted).not.toBeNull();
      expect(persisted?.messages[0].images).toBeUndefined();
      const persistedChar = persisted?.characters.find((c) => c.id === charId);
      expect(persistedChar?.avatars).toBeUndefined();
      expect(persistedChar?.avatarFile).toBeUndefined();
      expect(storedFiles(h.imagesDir)).toEqual([]);
      expect(storedFiles(playthroughImagesDir(h.dataDir, pt.id))).toEqual([]);
    },
  );
});

describe("imagePipeline seed zero handling", () => {
  it("imagePipeline_seedZero_preservedAsDeterministicOnA1111AndOmittedAsRandomOnVenice", async () => {
    // Case A: A1111 preserves seed: 0 as an explicit deterministic seed
    const a1111PngB64 = pngBytes("a1111-seed-zero").toString("base64");
    const a1111Harness = createHarness({
      imageApiStyle: "a1111",
      imageBaseUrl: "http://127.0.0.1:7860",
      imageLabel: "A1111 Seed Zero",
      imageSeed: 999,
      customFetch: async (href) => {
        if (href.endsWith("/sdapi/v1/txt2img")) {
          return new Response(
            JSON.stringify({
              images: [a1111PngB64],
              info: JSON.stringify({ seed: 0 }),
            }),
            { status: 200 },
          );
        }
        return undefined;
      },
    });
    const a1111MsgId = a1111Harness.playthrough.messages[0].id;

    const a1111Res = await postJson(
      a1111Harness.app,
      `/api/playthroughs/${a1111Harness.playthrough.id}/messages/${a1111MsgId}/image`,
      { seed: 0, promptOverride: "p", negativeOverride: "n" },
    );

    expect(a1111Res.statusCode).toBe(200);
    const txt2imgCall = a1111Harness.calls.find((c) =>
      c.url.endsWith("/sdapi/v1/txt2img"),
    );
    expect(txt2imgCall).toBeDefined();
    expect(txt2imgCall?.body?.seed).toBe(0);

    const a1111Body = a1111Res.json() as { image: MessageImage };
    expect(a1111Body.image.seed).toBe(0);
    expect("seed" in a1111Body.image).toBe(true);

    const a1111Persisted = getPlaythroughRecord(
      a1111Harness.dataDir,
      a1111Harness.playthrough.id,
    );
    expect(a1111Persisted?.messages[0].images?.[0]?.seed).toBe(0);

    // Case B: Venice sends seed: 0 as its random sentinel and omits seed on the ref
    const venicePngB64 = pngBytes("venice-seed-zero").toString("base64");
    const veniceHarness = createHarness({
      imageApiStyle: "venice",
      imageBaseUrl: "https://api.venice.ai/api/v1",
      imageLabel: "Venice Seed Zero",
      imageSeed: 999,
      customFetch: async (href) => {
        if (href.includes("/image/generate")) {
          return new Response(
            JSON.stringify({
              images: [venicePngB64],
              timing: { total: 42 },
            }),
            { status: 200 },
          );
        }
        return undefined;
      },
    });
    const veniceMsgId = veniceHarness.playthrough.messages[0].id;

    const veniceRes = await postJson(
      veniceHarness.app,
      `/api/playthroughs/${veniceHarness.playthrough.id}/messages/${veniceMsgId}/image`,
      { seed: 0, promptOverride: "p", negativeOverride: "n" },
    );

    expect(veniceRes.statusCode).toBe(200);
    const veniceCall = veniceHarness.calls.find((c) =>
      c.url.includes("/image/generate"),
    );
    expect(veniceCall).toBeDefined();
    expect(veniceCall?.body?.seed).toBe(0);

    const veniceBody = veniceRes.json() as { image: MessageImage };
    expect(veniceBody.image.seed).toBeUndefined();
    expect("seed" in veniceBody.image).toBe(false);

    const venicePersisted = getPlaythroughRecord(
      veniceHarness.dataDir,
      veniceHarness.playthrough.id,
    );
    const persistedVeniceImage = venicePersisted?.messages[0].images?.[0];
    expect(persistedVeniceImage).toBeDefined();
    expect(persistedVeniceImage?.seed).toBeUndefined();
    expect("seed" in (persistedVeniceImage ?? {})).toBe(false);
  });
});

describe("upload decoder and transcoder edge cases", () => {
  it("BUG-115: uploadDecoderAndTranscoder_malformedDataUriAndFallbackExt_rejectsEmptyAndNormalizesExt", async () => {
    // Arrange: Route cases against POST /api/playthroughs/:id/gallery
    const h = createHarness();
    const galleryUrl = `/api/playthroughs/${h.playthrough.id}/gallery`;

    for (const payload of [
      { dataBase64: "   data:image/png;base64," },
      { dataBase64: "data:image/png;charset=utf-8;base64," },
      { dataBase64: "!@#$%^&*()" },
    ]) {
      const res = await postJson(h.app, galleryUrl, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: "Uploaded image is empty." });
      expect(storedFiles(h.imagesDir)).toEqual([]);
      expect(
        storedFiles(playthroughImagesDir(h.dataDir, h.playthrough.id)),
      ).toEqual([]);
      expect(
        getPlaythroughRecord(h.dataDir, h.playthrough.id)?.galleryImages ?? [],
      ).toEqual([]);
    }

    // Direct decoder case: RFC 2397 multi-semicolon data URI with valid PNG payload
    const sharp = loadSharp();
    const validPng = await sharp({
      create: {
        width: 4,
        height: 4,
        channels: 4,
        background: { r: 64, g: 128, b: 192, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const decoded = await decodeBase64UploadToWebp(
      `data:image/png;charset=utf-8;base64,${validPng.toString("base64")}`,
      "valid.png",
    );
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.transcoded.mime).toBe("image/webp");
      expect(decoded.transcoded.bytes.subarray(0, 4).toString("ascii")).toBe(
        "RIFF",
      );
      expect(decoded.transcoded.bytes.subarray(8, 12).toString("ascii")).toBe(
        "WEBP",
      );
    }

    // Direct transcoder fallback normalization cases on synthetic non-decodable bytes
    const syntheticBytes = Buffer.from("synthetic-bytes");
    const jpegFallback = await transcodeToWebp(syntheticBytes, ".jpeg");
    expect(jpegFallback).toEqual({
      ext: "jpg",
      mime: "image/jpeg",
      bytes: syntheticBytes,
    });

    const gifFallback = await transcodeToWebp(syntheticBytes, "gif");
    expect(gifFallback).toEqual({
      ext: "png",
      mime: "image/png",
      bytes: syntheticBytes,
    });
  });
});

describe("imagePipeline concurrency with sweeps and failures", () => {
  it("imagePipeline_concurrentMixedBurstWithSweepsAndFailures_preservesRefsAndClearsPinsAndProgress", async () => {
    // Arrange
    let resolveFirstRenderEntered!: () => void;
    const firstRenderEntered = new Promise<void>((resolve) => {
      resolveFirstRenderEntered = resolve;
    });

    let resolveFailingProgressPolled!: () => void;
    const failingProgressPolled = new Promise<void>((resolve) => {
      resolveFailingProgressPolled = resolve;
    });

    let releaseRenderBarrier!: () => void;
    const renderBarrier = new Promise<void>((resolve) => {
      releaseRenderBarrier = resolve;
    });

    let failingPromptSeen = false;

    const payloadsByPrompt: Record<string, Buffer[]> = {
      "scene-1": [pngBytes("scene-1a"), pngBytes("scene-1b")],
      "scene-2": [pngBytes("scene-2a"), pngBytes("scene-2b")],
      "scene-dup-1": [pngBytes("dup-shared"), pngBytes("scene-3b")],
      "scene-dup-2": [pngBytes("dup-shared"), pngBytes("scene-4b")],
      "portrait-1": [pngBytes("portrait-1")],
      "portrait-2": [pngBytes("portrait-2")],
    };

    const h = createHarness({
      imageApiStyle: "a1111",
      imageBaseUrl: "http://127.0.0.1:7860",
      imageLabel: "A1111 Burst",
      imageVariants: 2,
      customFetch: async (href, body) => {
        if (href.includes("/sdapi/v1/progress")) {
          if (!failingPromptSeen) {
            return new Response("no failing render yet", { status: 404 });
          }
          resolveFailingProgressPolled();
          return new Response(
            JSON.stringify({
              progress: 0.5,
              state: { sampling_step: 14, sampling_steps: 28 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }

        if (href.endsWith("/sdapi/v1/txt2img")) {
          const prompt = typeof body?.prompt === "string" ? body.prompt : "";
          if (prompt.startsWith("fail-render-")) {
            failingPromptSeen = true;
          }
          resolveFirstRenderEntered();
          await renderBarrier;

          if (prompt.startsWith("fail-render-")) {
            return new Response("WebUI render failure", { status: 500 });
          }
          const buffers = payloadsByPrompt[prompt] ?? [
            pngBytes(`fallback-${prompt}`),
          ];
          return new Response(
            JSON.stringify({
              images: buffers.map((buf) => buf.toString("base64")),
              info: JSON.stringify({ seed: 101 }),
            }),
            { status: 200 },
          );
        }

        return undefined;
      },
    });

    const pt = seedDetailedCharacter(h.dataDir, h.playthrough);
    const msgId = pt.messages[0].id;
    const charId = "char_mira";

    const seedBytes = pngBytes("seed-old");
    const ptImgDir = playthroughImagesDir(h.dataDir, pt.id);
    const { file: seedFile } = saveImageBytes(seedBytes, "image/png", ptImgDir);
    saveImageBytes(seedBytes, "image/png", h.imagesDir);
    pt.messages[0].images = [
      imageRef(seedFile, {
        providerId: h.imageConnId,
        model: "sd_xl_base_1.0.safetensors",
      }),
    ];
    updatePlaythroughRecord(h.dataDir, pt);

    // Act: launch all 12 requests concurrently, coordinating mid-flight sweeps & barrier
    const sceneOk1 = postJson(
      h.app,
      `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
      {
        promptOverride: "scene-1",
        negativeOverride: "neg-1",
        replaceFile: seedFile,
      },
    );
    const sceneOk2 = postJson(
      h.app,
      `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
      { promptOverride: "scene-2", negativeOverride: "neg-2" },
    );
    const sceneOk3 = postJson(
      h.app,
      `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
      { promptOverride: "scene-dup-1", negativeOverride: "neg-3" },
    );
    const sceneOk4 = postJson(
      h.app,
      `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
      { promptOverride: "scene-dup-2", negativeOverride: "neg-4" },
    );
    const sceneFail1 = postJson(
      h.app,
      `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
      { promptOverride: "fail-render-1", negativeOverride: "neg-f1" },
    );
    const sceneFail2 = postJson(
      h.app,
      `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
      { promptOverride: "fail-render-2", negativeOverride: "neg-f2" },
    );
    const portrait1 = postJson(
      h.app,
      `/api/playthroughs/${pt.id}/characters/${charId}/portrait/generate`,
      { promptOverride: "portrait-1", negativeOverride: "neg-p1" },
    );
    const portrait2 = postJson(
      h.app,
      `/api/playthroughs/${pt.id}/characters/${charId}/portrait/generate`,
      { promptOverride: "portrait-2", negativeOverride: "neg-p2" },
    );
    const gallery1 = postJson(h.app, `/api/playthroughs/${pt.id}/gallery`, {
      dataBase64: pngBytes("gallery-1").toString("base64"),
      fileName: "gallery-1.png",
      label: "Gallery One",
    });
    const gallery2 = postJson(h.app, `/api/playthroughs/${pt.id}/gallery`, {
      dataBase64: pngBytes("gallery-2").toString("base64"),
      fileName: "gallery-2.png",
      label: "Gallery Two",
    });
    const sweep1 = firstRenderEntered.then(() =>
      postJson(h.app, "/api/settings/images/sweep", {}),
    );
    const sweep2 = firstRenderEntered.then(() =>
      postJson(h.app, "/api/settings/images/sweep", {}),
    );

    void Promise.all([sweep1, sweep2, failingProgressPolled])
      .then(() => new Promise<void>((resolve) => setImmediate(resolve)))
      .finally(() => {
        releaseRenderBarrier();
      });

    const settled = await Promise.allSettled([
      sceneOk1,
      sceneOk2,
      sceneOk3,
      sceneOk4,
      sceneFail1,
      sceneFail2,
      portrait1,
      portrait2,
      gallery1,
      gallery2,
      sweep1,
      sweep2,
    ]);

    // Assert: status distribution across all 12 requests
    expect(settled).toHaveLength(12);
    for (const outcome of settled) {
      expect(outcome.status).toBe("fulfilled");
    }
    const responses = settled.map((outcome) => {
      if (outcome.status !== "fulfilled") {
        throw outcome.reason;
      }
      return outcome.value;
    });

    const count200 = responses.filter((r) => r.statusCode === 200).length;
    const count201 = responses.filter((r) => r.statusCode === 201).length;
    const count502 = responses.filter((r) => r.statusCode === 502).length;
    expect(count200).toBe(8);
    expect(count201).toBe(2);
    expect(count502).toBe(2);

    // Persisted playthrough state
    const persisted = getPlaythroughRecord(h.dataDir, pt.id);
    expect(persisted).not.toBeNull();
    const persistedImages = persisted?.messages[0].images ?? [];
    expect(persistedImages).toHaveLength(8);
    expect(persistedImages.some((img) => img.file === seedFile)).toBe(false);
    expect(new Set(persistedImages.map((img) => img.file)).size).toBe(7);

    const persistedChar = persisted?.characters.find((c) => c.id === charId);
    const persistedAvatars = persistedChar?.avatars ?? [];
    expect(persistedAvatars).toHaveLength(2);
    expect(new Set(persistedAvatars.map((p) => p.file)).size).toBe(2);

    const persistedGallery = persisted?.galleryImages ?? [];
    expect(persistedGallery).toHaveLength(2);
    expect(new Set(persistedGallery.map((g) => g.file)).size).toBe(2);

    // No pending image pins or active progress entries remain
    const survivingFiles = Array.from(
      new Set([
        ...persistedImages.map((img) => img.file),
        ...persistedAvatars.map((p) => p.file),
        ...persistedGallery.map((g) => g.file),
      ]),
    );
    expect(survivingFiles).toHaveLength(11);
    for (const file of [...survivingFiles, seedFile]) {
      expect(isPendingImagePinned(file)).toBe(false);
    }
    expect(readImageProgress(h.imageConnId)).toEqual({ active: false });

    // Every surviving file is served with HTTP 200, and seedFile is swept from both dirs
    for (const file of survivingFiles) {
      const getRes = await h.app.inject({
        method: "GET",
        url: `/api/images/${file}`,
      });
      expect(getRes.statusCode).toBe(200);
    }
    expect(existsSync(join(ptImgDir, seedFile))).toBe(false);
    expect(existsSync(join(h.imagesDir, seedFile))).toBe(false);
  });
});

describe("cover pruning consistency, portrait mid-flight lock races, and pre-check ordering", () => {
  it("imageRoutes_sharedCoverDeleteAndReplaceFile_preservesPortraitCoverAndPrunesReplacedCover", async () => {
    const h = createHarness({
      imageApiStyle: "venice",
      customFetch: async (href) => {
        if (href.includes("/image/generate")) {
          return new Response(
            JSON.stringify({
              images: [pngBytes("replacement-img").toString("base64")],
              timing: { total: 20 },
            }),
            { status: 200 },
          );
        }
        return undefined;
      },
    });
    const pt = seedDetailedCharacter(h.dataDir, h.playthrough);
    const ptImgDir = playthroughImagesDir(h.dataDir, pt.id);
    const msgId = pt.messages[0].id;
    const charId = "char_mira";

    // Part A: hash shared by message, gallery, portrait, and manual cover -> deleting
    // message image and gallery image preserves cover & file on disk because portrait still holds it.
    const sharedBytes = pngBytes("shared-cover-portrait");
    const { file: sharedFile } = saveImageBytes(
      sharedBytes,
      "image/png",
      ptImgDir,
    );
    pt.messages[0].images = [imageRef(sharedFile)];
    pt.galleryImages = [
      { file: sharedFile, createdAt: "2026-01-01T00:00:00.000Z" },
    ];
    pt.characters[0].avatarFile = sharedFile;
    pt.characters[0].avatars = [
      {
        file: sharedFile,
        turn: 1,
        prompt: "mira",
        providerId: "",
        model: "",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    pt.cover = { file: sharedFile, updatedAt: "2026-01-01T00:00:00.000Z" };
    updatePlaythroughRecord(h.dataDir, pt);

    const delMsgRes = await h.app.inject({
      method: "DELETE",
      url: `/api/playthroughs/${pt.id}/messages/${msgId}/images/${sharedFile}`,
    });
    expect(delMsgRes.statusCode).toBe(200);
    expect(getPlaythroughRecord(h.dataDir, pt.id)?.cover?.file).toBe(
      sharedFile,
    );
    expect(existsSync(join(ptImgDir, sharedFile))).toBe(true);

    const delGalRes = await h.app.inject({
      method: "DELETE",
      url: `/api/playthroughs/${pt.id}/gallery/${sharedFile}`,
    });
    expect(delGalRes.statusCode).toBe(200);
    expect(getPlaythroughRecord(h.dataDir, pt.id)?.cover?.file).toBe(
      sharedFile,
    );
    expect(existsSync(join(ptImgDir, sharedFile))).toBe(true);

    // Part B: replaceFile on portrait/generate prunes cover & sweeps replaced file
    const replacePortraitRes = await postJson(
      h.app,
      `/api/playthroughs/${pt.id}/characters/${charId}/portrait/generate`,
      {
        promptOverride: "mira replacement",
        negativeOverride: "",
        replaceFile: sharedFile,
      },
    );
    expect(replacePortraitRes.statusCode).toBe(200);
    const afterPortraitReplace = getPlaythroughRecord(h.dataDir, pt.id)!;
    expect(afterPortraitReplace.cover).toBeUndefined();
    expect(existsSync(join(ptImgDir, sharedFile))).toBe(false);

    // Part C: replaceFile on scene image prunes cover & sweeps replaced file
    const sceneBytes = pngBytes("scene-cover-only");
    const { file: sceneCoverFile } = saveImageBytes(
      sceneBytes,
      "image/png",
      ptImgDir,
    );
    afterPortraitReplace.messages[0].images = [imageRef(sceneCoverFile)];
    afterPortraitReplace.cover = {
      file: sceneCoverFile,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    updatePlaythroughRecord(h.dataDir, afterPortraitReplace);

    const replaceSceneRes = await postJson(
      h.app,
      `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
      {
        promptOverride: "new scene",
        negativeOverride: "",
        replaceFile: sceneCoverFile,
      },
    );
    expect(replaceSceneRes.statusCode).toBe(200);
    expect(getPlaythroughRecord(h.dataDir, pt.id)?.cover).toBeUndefined();
    expect(existsSync(join(ptImgDir, sceneCoverFile))).toBe(false);
  });

  it("portraitGenerate_midFlightRevertToSimpleOrTimelineRewind_rejectsWithoutCorruptingState", async () => {
    let onRenderStart: (() => void) | null = null;
    const h = createHarness({
      imageApiStyle: "venice",
      customFetch: async (href) => {
        if (href.includes("/image/generate")) {
          onRenderStart?.();
          return new Response(
            JSON.stringify({
              images: [pngBytes("midflight-portrait").toString("base64")],
              timing: { total: 15 },
            }),
            { status: 200 },
          );
        }
        return undefined;
      },
    });
    const pt = seedDetailedCharacter(h.dataDir, h.playthrough);
    const charId = "char_mira";
    pt.turn = 3;
    updatePlaythroughRecord(h.dataDir, pt);

    // Sub-case A: Rewind playthrough from turn 3 -> turn 1 while render is in flight -> HTTP 409
    onRenderStart = () => {
      const live = getPlaythroughRecord(h.dataDir, pt.id)!;
      live.turn = 1;
      updatePlaythroughRecord(h.dataDir, live);
    };
    const rewindRes = await postJson(
      h.app,
      `/api/playthroughs/${pt.id}/characters/${charId}/portrait/generate`,
      { promptOverride: "mira t3", negativeOverride: "" },
    );
    expect(rewindRes.statusCode).toBe(409);
    const afterRewind = getPlaythroughRecord(h.dataDir, pt.id)!;
    const miraAfterRewind = afterRewind.characters.find((c) => c.id === charId);
    expect(miraAfterRewind?.avatarFile).toBeUndefined();
    expect(miraAfterRewind?.avatars).toBeUndefined();
    expect(readImageProgress(h.imageConnId)).toEqual({ active: false });

    // Sub-case B: Revert character to Simple (strip templateId) while render is in flight -> HTTP 400
    onRenderStart = () => {
      const live = getPlaythroughRecord(h.dataDir, pt.id)!;
      const c = live.characters.find((x) => x.id === charId)!;
      delete c.templateId;
      updatePlaythroughRecord(h.dataDir, live);
    };
    const revertRes = await postJson(
      h.app,
      `/api/playthroughs/${pt.id}/characters/${charId}/portrait/generate`,
      { promptOverride: "mira simple", negativeOverride: "" },
    );
    expect(revertRes.statusCode).toBe(400);
    const afterRevert = getPlaythroughRecord(h.dataDir, pt.id)!;
    const miraAfterRevert = afterRevert.characters.find((c) => c.id === charId);
    expect(miraAfterRevert?.avatarFile).toBeUndefined();
    expect(miraAfterRevert?.avatars).toBeUndefined();
    expect(storedFiles(playthroughImagesDir(h.dataDir, pt.id))).toEqual([]);
  });

  it("imageRoutes_bothOverridesWithoutTextProvider_succeedsAndDeletedRawConnReportsExactError", async () => {
    const h = createHarness({
      imageApiStyle: "venice",
      customFetch: async (href) => {
        if (href.includes("/image/generate")) {
          return new Response(
            JSON.stringify({
              images: [pngBytes("no-text-provider").toString("base64")],
              timing: { total: 10 },
            }),
            { status: 200 },
          );
        }
        return undefined;
      },
    });
    const pt = seedDetailedCharacter(h.dataDir, h.playthrough);
    const msgId = pt.messages[0].id;
    const charId = "char_mira";

    // Remove the text connection so no text provider is configured at all
    deleteConnection(h.settingsDir, h.textConnId);

    // Both overrides on scene & portrait succeed with zero text providers
    const sceneRes = await postJson(
      h.app,
      `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
      { promptOverride: "direct prompt", negativeOverride: "direct neg" },
    );
    expect(sceneRes.statusCode).toBe(200);

    const portraitRes = await postJson(
      h.app,
      `/api/playthroughs/${pt.id}/characters/${charId}/portrait/generate`,
      { promptOverride: "direct portrait", negativeOverride: "" },
    );
    expect(portraitRes.statusCode).toBe(200);

    // Deleting the sole image connection still reports the specific deleted-raw-connection error
    deleteConnection(h.settingsDir, h.imageConnId);
    const rawRes = await postJson(
      h.app,
      `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
      {
        rawRequest: JSON.stringify({ prompt: "resend" }),
        imageProviderId: h.imageConnId,
      },
    );
    expect(rawRes.statusCode).toBe(400);
    expect(rawRes.json()).toEqual({
      error:
        "The image connection this request body belongs to no longer exists.",
    });
  });

  it("BUG-136: playthroughCoverRoute_traversalPlaythroughIdsWithValidImageHash_return404InsteadOf500", async () => {
    const root = tempDir("bobbinloom-cover-traversal-");
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const settingsDir = join(root, "settings");
    const charactersDir = join(root, "characters");
    const manager = new ProviderManager(settingsDir, {});

    const { file: validHashFile } = saveImageBytes(
      pngBytes("cover-traversal-img"),
      "image/png",
      imagesDir,
    );

    const app = Fastify();
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      settingsDir,
      charactersDir,
      manager,
    });
    await app.ready();

    try {
      // Encoded traversal IDs that reach the route handler must be rejected with 404 (not 500)
      for (const encodedId of [
        "..%2fsibling",
        "%2e%2e%2fsibling",
        "..%5csibling",
        "nested%2fchild",
      ]) {
        const res = await postJson(
          app,
          `/api/playthroughs/${encodedId}/cover`,
          { file: validHashFile },
        );
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: "Playthrough not found" });
      }
      // Dot-segment URLs also return 404 cleanly (never 500)
      for (const encodedId of ["%2e", "%2e%2e"]) {
        const res = await postJson(
          app,
          `/api/playthroughs/${encodedId}/cover`,
          { file: validHashFile },
        );
        expect(res.statusCode).toBe(404);
      }
    } finally {
      await app.close();
    }
  });
});

describe("playthrough cover route boundaries and shared lifecycle", () => {
  it("playthroughCoverRoute_liveSiblingTraversalNulByteAndValidationOrdering_enforces404Before400AndLeavesNoSideEffects", async () => {
    // Arrange
    const h = await createCoverRoutesHarness("bobbinloom-cover-boundaries-");
    try {
      const createRes = await postJson(h.app, "/api/playthroughs", {
        name: "Cover Target",
        setting: "Test",
        castIds: [],
        blank: true,
      });
      expect(createRes.statusCode).toBe(201);
      const pt = createRes.json() as Playthrough;
      expect(readdirSync(h.dataDir)).toEqual([pt.id]);

      // Case 1: Live sibling folder outside dataDir + NUL byte + malformed file on traversal ID
      const siblingImagesDir = join(h.root, "sibling", "images");
      mkdirSync(siblingImagesDir, { recursive: true });
      const { file: siblingHashFile } = saveImageBytes(
        pngBytes("sibling-secret"),
        "image/png",
        siblingImagesDir,
      );
      expect(existsSync(h.imagesDir)).toBe(false);

      const case1Requests: Array<{ encodedId: string; file: string }> = [
        { encodedId: "..%2fsibling", file: siblingHashFile },
        { encodedId: "play_1%00", file: siblingHashFile },
        { encodedId: "..%2fsibling", file: "not-a-hash.png" },
      ];
      for (const req of case1Requests) {
        const res = await postJson(
          h.app,
          `/api/playthroughs/${req.encodedId}/cover`,
          { file: req.file },
        );
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: "Playthrough not found" });
        expect(isPendingImagePinned(siblingHashFile)).toBe(false);
      }
      expect(readdirSync(h.dataDir)).toEqual([pt.id]);

      // Case 2: Validation ordering & hash/body boundaries on safe IDs
      const { file: globalHashFile } = saveImageBytes(
        pngBytes("global-valid"),
        "image/png",
        h.imagesDir,
      );

      const missingWithGlobal = await postJson(
        h.app,
        "/api/playthroughs/missing_safe_id/cover",
        { file: globalHashFile },
      );
      expect(missingWithGlobal.statusCode).toBe(404);
      expect(missingWithGlobal.json()).toEqual({
        error: "Playthrough not found",
      });
      expect(isPendingImagePinned(globalHashFile)).toBe(false);
      expect(readdirSync(h.dataDir)).toEqual([pt.id]);

      for (const badFile of ["not-a-hash.png", `${"A".repeat(64)}.png`]) {
        const res = await postJson(
          h.app,
          "/api/playthroughs/missing_safe_id/cover",
          { file: badFile },
        );
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: "Unknown image file" });
      }

      const emptyFileRes = await postJson(
        h.app,
        "/api/playthroughs/missing_safe_id/cover",
        { file: "" },
      );
      expect(emptyFileRes.statusCode).toBe(400);
      const emptyFileJson = emptyFileRes.json() as { error?: unknown };
      expect(typeof emptyFileJson.error).toBe("string");
      expect((emptyFileJson.error as string).length).toBeGreaterThan(0);

      const invalidLivePayloads: unknown[] = [
        { file: `${"f".repeat(64)}.png` },
        { file: "../evil.png" },
        [],
        {},
      ];
      for (const payload of invalidLivePayloads) {
        const res = await postJson(
          h.app,
          `/api/playthroughs/${pt.id}/cover`,
          payload,
        );
        expect(res.statusCode).toBe(400);
        const body = res.json() as { error?: unknown };
        expect(typeof body.error).toBe("string");
        expect((body.error as string).length).toBeGreaterThan(0);
      }

      expect(getPlaythroughRecord(h.dataDir, pt.id)?.cover).toBeUndefined();
      expect(isPendingImagePinned(globalHashFile)).toBe(false);
      expect(readdirSync(h.dataDir)).toEqual([pt.id]);
    } finally {
      await h.app.close();
    }
  });

  it("playthroughCoverRoutes_crossPlaythroughShareTraversalRejectionAndDeleteSweep_preservesCoverUntilCleared", async () => {
    // Arrange
    const h = await createCoverRoutesHarness("bobbinloom-cover-lifecycle-");
    try {
      const createA = await postJson(h.app, "/api/playthroughs", {
        name: "Playthrough A",
        setting: "Test A",
        castIds: [],
        blank: true,
      });
      expect(createA.statusCode).toBe(201);
      const ptA = createA.json() as Playthrough;

      const createB = await postJson(h.app, "/api/playthroughs", {
        name: "Playthrough B",
        setting: "Test B",
        castIds: [],
        blank: true,
      });
      expect(createB.statusCode).toBe(201);
      const ptB = createB.json() as Playthrough;
      expect(ptA.id).not.toBe(ptB.id);

      // 1. Seed image strictly in A's playthrough store (global imagesDir stays empty)
      const coverBytes = pngBytes("shared-cover-lifecycle");
      const { file: imgHash } = saveImageBytes(
        coverBytes,
        "image/png",
        playthroughImagesDir(h.dataDir, ptA.id),
      );
      expect(existsSync(h.imagesDir)).toBe(false);

      // 2. Set cover on A
      const setCoverA = await postJson(
        h.app,
        `/api/playthroughs/${ptA.id}/cover`,
        { file: imgHash },
      );
      expect(setCoverA.statusCode).toBe(200);
      expect((setCoverA.json() as Playthrough).cover?.file).toBe(imgHash);

      // 3. Share the same content-addressed image as B's cover
      const setCoverB = await postJson(
        h.app,
        `/api/playthroughs/${ptB.id}/cover`,
        { file: imgHash },
      );
      expect(setCoverB.statusCode).toBe(200);
      const ptBImgPath = join(playthroughImagesDir(h.dataDir, ptB.id), imgHash);
      expect(existsSync(ptBImgPath)).toBe(true);
      expect(getPlaythroughRecord(h.dataDir, ptB.id)?.cover?.file).toBe(
        imgHash,
      );
      expect(isPendingImagePinned(imgHash)).toBe(false);

      // 4. Reject traversal playthrough IDs (404) and traversal image filename (400) without harming A or B
      for (const badId of [`..%2f${ptA.id}`, `%2e%2e%2f${ptB.id}`]) {
        const res = await postJson(
          h.app,
          `/api/playthroughs/${badId}/cover`,
          { file: imgHash },
        );
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: "Playthrough not found" });
      }
      // Dot-segment URLs normalize at the router layer and also reject with 404 cleanly
      for (const dotId of ["%2e", "%2e%2e"]) {
        const res = await postJson(
          h.app,
          `/api/playthroughs/${dotId}/cover`,
          { file: imgHash },
        );
        expect(res.statusCode).toBe(404);
      }
      const badFileRes = await postJson(
        h.app,
        `/api/playthroughs/${ptB.id}/cover`,
        { file: "../evil.png" },
      );
      expect(badFileRes.statusCode).toBe(400);
      expect(getPlaythroughRecord(h.dataDir, ptA.id)?.cover?.file).toBe(
        imgHash,
      );
      expect(getPlaythroughRecord(h.dataDir, ptB.id)?.cover?.file).toBe(
        imgHash,
      );

      // 5. Delete A -> A is removed on disk, B keeps its materialized bytes and serves 200
      const deleteARes = await h.app.inject({
        method: "DELETE",
        url: `/api/playthroughs/${ptA.id}`,
      });
      expect(deleteARes.statusCode).toBeLessThan(300);
      expect(existsSync(join(h.dataDir, ptA.id))).toBe(false);
      expect(existsSync(ptBImgPath)).toBe(true);
      expect(readFileSync(ptBImgPath).equals(coverBytes)).toBe(true);

      const serveBeforeClear = await h.app.inject({
        method: "GET",
        url: `/api/images/${imgHash}`,
      });
      expect(serveBeforeClear.statusCode).toBe(200);

      // 6. Clear B's cover, then sweep -> file is pruned and GET returns 404
      const clearBRes = await h.app.inject({
        method: "DELETE",
        url: `/api/playthroughs/${ptB.id}/cover`,
      });
      expect(clearBRes.statusCode).toBe(200);
      expect(getPlaythroughRecord(h.dataDir, ptB.id)?.cover).toBeUndefined();

      const sweepRes = await postJson(h.app, "/api/settings/images/sweep", {});
      expect(sweepRes.statusCode).toBe(200);
      expect(existsSync(ptBImgPath)).toBe(false);

      const serveAfterSweep = await h.app.inject({
        method: "GET",
        url: `/api/images/${imgHash}`,
      });
      expect(serveAfterSweep.statusCode).toBe(404);
    } finally {
      await h.app.close();
    }
  });
});

async function createCoverRoutesHarness(prefix: string) {
  const root = tempDir(prefix);
  const dataDir = join(root, "playthroughs");
  const imagesDir = join(root, "images");
  const settingsDir = join(root, "settings");
  const charactersDir = join(root, "characters");
  const personasDir = join(root, "personas");
  const manager = new ProviderManager(settingsDir, {});
  const app = Fastify();
  await app.register(playthroughRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    charactersDir,
    personasDir,
    manager,
  });
  await app.register(imageRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    charactersDir,
    personasDir,
    manager,
  });
  await app.ready();
  return { app, root, dataDir, imagesDir };
}

function createHarness(options: HarnessOptions = {}) {
  const root = tempDir("bobbinloom-img-val-");
  const settingsDir = join(root, "settings");
  const dataDir = join(root, "playthroughs");
  const imagesDir = join(root, "images");
  const calls: RecordedCall[] = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const href =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const rawBody =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    calls.push({ url: href, body: rawBody });

    if (options.customFetch) {
      const custom = await options.customFetch(href, rawBody);
      if (custom) return custom;
    }

    if (href.includes("/chat/completions")) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"prompt": "a quiet alley", "negative_prompt": "blurry"}',
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response("not found", { status: 404 });
  };

  const apiStyle = options.imageApiStyle ?? "venice";
  const textDraft: ProviderConnectionDraft = {
    label: "Local Text",
    baseUrl: "http://localhost:1234/v1",
    model: "text-model",
    kind: "text",
  };
  const imageDraft: ProviderConnectionDraft = {
    label:
      options.imageLabel ??
      (apiStyle === "a1111" ? "Local A1111" : "Venice Images"),
    baseUrl:
      options.imageBaseUrl ??
      (apiStyle === "a1111"
        ? "http://127.0.0.1:7860"
        : "https://api.venice.ai/api/v1"),
    model: apiStyle === "a1111" ? "sd_xl_base_1.0.safetensors" : "image-model",
    kind: "image",
    apiStyle,
    size: "1024x1024",
    ...(options.imageSeed === undefined ? {} : { seed: options.imageSeed }),
    ...(options.imageVariants === undefined
      ? {}
      : { variants: options.imageVariants }),
  };

  const textConn = createConnection(settingsDir, textDraft);
  const imageConn = createConnection(settingsDir, imageDraft);

  saveAppSettings(settingsDir, {
    activePresetId: "default",
    promptConfig: {
      modules: { turn: [] },
      imageGeneration: {
        ...DEFAULT_IMAGE_GENERATION_SETTINGS,
        ...(options.imageSettings ?? {}),
      },
    },
  });

  const manager = new ProviderManager(settingsDir, {}, fetchImpl);
  manager.setActiveConnection(textConn.id);
  manager.setActiveConnection(imageConn.id);

  const app = Fastify();
  app.register(imageRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    manager,
    fetchImpl,
  });

  const playthrough = writePlaythroughWithImages(dataDir, "Run", [[]]);

  return {
    app,
    dataDir,
    settingsDir,
    imagesDir,
    calls,
    manager,
    textConnId: textConn.id,
    imageConnId: imageConn.id,
    playthrough,
  };
}

function seedDetailedCharacter(dataDir: string, pt: Playthrough): Playthrough {
  const now = new Date().toISOString();
  pt.characterTemplates.push({
    id: "tpl_mira",
    name: "Mira",
    version: 1,
    summary: "Stoic companion",
    content:
      "[Species]: Human\n[Gender]: Female\n[Body]: Athletic\n[Appearance]: Silver hair, amber eyes\n[Personality]: Stoic",
    startingClothing: [{ slot: "Torso", name: "Leather Tunic" }],
    createdAt: now,
    updatedAt: now,
  });
  pt.characters.push({
    id: "char_mira",
    playthroughId: pt.id,
    branchId: pt.branchId,
    templateId: "tpl_mira",
    name: "Mira",
    storyRole: "Companion",
    mood: "focused",
    towardPlayer: "warm",
    memorySummary: "",
    conditions: [],
    flags: [],
    clothing: [{ slot: "Torso", name: "Leather Tunic" }],
    createdAt: now,
    updatedAt: now,
  });
  pt.activeCharacters = ["char_mira"];
  updatePlaythroughRecord(dataDir, pt);
  return pt;
}

function storedFiles(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

async function postJson(app: FastifyInstance, url: string, payload: unknown) {
  return app.inject({
    method: "POST",
    url,
    headers: { "content-type": "application/json" },
    payload: JSON.stringify(payload),
  });
}
