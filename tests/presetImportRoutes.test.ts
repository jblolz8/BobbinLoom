import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { presetRoutes } from "../src/server/routes/presets";
import { settingsRoutes } from "../src/server/routes/settings";
import { DEFAULT_CHARACTER_FORMAT } from "../src/engine/characterFormat";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../src/engine/imageDefaults";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("preset import & global regex routes (isolated temp dirs)", () => {
  it("imports a SillyTavern preset and round-trips global regex scripts", async () => {
    const settingsDir = createTempDir("bl-presets-");

    // Seed shipped presets file in the temp data directory
    writeFileSync(
      join(settingsDir, "prompt-presets.json"),
      JSON.stringify([
        {
          id: "default",
          name: "Default",
          readonly: true,
          modules: {
            turn: [
              {
                id: "core-gm",
                name: "Core GM",
                description: "",
                content: "Stay grounded.",
                order: 1,
                enabled: true,
              },
            ],
          },
          characterFormat: DEFAULT_CHARACTER_FORMAT,
          imageGeneration: DEFAULT_IMAGE_GENERATION_SETTINGS,
        },
      ]),
      "utf8",
    );

    const app = Fastify();
    await app.register(presetRoutes, { settingsDir });
    await app.register(settingsRoutes, { settingsDir });

    const importRes = await app.inject({
      method: "POST",
      url: "/api/prompt-presets/import",
      payload: {
        filename: "My ST Preset.json",
        contents: {
          temperature: 1.3,
          squash_system_messages: false,
          assistant_prefill: "<think>",
          prompts: [
            {
              identifier: "main",
              name: "Main",
              role: "system",
              content: "Hello {{user}}",
            },
            {
              identifier: "chatHistory",
              name: "Chat History",
              marker: true,
            },
          ],
          prompt_order: [
            {
              character_id: 100001,
              order: [
                { identifier: "main", enabled: true },
                { identifier: "chatHistory", enabled: true },
              ],
            },
          ],
          extensions: {
            regex_scripts: [
              {
                id: "rx-1",
                scriptName: "Strip tag",
                findRegex: "/<hidden>.*?<\\/hidden>/gs",
                replaceString: "",
                placement: [2],
                promptOnly: true,
                markdownOnly: false,
              },
            ],
          },
        },
      },
    });

    expect(importRes.statusCode).toBe(201);
    const imported = importRes.json() as {
      preset: {
        id: string;
        name: string;
        squashSystemMessages?: boolean;
        assistantPrefill?: string;
        regexScripts?: Array<{ id: string }>;
      };
      report: { importedEntries: number; importedRegexScripts: number };
    };
    expect(imported.preset.name).toBe("My ST Preset");
    expect(imported.preset.squashSystemMessages).toBe(false);
    expect(imported.preset.assistantPrefill).toBe("<think>");
    expect(imported.preset.regexScripts).toHaveLength(1);
    expect(imported.report.importedRegexScripts).toBe(1);

    // Import into Global Regex Scripts
    const rxImport = await app.inject({
      method: "POST",
      url: "/api/settings/regex-scripts/import",
      payload: {
        contents: [
          {
            id: "global-1",
            scriptName: "Highlight",
            findRegex: "/\\*(.*?)\\*/g",
            replaceString: "<em>$1</em>",
            placement: [2],
            markdownOnly: true,
            promptOnly: false,
          },
        ],
      },
    });
    expect(rxImport.statusCode).toBe(201);
    const rxImportBody = rxImport.json() as {
      importedCount: number;
      scripts: Array<{ id: string; scriptName: string }>;
    };
    expect(rxImportBody.importedCount).toBe(1);
    expect(rxImportBody.scripts).toHaveLength(1);

    // GET global regex scripts returns the saved list
    const rxGet = await app.inject({
      method: "GET",
      url: "/api/settings/regex-scripts",
    });
    expect(rxGet.statusCode).toBe(200);
    expect(
      (rxGet.json() as { scripts: Array<{ scriptName: string }> }).scripts[0]
        ?.scriptName,
    ).toBe("Highlight");

    // PUT replaces global regex scripts
    const rxPut = await app.inject({
      method: "PUT",
      url: "/api/settings/regex-scripts",
      payload: { scripts: [] },
    });
    expect(rxPut.statusCode).toBe(200);
    expect((rxPut.json() as { scripts: unknown[] }).scripts).toHaveLength(0);

    await app.close();
  });
});
