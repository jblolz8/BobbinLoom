import { describe, expect, it } from "vitest";
import {
  evaluatePromptMacros,
  expandMacros,
  expandPromptMacrosInText,
  expandUserMacro,
  type MacroEntryInput,
  type PromptMacroContext,
} from "../src/engine/macros";

describe("expandMacros", () => {
  it("expands {{char}} and {{user}}", () => {
    expect(expandMacros("{{char}} talks to {{user}}", "Mira", "Anon")).toBe(
      "Mira talks to Anon",
    );
  });

  it("expands mixed-case macros ({{Char}}/{{User}})", () => {
    expect(
      expandMacros("{{Char}} greets {{User}} warmly.", "Mira", "Anon"),
    ).toBe("Mira greets Anon warmly.");
  });

  it("passes text without macros through unchanged", () => {
    expect(expandMacros("plain sheet text", "Mira", "Anon")).toBe(
      "plain sheet text",
    );
  });

  it("returns empty text unchanged", () => {
    expect(expandMacros("", "Mira", "Anon")).toBe("");
  });

  it("expands {{user}} to the player name (e.g. Anon)", () => {
    expect(expandMacros("{{user}} enters the room.", "Mira", "Anon")).toBe(
      "Anon enters the room.",
    );
  });

  it("expands multiple occurrences of the same macro", () => {
    expect(
      expandMacros("{{char}} and {{char}} love {{user}}", "Mira", "Anon"),
    ).toBe("Mira and Mira love Anon");
  });

  it("does not modify the source text (runtime-only expansion)", () => {
    const source = "{{char}} eyes {{user}}.";
    const out = expandMacros(source, "Mira", "Anon");
    expect(out).toBe("Mira eyes Anon.");
    expect(source).toBe("{{char}} eyes {{user}}.");
  });

  it("tolerates internal whitespace inside the braces", () => {
    expect(expandMacros("{{ char }} meets {{ user }}", "Mira", "Anon")).toBe(
      "Mira meets Anon",
    );
  });

  it("expands both macros on every occurrence, not just the first", () => {
    expect(
      expandMacros("{{user}} {{user}} {{char}} {{char}}", "Mira", "Anon"),
    ).toBe("Anon Anon Mira Mira");
  });

  it("leaves lookalike brace text alone", () => {
    const text = "{not a macro} {{chars}} {{character}} {{user-name}}";
    expect(expandMacros(text, "Mira", "Anon")).toBe(text);
  });
});

describe("expandUserMacro", () => {
  it("substitutes {{user}} and leaves {{char}} literal", () => {
    // A shared/ownerless surface has no character to name: guessing one would
    // substitute a wrong name, so {{char}} is deliberately preserved.
    expect(expandUserMacro("{{char}} guards {{user}}", "Anon")).toBe(
      "{{char}} guards Anon",
    );
  });

  it("is case-insensitive and tolerates internal whitespace", () => {
    expect(expandUserMacro("{{USER}} and {{ user }}", "Anon")).toBe(
      "Anon and Anon",
    );
  });

  it("leaves lookalike brace text alone (no {{char}} name match)", () => {
    const text = "{{chars}} {{character}} {char}";
    expect(expandUserMacro(text, "Anon")).toBe(text);
  });
});

