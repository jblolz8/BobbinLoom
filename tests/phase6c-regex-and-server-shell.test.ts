import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_REGEX_PATTERN_LENGTH,
  parseRegexFromString,
  parseStRegexArray,
  REGEX_PLACEMENT,
} from "../src/engine/regexEngine";
import type { RegexScript } from "../src/schemas";
import { buildApp } from "../src/server";

type RegexScriptsResponse = {
  scripts: RegexScript[];
};

type RegexImportResponse = {
  scripts: RegexScript[];
  importedCount: number;
  skippedCount: number;
};

type ErrorResponse = {
  error: string;
};

describe("Phase 6C — Regex Engine, Regex Routes & Server Shell", () => {
  it("regexEngine_ParseRegexAndStArray_EnforcesLengthSafeIntAndPlacementBounds", () => {
    // Arrange & Act & Assert: parseRegexFromString bounds and syntax checks
    expect(parseRegexFromString("")).toBeNull();
    expect(
      parseRegexFromString("a".repeat(MAX_REGEX_PATTERN_LENGTH)),
    ).toBeInstanceOf(RegExp);
    expect(
      parseRegexFromString("a".repeat(MAX_REGEX_PATTERN_LENGTH + 1)),
    ).toBeNull();
    expect(parseRegexFromString("/abc/gg")).toBeNull();
    expect(parseRegexFromString("/[broken/")).toBeNull();

    const caseInsensitive = parseRegexFromString("/foo/gi");
    expect(caseInsensitive).toBeInstanceOf(RegExp);
    expect(caseInsensitive?.test("FOO")).toBe(true);

    // Non-arrays return empty result with zero skipped
    for (const nonArray of [null, undefined, {}, "[]", 123]) {
      expect(parseStRegexArray(nonArray)).toEqual({ scripts: [], skipped: 0 });
    }

    // Invalid array items increment skipped
    expect(parseStRegexArray([[], null, "str", 42])).toEqual({
      scripts: [],
      skipped: 4,
    });

    // Placement coercion: valid numeric/string safe integers kept, invalid filtered;
    // explicit empty array preserved; omitted placement defaults to [AI_OUTPUT].
    let seq = 0;
    const nextId = () => `rx_${++seq}`;

    const placementResult = parseStRegexArray(
      [
        {
          scriptName: "CoercedPlacement",
          findRegex: "/a/g",
          placement: [
            "  ",
            "",
            "2",
            " 5 ",
            1,
            Number.MAX_SAFE_INTEGER + 1,
            1.5,
            true,
            null,
          ],
        },
        {
          scriptName: "EmptyPlacement",
          findRegex: "/b/g",
          placement: [],
        },
        {
          scriptName: "OmittedPlacement",
          findRegex: "/c/g",
        },
      ],
      nextId,
    );

    expect(placementResult.skipped).toBe(0);
    expect(placementResult.scripts).toHaveLength(3);
    expect(placementResult.scripts[0].placement).toEqual([2, 5, 1]);
    expect(placementResult.scripts[1].placement).toEqual([]);
    expect(placementResult.scripts[2].placement).toEqual([
      REGEX_PLACEMENT.AI_OUTPUT,
    ]);

    // Depth safe-integer and truncation bounds for both minDepth and maxDepth
    const depthCases: Array<{ input: number; expected: number | null }> = [
      { input: Number.MAX_SAFE_INTEGER, expected: Number.MAX_SAFE_INTEGER },
      { input: Number.MAX_SAFE_INTEGER + 1, expected: null },
      { input: Number.POSITIVE_INFINITY, expected: null },
      { input: Number.NEGATIVE_INFINITY, expected: null },
      { input: Number.NaN, expected: null },
      { input: 3.9, expected: 3 },
      { input: -2.9, expected: -2 },
    ];

    const depthItems = depthCases.map((entry, idx) => ({
      scriptName: `Depth_${idx}`,
      findRegex: "/d/g",
      minDepth: entry.input,
      maxDepth: entry.input,
    }));
    const depthResult = parseStRegexArray(depthItems, nextId);
    expect(depthResult.skipped).toBe(0);
    expect(depthResult.scripts).toHaveLength(depthCases.length);
    for (let i = 0; i < depthCases.length; i += 1) {
      expect(depthResult.scripts[i].minDepth).toBe(depthCases[i].expected);
      expect(depthResult.scripts[i].maxDepth).toBe(depthCases[i].expected);
    }

    // substituteRegex bounds: valid {0, 1, 2} preserved, invalid coerced to 0
    const substituteCases: Array<{ input: unknown; expected: number }> = [
      { input: -1, expected: 0 },
      { input: 3, expected: 0 },
      { input: 1.5, expected: 0 },
      { input: "2", expected: 0 },
      { input: 0, expected: 0 },
      { input: 1, expected: 1 },
      { input: 2, expected: 2 },
    ];

    const subItems = substituteCases.map((entry, idx) => ({
      scriptName: `Sub_${idx}`,
      findRegex: "/s/g",
      substituteRegex: entry.input,
    }));
    const subResult = parseStRegexArray(subItems, nextId);
    expect(subResult.skipped).toBe(0);
    expect(subResult.scripts).toHaveLength(substituteCases.length);
    for (let i = 0; i < substituteCases.length; i += 1) {
      expect(subResult.scripts[i].substituteRegex).toBe(
        substituteCases[i].expected,
      );
    }
  });

  it("BUG-072: regexEngine_ParseStRegexArray_NormalizesNegativeZeroDepths", () => {
    const { scripts, skipped } = parseStRegexArray(
      [
        {
          scriptName: "NegZero",
          findRegex: "x",
          minDepth: -0.5,
          maxDepth: -0.5,
        },
      ],
      () => "rx_1",
    );

    expect(skipped).toBe(0);
    expect(scripts).toHaveLength(1);
    expect(Object.is(scripts[0].minDepth, 0)).toBe(true);
    expect(Object.is(scripts[0].maxDepth, 0)).toBe(true);
  });

  it("regexRoutes_ImportAndPut_EnforceSchemaRejectionAndMergeModes", async () => {
    const settingsDir = mkdtempSync(join(tmpdir(), "bl-p6c-regex-"));
    let app: Awaited<ReturnType<typeof buildApp>> | undefined;

    try {
      app = await buildApp({
        logger: false,
        serveStatic: false,
        settingsDir,
      });

      // Invalid import payloads return HTTP 400
      for (const invalidPayload of [
        { contents: {} },
        { contents: "not-array" },
        {},
      ]) {
        const res = await app.inject({
          method: "POST",
          url: "/api/settings/regex-scripts/import",
          payload: invalidPayload,
        });
        expect(res.statusCode).toBe(400);
      }

      const seedScript = {
        id: "rx_seed",
        scriptName: "Seed Rule",
        findRegex: "/foo/g",
        replaceString: "bar",
        placement: [REGEX_PLACEMENT.AI_OUTPUT],
        promptOnly: true,
      };

      // Seed 1 valid script
      const seedRes = await app.inject({
        method: "POST",
        url: "/api/settings/regex-scripts/import",
        payload: { contents: [seedScript] },
      });
      expect(seedRes.statusCode).toBe(201);
      const seedBody = seedRes.json<RegexImportResponse>();
      expect(seedBody.importedCount).toBe(1);
      expect(seedBody.skippedCount).toBe(0);
      expect(seedBody.scripts).toHaveLength(1);
      expect(seedBody.scripts[0].id).toBe("rx_seed");

      // Empty array with replace: false preserves existing scripts
      const preserveRes = await app.inject({
        method: "POST",
        url: "/api/settings/regex-scripts/import",
        payload: { contents: [], replace: false },
      });
      expect(preserveRes.statusCode).toBe(201);
      const preserveBody = preserveRes.json<RegexImportResponse>();
      expect(preserveBody.importedCount).toBe(0);
      expect(preserveBody.skippedCount).toBe(0);
      expect(preserveBody.scripts).toHaveLength(1);
      expect(preserveBody.scripts[0].id).toBe("rx_seed");

      // Mixed suite with replace: false appends valid scripts and skips invalid entries
      const validObj = {
        id: "rx_second",
        scriptName: "Second Rule",
        findRegex: "/baz/g",
        replaceString: "qux",
        placement: [REGEX_PLACEMENT.AI_OUTPUT],
      };
      const mixedRes = await app.inject({
        method: "POST",
        url: "/api/settings/regex-scripts/import",
        payload: {
          contents: [validObj, null, [], { findRegex: "b" }],
          replace: false,
        },
      });
      expect(mixedRes.statusCode).toBe(201);
      const mixedBody = mixedRes.json<RegexImportResponse>();
      expect(mixedBody.importedCount).toBe(2);
      expect(mixedBody.skippedCount).toBe(2);
      expect(mixedBody.scripts).toHaveLength(3);

      // Empty array with replace: true clears all scripts
      const clearRes = await app.inject({
        method: "POST",
        url: "/api/settings/regex-scripts/import",
        payload: { contents: [], replace: true },
      });
      expect(clearRes.statusCode).toBe(201);
      const clearBody = clearRes.json<RegexImportResponse>();
      expect(clearBody.importedCount).toBe(0);
      expect(clearBody.skippedCount).toBe(0);
      expect(clearBody.scripts).toHaveLength(0);

      // Re-seed 1 valid script, then reject invalid PUT bodies without altering disk state
      const reseedRes = await app.inject({
        method: "POST",
        url: "/api/settings/regex-scripts/import",
        payload: { contents: [seedScript], replace: true },
      });
      expect(reseedRes.statusCode).toBe(201);
      const expectedScripts = reseedRes.json<RegexImportResponse>().scripts;

      for (const invalidPut of [
        { scripts: [{ id: "x", substituteRegex: 99 }] },
        { scripts: "bad" },
      ]) {
        const putRes = await app.inject({
          method: "PUT",
          url: "/api/settings/regex-scripts",
          payload: invalidPut,
        });
        expect(putRes.statusCode).toBe(400);
      }

      const getRes = await app.inject({
        method: "GET",
        url: "/api/settings/regex-scripts",
      });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.json<RegexScriptsResponse>().scripts).toEqual(
        expectedScripts,
      );
    } finally {
      if (app) await app.close();
      rmSync(settingsDir, { recursive: true, force: true });
    }
  });

  it.skipIf(!existsSync(resolve("dist/index.html")))(
    "serverNotFoundHandler_ApiAndAssetsWithQueryStringsVsRootShell_Enforces404AndThemeNoStore",
    async () => {
      const settingsDir = mkdtempSync(join(tmpdir(), "bl-p6c-shell-"));
      let app: Awaited<ReturnType<typeof buildApp>> | undefined;

      try {
        app = await buildApp({
          logger: false,
          serveStatic: true,
          settingsDir,
        });

        const notFoundRequests: Array<{
          method: "GET" | "POST";
          url: string;
        }> = [
          { method: "GET", url: "/api/nonexistent?play=pt_1" },
          { method: "GET", url: "/api/?tab=characters" },
          { method: "POST", url: "/api/nonexistent" },
          { method: "GET", url: "/assets/nonexistent-chunk.js?v=123" },
          { method: "GET", url: "/assets/missing-dir/?foo=bar" },
        ];

        for (const req of notFoundRequests) {
          const res = await app.inject({
            method: req.method,
            url: req.url,
          });
          expect(res.statusCode).toBe(404);
          expect(res.json<ErrorResponse>()).toEqual({ error: "Not found" });
        }

        // Existing static `dist/assets/` directory refuses directory listing with 403 (never SPA HTML)
        const assetsDirRes = await app.inject({
          method: "GET",
          url: "/assets/?foo=bar",
        });
        expect(assetsDirRes.statusCode).toBe(403);
        expect(
          String(assetsDirRes.headers["content-type"] ?? ""),
        ).not.toContain("text/html");

        for (const shellUrl of [
          "/",
          "/?play=pt_1",
          "/?next=/api/secret&asset=/assets/missing.js",
          "/index.html?play=pt_1",
        ]) {
          const res = await app.inject({
            method: "GET",
            url: shellUrl,
          });
          expect(res.statusCode).toBe(200);
          expect(String(res.headers["content-type"] ?? "")).toContain(
            "text/html",
          );
          expect(res.headers["cache-control"]).toBe("no-store");
          expect(res.body).toContain('<style id="theme-first-paint">');
          expect(res.body).toContain("data-theme=");
        }
      } finally {
        if (app) await app.close();
        rmSync(settingsDir, { recursive: true, force: true });
      }
    },
  );
});
