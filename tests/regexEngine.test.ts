import { describe, expect, it } from "vitest";
import {
  applyRegexScripts,
  MAX_REGEX_INPUT_LENGTH,
  MAX_REGEX_PATTERN_LENGTH,
  parseRegexFromString,
  parseStRegexArray,
  REGEX_PLACEMENT,
  runSingleRegexScript,
  SUBSTITUTE_FIND_REGEX,
} from "../src/engine/regexEngine";
import type { RegexScript } from "../src/schemas";

function makeScript(overrides: Partial<RegexScript>): RegexScript {
  return {
    id: "rx_1",
    scriptName: "Test",
    findRegex: "/foo/g",
    replaceString: "bar",
    trimStrings: [],
    placement: [REGEX_PLACEMENT.AI_OUTPUT],
    disabled: false,
    markdownOnly: false,
    promptOnly: true,
    runOnEdit: false,
    substituteRegex: SUBSTITUTE_FIND_REGEX.NONE,
    minDepth: null,
    maxDepth: null,
    ...overrides,
  };
}

describe("applyRegexScripts", () => {
  it("isolates Prompt-Only vs Display-Only modes and enforces minDepth / maxDepth", () => {
    const scripts = [
      makeScript({
        id: "p1",
        findRegex: "/<state>.*?<\\/state>/gs",
        replaceString: "",
        promptOnly: true,
        markdownOnly: false,
        minDepth: 2,
      }),
      makeScript({
        id: "d1",
        findRegex: '/"([^"]+)"/g',
        replaceString: '<span style="color:gold">"$1"</span>',
        promptOnly: false,
        markdownOnly: true,
      }),
    ];

    // Depth 1 (too recent for minDepth: 2) -> untouched in prompt mode
    expect(
      applyRegexScripts('Hi "there" <state>keep</state>', scripts, {
        placement: REGEX_PLACEMENT.AI_OUTPUT,
        mode: "prompt",
        depth: 1,
      }).text,
    ).toBe('Hi "there" <state>keep</state>');

    // Depth 2 -> strips <state> in prompt mode, does NOT apply Display-Only span
    expect(
      applyRegexScripts('Hi "there" <state>drop</state>', scripts, {
        placement: REGEX_PLACEMENT.AI_OUTPUT,
        mode: "prompt",
        depth: 2,
      }).text,
    ).toBe('Hi "there" ');

    // Display mode -> applies <span>, does NOT strip <state>
    expect(
      applyRegexScripts('Hi "there" <state>keep</state>', scripts, {
        placement: REGEX_PLACEMENT.AI_OUTPUT,
        mode: "display",
        depth: 2,
      }).text,
    ).toBe('Hi <span style="color:gold">"there"</span> <state>keep</state>');
  });

  it("supports {{match}}, trimStrings, and substituteRegex ESCAPED macros", () => {
    const script = makeScript({
      findRegex: "/{{user}} says: ([^.]+)/gi",
      replaceString: "[{{match}} -> $1]",
      trimStrings: ["secret "],
      substituteRegex: SUBSTITUTE_FIND_REGEX.ESCAPED,
      promptOnly: true,
    });
    const res = applyRegexScripts("A.B says: secret hello.", [script], {
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      mode: "prompt",
      macroContext: { userName: "A.B" },
    });
    expect(res.text).toBe("[A.B says: hello -> hello].");
  });

  it("skips oversized inputs safely and survives invalid regex patterns without throwing", () => {
    const bad = makeScript({ findRegex: "/([unclosed/g" });
    expect(
      applyRegexScripts("hello", [bad], {
        placement: REGEX_PLACEMENT.AI_OUTPUT,
        mode: "prompt",
      }).text,
    ).toBe("hello");

    const huge = "a".repeat(MAX_REGEX_INPUT_LENGTH + 5);
    const res = applyRegexScripts(huge, [makeScript({})], {
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      mode: "prompt",
    });
    expect(res.text).toBe(huge);
    expect(res.warnings[0]).toContain("exceeded safety limit");
  });
});

