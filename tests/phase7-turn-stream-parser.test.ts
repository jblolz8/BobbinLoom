import { describe, expect, it } from "vitest";
import {
  stripLeadingThinkBlocks,
  stripThinkBlocks,
  THINK_TAG_NAMES,
} from "../src/engine/jsonRepair";
import {
  createSseFrameParser,
  createTurnStreamParser,
  type SseFrame,
  type TurnStreamEvent,
} from "../src/engine/turnStreamParser";
import { extractJsonPayload } from "../src/server/provider/patchParser";

function feedChunks<T>(
  parser: { push(chunk: string): T[]; flush(): T[] },
  chunks: readonly string[],
): T[] {
  const out: T[] = [];
  for (const chunk of chunks) {
    out.push(...parser.push(chunk));
  }
  out.push(...parser.flush());
  return out;
}

function collectNarrative(events: readonly TurnStreamEvent[]): string {
  let out = "";
  for (const event of events) {
    if (event.type === "narrative") {
      out += event.delta;
    }
  }
  return out;
}

function readExtractedNarrative(payload: unknown | null): string | undefined {
  if (
    payload !== null &&
    typeof payload === "object" &&
    "narrative" in payload &&
    typeof payload.narrative === "string"
  ) {
    return payload.narrative;
  }
  return undefined;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function splitRandomly(
  input: string,
  rand: () => number,
  maxChunkSize: number,
): string[] {
  const chunks: string[] = [];
  let offset = 0;
  while (offset < input.length) {
    const size = 1 + Math.floor(rand() * maxChunkSize);
    chunks.push(input.slice(offset, offset + size));
    offset += size;
  }
  return chunks;
}

function assertNoUnpairedSurrogates(text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : -1;
      expect(next).toBeGreaterThanOrEqual(0xdc00);
      expect(next).toBeLessThanOrEqual(0xdfff);
      i += 1;
    } else {
      expect(code < 0xdc00 || code > 0xdfff).toBe(true);
    }
  }
}

