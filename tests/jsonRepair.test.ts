import { describe, expect, it } from "vitest";
import {
  parseStrictOrRepaired,
  stripThinkBlocks,
  stripTrailingCommas,
} from "../src/engine/jsonRepair";
import { extractJsonPayload } from "../src/server/provider/patchParser";

describe("stripThinkBlocks", () => {
  it("strips closed <think>, <thinking>, <thought>, <thoughts>, <reasoning>, and <internal_monologue> blocks", () => {
    for (const tag of [
      "think",
      "thinking",
      "thought",
      "thoughts",
      "reasoning",
      "internal_monologue",
    ]) {
      const raw = `<${tag}>draft {"wrong": true}</${tag}>\n{"narrative": "ok"}`;
      expect(stripThinkBlocks(raw)).toBe('{"narrative": "ok"}');
    }
  });

  it("strips leading orphan closing tag when opening tag was omitted", () => {
    const raw = `internal brainstorm {"draft": 1}</thinking>\n{"narrative": "real"}`;
    expect(stripThinkBlocks(raw)).toBe('{"narrative": "real"}');
  });

  it("strips unclosed trailing reasoning block when truncated at max_tokens", () => {
    const raw = `{"narrative": "partial"}\n<think>never closed because max_tokens`;
    expect(stripThinkBlocks(raw)).toBe('{"narrative": "partial"}');
    expect(stripThinkBlocks(`<think>only reasoning truncated`)).toBe("");
  });
});

describe("stripTrailingCommas & parseStrictOrRepaired", () => {
  it("strips trailing commas outside strings while preserving commas inside strings", () => {
    const input = '{"narrative": "hello, }", "choices": ["a", "b",],}';
    expect(stripTrailingCommas(input)).toBe(
      '{"narrative": "hello, }", "choices": ["a", "b"]}',
    );
    expect(parseStrictOrRepaired(input)).toEqual({
      narrative: "hello, }",
      choices: ["a", "b"],
    });
  });
});

describe("extractJsonPayload with CoT blocks", () => {
  it("ignores braces and fenced JSON inside <think> / <thinking> blocks", () => {
    const raw = [
      "<thinking>",
      'Let me draft a JSON snippet: ```json\n{"narrative": "wrong"}\n```',
      "</thinking>",
      '{"narrative": "final story", "statePatch": {"characterMood": []}}',
    ].join("\n");
    expect(extractJsonPayload(raw)).toEqual({
      narrative: "final story",
      statePatch: { characterMood: [] },
    });
  });

  it("returns null when only unclosed <think> content exists", () => {
    expect(
      extractJsonPayload('<think>{"narrative": "draft inside unclosed think"}'),
    ).toBeNull();
  });
});