describe("evaluatePromptMacros", () => {
  it("isolates disabled entries, preserves multi-colon setvar values, and handles variable arithmetic transitions & deletion", () => {
    const entries: MacroEntryInput[] = [
      {
        id: "disabled",
        enabled: false,
        content: "{{setvar::trap::BAD}}{{incvar::c}}",
      },
      {
        id: "colon",
        enabled: true,
        content:
          "{{setvar::colon::a::b}}colon={{getvar::colon}}|trapHas={{hasvar::trap}}|trapVal={{getvar::trap}}|cVal={{getvar::c}}",
      },
      {
        id: "lifecycle",
        enabled: true,
        content:
          "{{setvar::k::}}has1={{hasvar::k}}|{{addvar::k::5}}v1={{getvar::k}}|{{addvar::k::3}}v2={{getvar::k}}|inc={{incvar::k}}|dec={{decvar::k}}|{{deletevar::k}}has2={{hasvar::k}}|v3={{getvar::k}}",
      },
      {
        id: "word",
        enabled: true,
        content:
          "{{setvar::word::hi}}{{addvar::word::!}}concat={{getvar::word}}|inc={{incvar::word}}",
      },
    ];

    const res = evaluatePromptMacros(entries, {});

    expect(res.resolvedContentById.has("disabled")).toBe(false);
    expect(res.variables.has("trap")).toBe(false);
    expect(res.variables.has("c")).toBe(false);

    expect(res.variables.get("colon")).toBe("a::b");
    expect(res.resolvedContentById.get("colon")).toBe(
      "colon=a::b|trapHas=false|trapVal=|cVal=",
    );

    expect(res.resolvedContentById.get("lifecycle")).toBe(
      "has1=true|v1=5|v2=8|inc=9|dec=8|has2=false|v3=",
    );
    expect(res.variables.has("k")).toBe(false);

    expect(res.resolvedContentById.get("word")).toBe("concat=hi!|inc=1");
    expect(res.variables.get("word")).toBe("1");
  });

  it("enforces degenerate dice bounds, random clamp with rng=1, empty/unclosed braces, and depth-8 vs depth-9 nesting cap", () => {
    const evalSingle = (
      text: string,
      rng: () => number,
      ctx: PromptMacroContext = {},
    ) =>
      expandPromptMacrosInText(
        text,
        { ...ctx, rng },
        new Map(),
        new Set(),
        new Set(),
      );

    const zeroRng = () => 0;
    expect(evalSingle("{{roll::0d6}}", zeroRng)).toBe("1");
    expect(evalSingle("{{roll::500d6}}", zeroRng)).toBe("100");
    expect(evalSingle("{{roll::1d0}}", zeroRng)).toBe("1");
    expect(evalSingle("{{roll::d6-10}}", zeroRng)).toBe("-9");
    expect(evalSingle("{{roll::}}", zeroRng)).toBe("0");
    expect(evalSingle("{{roll::invalid}}", zeroRng)).toBe("0");

    expect(evalSingle("{{roll::250d500000}}", () => 0.9999999)).toBe(
      "10000000",
    );
    expect(evalSingle("{{random::a::b::c}}", () => 1)).toBe("c");

    expect(evalSingle("{{}}", zeroRng)).toBe("{{}}");
    expect(evalSingle("{{user", zeroRng, { userName: "Anon" })).toBe(
      "{{user",
    );

    const setupChain = [
      "{{setvar::p0::p1}}",
      "{{setvar::p1::p2}}",
      "{{setvar::p2::p3}}",
      "{{setvar::p3::p4}}",
      "{{setvar::p4::p5}}",
      "{{setvar::p5::p6}}",
      "{{setvar::p6::p7}}",
      "{{setvar::p7::p8}}",
      "{{setvar::p8::DONE}}",
    ].join("");
    const nestGetvar = (startKey: string, depth: number) =>
      `${"{{getvar::".repeat(depth)}${startKey}${"}}".repeat(depth)}`;

    const chainResult = evaluatePromptMacros(
      [
        { id: "setup", enabled: true, content: setupChain },
        { id: "depth8", enabled: true, content: nestGetvar("p1", 8) },
        { id: "depth9", enabled: true, content: nestGetvar("p0", 9) },
      ],
      {},
    );

    expect(chainResult.resolvedContentById.get("depth8")).toBe("DONE");
    const depth9Resolved = chainResult.resolvedContentById.get("depth9");
    expect(depth9Resolved).toBe("{{getvar::p8}}");
    expect(depth9Resolved).not.toContain("\uE000");
    expect(depth9Resolved).not.toContain("\uE001");
  });

  it("conserves balanced counters and stays bit-exact deterministic across a 620-entry seeded micro-soak", () => {
    const runSeededSoak = () => {
      const genRng = mulberry32(1337);
      const evalRng = mulberry32(1337);

      const counterOps: string[] = [];
      for (let i = 0; i < 300; i += 1) {
        if (i % 2 === 0) {
          counterOps.push("{{incvar::net}}", "{{decvar::net}}");
        } else {
          const delta = 1 + Math.floor(genRng() * 9);
          counterOps.push(
            `{{addvar::net::${delta}}}`,
            `{{addvar::net::${-delta}}}`,
          );
        }
      }

      for (let i = counterOps.length - 1; i > 0; i -= 1) {
        const j = Math.floor(genRng() * (i + 1));
        const left = counterOps[i];
        const right = counterOps[j];
        if (left !== undefined && right !== undefined) {
          counterOps[i] = right;
          counterOps[j] = left;
        }
      }

      const entries: MacroEntryInput[] = [
        { id: "soak-000", enabled: true, content: "{{setvar::net::0}}" },
      ];

      for (let i = 0; i < counterOps.length; i += 1) {
        const slot = i % 6;
        const delSlot = (i + 3) % 6;
        const suffix =
          i % 20 === 0
            ? `{{setvar::rot_${slot}::v${i}}}{{deletevar::rot_${delSlot}}}`
            : "";
        entries.push({
          id: `soak-${String(i + 1).padStart(3, "0")}`,
          enabled: true,
          content: `${counterOps[i]}${suffix}`,
        });
      }

      for (let i = 0; i < 19; i += 1) {
        const slot = i % 6;
        const delSlot = (i + 2) % 6;
        entries.push({
          id: `soak-${String(601 + i).padStart(3, "0")}`,
          enabled: true,
          content: `{{setvar::rot_${slot}::tail_${i}}}{{deletevar::rot_${delSlot}}}roll={{roll::250d500000}}|pick={{random::x::y::z}}`,
        });
      }

      return {
        entries,
        result: evaluatePromptMacros(entries, { rng: evalRng }),
      };
    };

    const run1 = runSeededSoak();
    const run2 = runSeededSoak();

    expect(run1.entries).toHaveLength(620);
    expect(run1.result.resolvedContentById.size).toBe(620);
    expect(run1.result.variables.get("net")).toBe("0");

    for (const value of run1.result.variables.values()) {
      expect(value).not.toContain("NaN");
      expect(value).not.toContain("Infinity");
    }

    expect([...run2.result.resolvedContentById.entries()]).toEqual([
      ...run1.result.resolvedContentById.entries(),
    ]);
    expect([...run2.result.variables.entries()]).toEqual([
      ...run1.result.variables.entries(),
    ]);
  });

  it("unshields unknown macros inside setvar values so sentinels never leak or collide across entries (BUG-005)", () => {
    const res = evaluatePromptMacros(
      [
        {
          id: "entry-1",
          enabled: true,
          content: "{{setvar::note::Hello {{unknownA}}}}",
        },
        {
          id: "entry-2",
          enabled: true,
          content: "{{unknownB}} -> {{getvar::note}}",
        },
      ],
      {},
    );

    expect(res.variables.get("note")).toBe("Hello {{unknownA}}");
    expect(res.variables.get("note")).not.toContain("\uE000");
    expect(res.resolvedContentById.get("entry-2")).toBe(
      "{{unknownB}} -> Hello {{unknownA}}",
    );
  });
});

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