describe("parseStRegexArray", () => {
  it("parses valid ST regex objects and skips non-objects", () => {
    const { scripts, skipped } = parseStRegexArray([
      {
        scriptName: "Color",
        findRegex: '/"([^"]+)"/g',
        replaceString: "<span>$1</span>",
        placement: [2],
        markdownOnly: true,
      },
      null,
    ]);
    expect(scripts).toHaveLength(1);
    expect(skipped).toBe(1);
    expect(scripts[0].markdownOnly).toBe(true);
    expect(scripts[0].id).toBeTruthy();
  });
});

describe("regexEngine contracts and edge cases", () => {
  it("enforces capture group bounds ($0/$1/$2/$9), unmatched optional groups, named groups, macro-expanded trimStrings, and RAW vs ESCAPED substituteRegex", () => {
    const captureScript = makeScript({
      findRegex: "/(a)(bar)?/",
      replaceString: "[$0|$1|$2|$9]",
    });
    expect(runSingleRegexScript(captureScript, "a")).toBe("[a|a||]");

    const leakCheckScript = makeScript({
      findRegex: "/(a)(bar)?/",
      replaceString: "[$0|$1|$2|$3|$4|$9]",
    });
    expect(runSingleRegexScript(leakCheckScript, "a")).toBe("[a|a||||]");

    const namedScript = makeScript({
      findRegex: "/(?<w>\\w+)/g",
      replaceString: "$<w>-$<missing>",
    });
    expect(runSingleRegexScript(namedScript, "hi")).toBe("hi-");

    const trimScript = makeScript({
      findRegex: "/^(.*)$/",
      replaceString: "$1",
      trimStrings: ["{{user}}:", ""],
    });
    expect(
      runSingleRegexScript(trimScript, "Alex:hello", { userName: "Alex" }),
    ).toBe("hello");

    const rawMacroScript = makeScript({
      findRegex: "/{{user}}/g",
      replaceString: "HERO",
      substituteRegex: SUBSTITUTE_FIND_REGEX.RAW,
    });
    expect(
      runSingleRegexScript(rawMacroScript, "AXB", { userName: "A.B" }),
    ).toBe("HERO");
    expect(
      runSingleRegexScript(rawMacroScript, "AXB Bob", { userName: "Bob" }),
    ).toBe("AXB HERO");

    const escapedMacroScript = makeScript({
      findRegex: "/{{user}}/g",
      replaceString: "HERO",
      substituteRegex: SUBSTITUTE_FIND_REGEX.ESCAPED,
    });
    expect(
      runSingleRegexScript(escapedMacroScript, "AXB", { userName: "A.B" }),
    ).toBe("AXB");
    expect(
      runSingleRegexScript(escapedMacroScript, "A.B", { userName: "A.B" }),
    ).toBe("HERO");
    expect(
      runSingleRegexScript(escapedMacroScript, "A.B C+D", { userName: "C+D" }),
    ).toBe("A.B HERO");
  });

  it("enforces exact input length boundary (100_000), oversized pattern skip (2002 chars), deterministic budgetMs: -1 cutoff, depth 0/0, raw mode, and isEdit/runOnEdit gating", () => {
    const boundaryScript = makeScript({
      findRegex: "/^a/",
      replaceString: "b",
      promptOnly: true,
    });

    const exactInput = "a".repeat(MAX_REGEX_INPUT_LENGTH);
    const exactRes = applyRegexScripts(exactInput, [boundaryScript], {
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      mode: "prompt",
    });
    expect(exactRes.appliedCount).toBe(1);
    expect(exactRes.warnings).toEqual([]);
    expect(exactRes.text).toBe(`b${"a".repeat(MAX_REGEX_INPUT_LENGTH - 1)}`);

    const overInput = "a".repeat(MAX_REGEX_INPUT_LENGTH + 1);
    const overRes = applyRegexScripts(overInput, [boundaryScript], {
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      mode: "prompt",
    });
    expect(overRes.appliedCount).toBe(0);
    expect(overRes.text).toBe(overInput);
    expect(overRes.warnings).toHaveLength(1);
    expect(overRes.warnings[0]).toContain("exceeded safety limit");

    const oversizedPatternScript = makeScript({
      scriptName: "TooLong",
      findRegex: `/${"a".repeat(MAX_REGEX_PATTERN_LENGTH)}/`,
      replaceString: "b",
      promptOnly: true,
    });
    expect(oversizedPatternScript.findRegex).toHaveLength(
      MAX_REGEX_PATTERN_LENGTH + 2,
    );
    const patternSkipRes = applyRegexScripts("aaa", [oversizedPatternScript], {
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      mode: "prompt",
    });
    expect(patternSkipRes.text).toBe("aaa");
    expect(patternSkipRes.appliedCount).toBe(0);
    expect(patternSkipRes.warnings).toHaveLength(1);
    expect(patternSkipRes.warnings[0]).toContain("pattern length exceeds");

    const budgetRes = applyRegexScripts(
      "foo",
      [
        makeScript({
          findRegex: "/foo/g",
          replaceString: "bar",
          promptOnly: true,
        }),
      ],
      {
        placement: REGEX_PLACEMENT.AI_OUTPUT,
        mode: "prompt",
        budgetMs: -1,
      },
    );
    expect(budgetRes.text).toBe("foo");
    expect(budgetRes.appliedCount).toBe(0);
    expect(budgetRes.warnings).toHaveLength(1);
    expect(budgetRes.warnings[0]).toContain("Regex execution budget");

    const depthZeroScript = makeScript({
      findRegex: "/foo/g",
      replaceString: "bar",
      promptOnly: true,
      minDepth: 0,
      maxDepth: 0,
    });
    expect(
      applyRegexScripts("foo", [depthZeroScript], {
        placement: REGEX_PLACEMENT.AI_OUTPUT,
        mode: "prompt",
        depth: 0,
      }).text,
    ).toBe("bar");
    expect(
      applyRegexScripts("foo", [depthZeroScript], {
        placement: REGEX_PLACEMENT.AI_OUTPUT,
        mode: "prompt",
        depth: 1,
      }).text,
    ).toBe("foo");

    const rawModeScripts = [
      makeScript({
        id: "raw_only",
        findRegex: "/a/g",
        replaceString: "A",
        markdownOnly: false,
        promptOnly: false,
      }),
      makeScript({
        id: "prompt_only",
        findRegex: "/b/g",
        replaceString: "B",
        markdownOnly: false,
        promptOnly: true,
      }),
      makeScript({
        id: "display_only",
        findRegex: "/c/g",
        replaceString: "C",
        markdownOnly: true,
        promptOnly: false,
      }),
    ];
    const rawModeRes = applyRegexScripts("abc", rawModeScripts, {
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      mode: "raw",
    });
    expect(rawModeRes.text).toBe("Abc");
    expect(rawModeRes.appliedCount).toBe(1);

    const editScripts = [
      makeScript({
        id: "no_edit",
        findRegex: "/x/g",
        replaceString: "X",
        promptOnly: true,
        runOnEdit: false,
      }),
      makeScript({
        id: "on_edit",
        findRegex: "/y/g",
        replaceString: "Y",
        promptOnly: true,
        runOnEdit: true,
      }),
    ];
    const editRes = applyRegexScripts("xy", editScripts, {
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      mode: "prompt",
      isEdit: true,
    });
    expect(editRes.text).toBe("xY");
    expect(editRes.appliedCount).toBe(1);
  });

  it("coerces malformed fields safely in parseStRegexArray and skips non-object items", () => {
    expect(parseStRegexArray(null)).toEqual({ scripts: [], skipped: 0 });
    expect(parseStRegexArray({})).toEqual({ scripts: [], skipped: 0 });

    let seq = 0;
    const { scripts, skipped } = parseStRegexArray(
      [
        null,
        42,
        {
          scriptName: "  ",
          findRegex: "/x/g",
          placement: ["2", "bad", 1.5],
          trimStrings: ["ok", 99],
          substituteRegex: 99,
          minDepth: 2.9,
          maxDepth: Number.NaN,
          disabled: 1,
        },
      ],
      () => `det_${++seq}`,
    );

    expect(skipped).toBe(2);
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toEqual({
      id: "det_1",
      scriptName: "Untitled Regex",
      findRegex: "/x/g",
      replaceString: "",
      trimStrings: ["ok"],
      placement: [2],
      disabled: true,
      markdownOnly: false,
      promptOnly: false,
      runOnEdit: false,
      substituteRegex: 0,
      minDepth: 2,
      maxDepth: null,
    });
  });

  it("resets lastIndex on cached /g and /y regexes across repeated runSingleRegexScript and parseRegexFromString calls", () => {
    const stickyRe = parseRegexFromString("/foo/y");
    const globalRe = parseRegexFromString("/foo/g");
    expect(stickyRe).not.toBeNull();
    expect(globalRe).not.toBeNull();
    if (!stickyRe || !globalRe) {
      throw new Error("Expected /foo/y and /foo/g to compile");
    }

    stickyRe.lastIndex = 3;
    const stickyHit = parseRegexFromString("/foo/y");
    expect(stickyHit).toBe(stickyRe);
    expect(stickyHit?.lastIndex).toBe(0);

    globalRe.lastIndex = 3;
    const globalHit = parseRegexFromString("/foo/g");
    expect(globalHit).toBe(globalRe);
    expect(globalHit?.lastIndex).toBe(0);

    const stickyScript = makeScript({
      findRegex: "/foo/y",
      replaceString: "baz",
    });
    const globalScript = makeScript({
      findRegex: "/foo/g",
      replaceString: "baz",
    });

    // Consecutive calls without manual intervention also verify sticky lastIndex reset.
    expect(runSingleRegexScript(stickyScript, "foo bar")).toBe("baz bar");
    expect(runSingleRegexScript(stickyScript, "foo foo")).toBe("baz foo");

    for (let i = 0; i < 3; i += 1) {
      stickyRe.lastIndex = 3;
      expect(runSingleRegexScript(stickyScript, "foo bar")).toBe("baz bar");
      stickyRe.lastIndex = 3;
      expect(runSingleRegexScript(stickyScript, "foo foo")).toBe("baz foo");

      globalRe.lastIndex = 3;
      expect(runSingleRegexScript(globalScript, "foo bar")).toBe("baz bar");
      globalRe.lastIndex = 3;
      expect(runSingleRegexScript(globalScript, "foo foo")).toBe("baz baz");
    }

    expect(parseRegexFromString("/foo/y")?.lastIndex).toBe(0);
    expect(parseRegexFromString("/foo/g")?.lastIndex).toBe(0);
  });

  it("enforces exact 500-entry LRU cache eviction, MRU promotion, and 1200-pattern churn determinism", () => {
    let r0: RegExp | null = null;
    let r1: RegExp | null = null;
    for (let i = 0; i < 500; i += 1) {
      const compiled = parseRegexFromString(`/lru_probe_${i}/g`);
      if (i === 0) r0 = compiled;
      if (i === 1) r1 = compiled;
    }
    expect(r0).not.toBeNull();
    expect(r1).not.toBeNull();

    // Re-fetching probe 0 promotes it to MRU, leaving probe 1 as LRU.
    expect(parseRegexFromString("/lru_probe_0/g")).toBe(r0);

    // Inserting entry 500 evicts probe 1 while retaining probe 0.
    expect(parseRegexFromString("/lru_probe_500/g")).not.toBeNull();
    expect(parseRegexFromString("/lru_probe_1/g")).not.toBe(r1);
    expect(parseRegexFromString("/lru_probe_0/g")).toBe(r0);

    const churnScripts = Array.from({ length: 1200 }, (_, i) =>
      makeScript({
        id: `churn_${i}`,
        findRegex: `/churn_${i}_(\\d+)/g`,
        replaceString: `[$1:${i}]`,
      }),
    );

    const pass1 = churnScripts.map((script, i) =>
      runSingleRegexScript(script, `churn_${i}_42`),
    );
    const pass2 = churnScripts.map((script, i) =>
      runSingleRegexScript(script, `churn_${i}_42`),
    );

    expect(pass1[0]).toBe("[42:0]");
    expect(pass1[1199]).toBe("[42:1199]");
    expect(pass2).toEqual(pass1);
  });
});