describe("phase7 turnStreamParser", () => {
  it("createSseFrameParser: adversarial line endings, framing, comments, and EOF flush", () => {
    // 1. CRLF, split CR+LF across chunks, bare CR before non-LF, comments,
    // colonless lines, event reset, data-less events, single-space stripping,
    // and multi-line data joining.
    const frames = feedChunks(createSseFrameParser(), [
      ": keep-alive\r\n",
      "event: delta\r\n",
      "data: hello\r\n\r\n",
      // Split CR | LF across chunk boundaries
      "data: split\r",
      "\n\r",
      "\n",
      // Bare CR followed by non-LF joins as two data lines in one frame
      "data: a\r",
      "data: b\n\n",
      // Single-chunk bare CR
      "data: x\rdata: y\r\r",
      // Data-less event emits nothing and resets event name for the next frame
      "event: ping\n\n",
      "data: after-ping\n\n",
      // Custom event followed by default message event
      "event: custom\ndata: first\n\ndata: second\n\n",
      // Colonless non-SSE field ignored; colonless `data` has empty value per SSE spec
      "ignore_no_colon\n: mid-comment\ndata\ndata:\ndata: \ndata:  two\ndata:no-space\n\n",
    ]);

    expect(frames).toEqual<SseFrame[]>([
      { event: "delta", data: "hello" },
      { event: "message", data: "split" },
      { event: "message", data: "a\nb" },
      { event: "message", data: "x\ny" },
      { event: "message", data: "after-ping" },
      { event: "custom", data: "first" },
      { event: "message", data: "second" },
      { event: "message", data: "\n\n\n two\nno-space" },
    ]);

    // 2. `.flush()` dispatches trailing unterminated frame
    const unterminated = feedChunks(createSseFrameParser(), [
      "event: tail\ndata: line1\ndata: line2",
    ]);
    expect(unterminated).toEqual<SseFrame[]>([
      { event: "tail", data: "line1\nline2" },
    ]);

    // 3. `.flush()` after trailing CR without LF
    const trailingCr = feedChunks(createSseFrameParser(), ["data: eof-cr\r"]);
    expect(trailingCr).toEqual<SseFrame[]>([
      { event: "message", data: "eof-cr" },
    ]);

    // 4. `.flush()` after blank-line CR without LF dispatches once cleanly
    const trailingBlankCr = feedChunks(createSseFrameParser(), [
      "data: once\r\n\r",
    ]);
    expect(trailingBlankCr).toEqual<SseFrame[]>([
      { event: "message", data: "once" },
    ]);
  });

  it("createTurnStreamParser & jsonRepair: reasoning tags, inner <thought> preservation, depth gating, and plain-text fallback", () => {
    // 1. All tag names in THINK_TAG_NAMES.split("|")
    for (const tag of THINK_TAG_NAMES.split("|")) {
      const closed = feedChunks(createTurnStreamParser(), [
        `<${tag}>internal step</${tag}>\n{"narrative":"ok-${tag}"}`,
      ]);
      expect(closed).toEqual<TurnStreamEvent[]>([
        { type: "thinking" },
        { type: "narrative", delta: `ok-${tag}` },
      ]);

      const selfClosing = feedChunks(createTurnStreamParser(), [
        `<${tag} />{"narrative":"sc-${tag}"}`,
      ]);
      expect(selfClosing).toEqual<TurnStreamEvent[]>([
        { type: "thinking" },
        { type: "narrative", delta: `sc-${tag}` },
      ]);
    }

    // 2. Self-closing variants and closing tag with whitespace/attributes
    expect(
      feedChunks(createTurnStreamParser(), ['<think />{"narrative":"a"}']),
    ).toEqual([{ type: "thinking" }, { type: "narrative", delta: "a" }]);
    expect(
      feedChunks(createTurnStreamParser(), ['<think/>{"narrative":"b"}']),
    ).toEqual([{ type: "thinking" }, { type: "narrative", delta: "b" }]);
    expect(
      feedChunks(createTurnStreamParser(), [
        '<THINK type="plan"/>{"narrative":"c"}',
      ]),
    ).toEqual([{ type: "thinking" }, { type: "narrative", delta: "c" }]);
    expect(
      feedChunks(createTurnStreamParser(), [
        '<reasoning attr="1">hidden</reasoning >{"narrative":"d"}',
      ]),
    ).toEqual([{ type: "thinking" }, { type: "narrative", delta: "d" }]);

    // 3. Turkish İ (\u0130) inside <think>...</think> must not shift slice indices
    const turkishBody = "\u0130".repeat(250);
    const turkishEvents = feedChunks(createTurnStreamParser(), [
      `<think>${turkishBody}</think>{"narrative":"after-turkish"}`,
    ]);
    expect(turkishEvents).toEqual<TurnStreamEvent[]>([
      { type: "thinking" },
      { type: "narrative", delta: "after-turkish" },
    ]);

    // 4. stripLeadingThinkBlocks preserves inner <thought>; stripThinkBlocks strips it;
    // extractJsonPayload returns verbatim narrative matching stream parser.
    const innerThoughtJson =
      '{"narrative":"She kept <thought>quiet</thought> in the hall."}';
    const wrapped = `<think>outer plan</think>\n${innerThoughtJson}`;
    expect(stripLeadingThinkBlocks(wrapped)).toBe(innerThoughtJson);
    expect(stripThinkBlocks(wrapped)).toBe(
      '{"narrative":"She kept  in the hall."}',
    );
    expect(readExtractedNarrative(extractJsonPayload(wrapped))).toBe(
      "She kept <thought>quiet</thought> in the hall.",
    );
    expect(feedChunks(createTurnStreamParser(), [wrapped])).toEqual([
      { type: "thinking" },
      {
        type: "narrative",
        delta: "She kept <thought>quiet</thought> in the hall.",
      },
    ]);

    // 5. Orphan leading </think> emits no thinking; unclosed <think> emits only thinking
    expect(
      feedChunks(createTurnStreamParser(), ['</think>{"narrative":"Hi"}']),
    ).toEqual([{ type: "narrative", delta: "Hi" }]);
    expect(
      feedChunks(createTurnStreamParser(), ["<think>never finishes"]),
    ).toEqual([{ type: "thinking" }]);

    // 6. Depth gating and non-string narrative values
    expect(
      feedChunks(createTurnStreamParser(), [
        '{"statePatch":{"narrative":"NO"},"narrative":"YES"}',
      ]),
    ).toEqual([{ type: "narrative", delta: "YES" }]);
    expect(
      feedChunks(createTurnStreamParser(), ['{"narrative":null}']),
    ).toEqual([]);
    expect(feedChunks(createTurnStreamParser(), ['{"narrative":42}'])).toEqual(
      [],
    );

    // 7. Plain-text fallback after self-closing think and with inline backticks
    expect(
      feedChunks(createTurnStreamParser(), ["<think />Plain prose", " more"]),
    ).toEqual([
      { type: "thinking" },
      { type: "narrative", delta: "Plain prose" },
      { type: "narrative", delta: " more" },
    ]);
    expect(feedChunks(createTurnStreamParser(), ["`not a fence`"])).toEqual([
      { type: "narrative", delta: "`not a fence`" },
    ]);
    expect(feedChunks(createTurnStreamParser(), ["`", "not a fence`"])).toEqual(
      [{ type: "narrative", delta: "`not a fence`" }],
    );
  });

  it("createTurnStreamParser: fenced JSON (CRLF, single-line, split ticks) and JSON escapes / surrogate pairs", () => {
    // 1. Fenced JSON variants
    expect(
      collectNarrative(
        feedChunks(createTurnStreamParser(), [
          '```json\r\n{"narrative":"ok"}\r\n```',
        ]),
      ),
    ).toBe("ok");
    expect(
      collectNarrative(
        feedChunks(createTurnStreamParser(), ['```json {"narrative":"ok"}```']),
      ),
    ).toBe("ok");
    expect(
      collectNarrative(
        feedChunks(createTurnStreamParser(), [
          "`",
          "`",
          '`json\n{"narrative":"ok"}\n```',
        ]),
      ),
    ).toBe("ok");

    // 2. All standard JSON escapes + malformed \' -> '
    const escapesResult = collectNarrative(
      feedChunks(createTurnStreamParser(), [
        '{"narrative":"q=\\" s=\\\\ /=\\/ b=\\b f=\\f n=\\',
        "n r=\\r t=\\t apos=\\'\"}",
      ]),
    );
    expect(escapesResult).toBe("q=\" s=\\ /=/ b=\b f=\f n=\n r=\r t=\t apos='");

    // 3. Split UTF-16 surrogate pair
    expect(
      collectNarrative(
        feedChunks(createTurnStreamParser(), [
          '{"narrative":"\\uD8',
          "3D\\uDE",
          '00"}',
        ]),
      ),
    ).toBe("😀");

    // 4. Lone high surrogates, malformed \u12z, and truncated \u12 at EOF
    expect(
      collectNarrative(
        feedChunks(createTurnStreamParser(), [
          '{"narrative":"\\uD83D\\u0041"}',
        ]),
      ),
    ).toBe("\uD83DA");
    expect(
      collectNarrative(
        feedChunks(createTurnStreamParser(), ['{"narrative":"\\uD83Dx"}']),
      ),
    ).toBe("\uD83Dx");
    expect(
      collectNarrative(
        feedChunks(createTurnStreamParser(), ['{"narrative":"\\uD83D"}']),
      ),
    ).toBe("\uD83D");
    expect(
      collectNarrative(
        feedChunks(createTurnStreamParser(), ['{"narrative":"\\uD83D']),
      ),
    ).toBe("\uD83D");
    expect(
      collectNarrative(
        feedChunks(createTurnStreamParser(), ['{"narrative":"\\u12z"}']),
      ),
    ).toBe("\\u12z");
    expect(
      collectNarrative(
        feedChunks(createTurnStreamParser(), ['{"narrative":"\\u12']),
      ),
    ).toBe("\\u12");
  });

  it("createTurnStreamParser: split self-closing <think/> and split closing </think > across chunks must stay in preamble", () => {
    const selfClosingSplit = feedChunks(createTurnStreamParser(), [
      "<think/",
      '>{"narrative":"ok"}',
    ]);
    expect(selfClosingSplit).toEqual<TurnStreamEvent[]>([
      { type: "thinking" },
      { type: "narrative", delta: "ok" },
    ]);

    const closeTagSplit = feedChunks(createTurnStreamParser(), [
      "</think ",
      '>{"narrative":"ok"}',
    ]);
    const closeNarrative = collectNarrative(closeTagSplit);
    expect(closeNarrative).toBe("ok");
    expect(closeNarrative).not.toContain("<");
    expect(closeTagSplit).toEqual<TurnStreamEvent[]>([
      { type: "narrative", delta: "ok" },
    ]);
  });

  it("createTurnStreamParser: multi-line JSON opening on fence header line extracts narrative", () => {
    const input = '```json {"narrative":"line1",\n"choices":[]}```';
    const expected = readExtractedNarrative(extractJsonPayload(input));
    expect(expected).toBe("line1");

    const singleChunkNarrative = collectNarrative(
      feedChunks(createTurnStreamParser(), [input]),
    );
    expect(singleChunkNarrative).toBe(expected);

    const splitNarrative = collectNarrative(
      feedChunks(createTurnStreamParser(), [
        "```json ",
        '{"narrative":"line1",',
        '\n"choices":[]}```',
      ]),
    );
    expect(splitNarrative).toBe(expected);
  });

  it('createTurnStreamParser: RFC 8259 escaped JSON keys match and distinguish "narrative"', () => {
    const escapedKeyEvents = feedChunks(createTurnStreamParser(), [
      '{"narr\\u0061tive":"Found"}',
    ]);
    expect(collectNarrative(escapedKeyEvents)).toBe("Found");

    const escapedControlKeyEvents = feedChunks(createTurnStreamParser(), [
      '{"nar\\rative":"WRONG","narrative":"RIGHT"}',
    ]);
    expect(collectNarrative(escapedControlKeyEvents)).toBe("RIGHT");
  });

  it("extractJsonPayload: leading orphan </think> before JSON preserves inner <thought> tags (parity with stream parser)", () => {
    const input =
      '</think>\n{"narrative":"She whispered, <thought>keep quiet</thought> and moved on."}';
    const expected =
      "She whispered, <thought>keep quiet</thought> and moved on.";
    const extracted = readExtractedNarrative(extractJsonPayload(input));
    const streamed = collectNarrative(
      feedChunks(createTurnStreamParser(), [input]),
    );

    expect(extracted).toBe(expected);
    expect(streamed).toBe(expected);
    expect(extracted).toBe(streamed);
  });

  it("Scale: seeded random + single-char chunk fuzz (51 splits) & 1 MB linear-time SSE frame parse", () => {
    // 1. 50 Mulberry32 seeded random splits + 1 single-char split
    const turkishThinking = `Plan ${"\u0130".repeat(130)} done.`;
    const rawJson =
      '{"statePatch":{"narrative":"MUST_NOT_STREAM_NESTED"},' +
      '"choices":["A"],' +
      '"narrative":"Quote \\"here\\" and slash \\\\ then\\nline\\tbreak \\uD83D\\uDE80 and <thought>inner</thought>."}';
    const rawTurnContent = `\uFEFF<think>${turkishThinking}</think>\n\`\`\`json\n${rawJson}\n\`\`\``;

    const expectedNarrative = readExtractedNarrative(
      extractJsonPayload(rawTurnContent),
    );
    expect(expectedNarrative).toBe(
      'Quote "here" and slash \\ then\nline\tbreak 🚀 and <thought>inner</thought>.',
    );

    const runSseToTurnPipeline = (
      turnChunks: readonly string[],
      wireSplitFn: (wire: string) => string[],
    ): TurnStreamEvent[] => {
      const sseWire = turnChunks
        .map((chunk) => `data: ${JSON.stringify({ content: chunk })}\n\n`)
        .join("");
      const wireChunks = wireSplitFn(sseWire);

      const sseParser = createSseFrameParser();
      const turnParser = createTurnStreamParser();
      const events: TurnStreamEvent[] = [];

      const handleFrame = (frame: SseFrame) => {
        const parsed: unknown = JSON.parse(frame.data);
        if (
          parsed !== null &&
          typeof parsed === "object" &&
          "content" in parsed &&
          typeof parsed.content === "string"
        ) {
          events.push(...turnParser.push(parsed.content));
        }
      };

      for (const wireChunk of wireChunks) {
        for (const frame of sseParser.push(wireChunk)) {
          handleFrame(frame);
        }
      }
      for (const frame of sseParser.flush()) {
        handleFrame(frame);
      }
      events.push(...turnParser.flush());
      return events;
    };

    const assertFuzzResult = (events: readonly TurnStreamEvent[]) => {
      const joined = collectNarrative(events);
      expect(joined).toBe(expectedNarrative);
      assertNoUnpairedSurrogates(joined);
      for (const event of events) {
        if (event.type === "narrative") {
          assertNoUnpairedSurrogates(event.delta);
        }
      }

      const thinkingIndices: number[] = [];
      for (let i = 0; i < events.length; i += 1) {
        if (events[i].type === "thinking") {
          thinkingIndices.push(i);
        }
      }
      expect(thinkingIndices).toHaveLength(1);
      const firstNarrativeIdx = events.findIndex(
        (event) => event.type === "narrative",
      );
      expect(firstNarrativeIdx).toBeGreaterThan(thinkingIndices[0]);
    };

    for (let i = 0; i < 50; i += 1) {
      const rand = mulberry32(2026 + i);
      const turnChunks = splitRandomly(rawTurnContent, rand, 9);
      const events = runSseToTurnPipeline(turnChunks, (wire) =>
        splitRandomly(wire, rand, 13),
      );
      assertFuzzResult(events);
    }

    // 51st run: strict 1-char split across both SSE wire and turn parser
    const singleCharTurnChunks = rawTurnContent.split("");
    const singleCharEvents = runSseToTurnPipeline(
      singleCharTurnChunks,
      (wire) => wire.split(""),
    );
    assertFuzzResult(singleCharEvents);

    // 2. 1 MB linear-time SSE frame parse across 256 chunks splitting \r | \n
    const doneData = JSON.stringify({
      narrative: "A".repeat(1_048_600),
      choices: ["Continue"],
    });
    const ssePayload = `event: done\r\ndata: ${doneData}\r\n\r\n`;
    expect(ssePayload.length).toBeGreaterThanOrEqual(1_048_576);

    const cr1 = ssePayload.indexOf("\r\n");
    const cr2 = ssePayload.indexOf("\r\n", cr1 + 2);
    const cr3 = ssePayload.indexOf("\r\n", cr2 + 2);

    const boundaries: number[] = [0, cr1 + 1];
    const bodyStart = cr1 + 2;
    const bodySpan = cr2 - bodyStart;
    const middleSlices = 253;
    for (let idx = 1; idx < middleSlices; idx += 1) {
      boundaries.push(bodyStart + Math.floor((bodySpan * idx) / middleSlices));
    }
    boundaries.push(cr2 + 1, cr3 + 1, ssePayload.length);

    const sseChunks: string[] = [];
    for (let i = 0; i < boundaries.length - 1; i += 1) {
      sseChunks.push(ssePayload.slice(boundaries[i], boundaries[i + 1]));
    }
    expect(sseChunks).toHaveLength(256);

    const largeParser = createSseFrameParser();
    const parsedFrames: SseFrame[] = [];
    const startMs = performance.now();
    for (const chunk of sseChunks) {
      const batch = largeParser.push(chunk);
      for (const frame of batch) {
        parsedFrames.push(frame);
      }
    }
    for (const frame of largeParser.flush()) {
      parsedFrames.push(frame);
    }
    const elapsedMs = performance.now() - startMs;

    expect(parsedFrames).toHaveLength(1);
    expect(parsedFrames[0].event).toBe("done");
    expect(parsedFrames[0].data).toBe(doneData);
    expect(elapsedMs).toBeLessThan(150);
  });
});
