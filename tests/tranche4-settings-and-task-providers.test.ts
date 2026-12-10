import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { resolveAppSettings } from "../src/schemas/settingsDefaults";
import { migrateLegacySettingsTaskOverrides } from "../src/server/migrateLegacyTaskOverrides";
import { ProviderManager } from "../src/server/providerManager";
import { getRegistry } from "../src/server/providerRegistry";
import { providerRoutes } from "../src/server/routes/providers";
import { settingsRoutes } from "../src/server/routes/settings";

const tempDirs: string[] = [];

function makeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Tranche 4 — unified /api/settings, zod-free defaults, taskProviders & legacy migration (ADR-0003)", () => {
  it("resolveAppSettings({}) matches GET /api/settings defaults and settingsDefaults.ts has zero runtime zod import", async () => {
    const settingsDir = makeDir("bl-t4-settings-");
    const app = Fastify();
    await app.register(settingsRoutes, {
      settingsDir,
      manager: new ProviderManager(settingsDir),
    });
    try {
      const getRes = await app.inject({
        method: "GET",
        url: "/api/settings",
      });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.json()).toEqual(resolveAppSettings({}));

      const patchRes = await app.inject({
        method: "PATCH",
        url: "/api/settings",
        payload: {
          themeMode: "light",
          viewPreferences: {
            chat: { showDebug: false },
            library: { viewMode: "list" },
          },
        },
      });
      expect(patchRes.statusCode).toBe(200);
      const patched = patchRes.json() as ReturnType<typeof resolveAppSettings>;
      expect(patched.themeMode).toBe("light");
      expect(patched.viewPreferences.chat.showDebug).toBe(false);
      expect(patched.viewPreferences.chat.choicesEnabled).toBe(true);
      expect(patched.viewPreferences.library.viewMode).toBe("list");
    } finally {
      await app.close();
    }

    const defaultsSrc = readFileSync(
      join(process.cwd(), "src", "schemas", "settingsDefaults.ts"),
      "utf8",
    );
    expect(defaultsSrc).not.toMatch(/from\s+["']zod["']/);
    expect(defaultsSrc).not.toMatch(/import\s+(?!type\b)/);
  });

  it("ProviderManager.resolveTaskProvider respects explicitOverrideId > taskProviders[task] > active while embeddingTextProviderId: null stays Keyword-Only", async () => {
    const dir = makeDir("bl-t4-taskprov-");
    const manager = new ProviderManager(dir);
    const activeConn = manager.createConnection({
      label: "Active Fast",
      kind: "text",
      baseUrl: "http://127.0.0.1:1111/v1",
      model: "fast-model",
    });
    const taskConn = manager.createConnection({
      label: "Reasoning Task",
      kind: "text",
      baseUrl: "http://127.0.0.1:2222/v1",
      model: "reason-model",
    });
    const explicitConn = manager.createConnection({
      label: "Explicit Playthrough",
      kind: "text",
      baseUrl: "http://127.0.0.1:3333/v1",
      model: "explicit-model",
    });
    manager.setActiveConnection(activeConn.id);

    // 1) No task override → resolves to active
    expect(manager.resolveTaskProviderId("generation")).toBeUndefined();
    expect(manager.textConnection(manager.resolveTaskProviderId("generation"))?.id).toBe(
      activeConn.id,
    );

    // 2) Set unified task override via PUT /api/settings/providers/task-overrides
    const app = Fastify();
    await app.register(providerRoutes, { manager });
    try {
      const res = await app.inject({
        method: "PUT",
        url: "/api/settings/providers/task-overrides",
        payload: {
          generation: taskConn.id,
          brainstorm: taskConn.id,
          characterConvert: taskConn.id,
        },
      });
      expect(res.statusCode).toBe(200);
      const reg = res.json() as {
        taskProviders: Record<string, string | null>;
        generationTextProviderId: string | null;
      };
      expect(reg.taskProviders.generation).toBe(taskConn.id);
      expect(reg.taskProviders.brainstorm).toBe(taskConn.id);
      expect(reg.taskProviders.characterConvert).toBe(taskConn.id);
      expect(reg.generationTextProviderId).toBe(taskConn.id);
    } finally {
      await app.close();
    }

    // 3) Task override beats active; explicit override beats task override
    expect(manager.resolveTaskProviderId("generation")).toBe(taskConn.id);
    expect(
      manager.resolveTaskProviderId("generation", explicitConn.id),
    ).toBe(explicitConn.id);
    expect(manager.resolveTaskProviderId("characterConvert")).toBe(taskConn.id);

    // 4) Embeddings null stays strictly Disabled — Keyword Only
    expect(manager.embeddingTextProviderId()).toBeNull();
    expect(manager.getEmbeddingProvider()).toBeNull();
  });

  it("migrates legacy providers.json and user-settings.json task overrides into taskProviders without cross-importing appSettingsStore into providerRegistry.ts", () => {
    const dir = makeDir("bl-t4-migrate-");
    writeFileSync(
      join(dir, "providers.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          activeTextProviderId: "conn-active",
          activeImageProviderId: "",
          generationTextProviderId: "conn-gen",
          chapterTextProviderId: "conn-chap",
          characterTextProviderId: "conn-char",
          tagTextProviderId: "conn-tag",
          embeddingTextProviderId: null,
          connections: [
            {
              id: "conn-active",
              kind: "text",
              label: "Active",
              baseUrl: "http://127.0.0.1:8000/v1",
              model: "m1",
            },
          ],
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(dir, "user-settings.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          brainstormTextProviderId: "conn-brain",
          viewPreferences: {
            library: {
              viewMode: "grid",
              characterConvertProviderId: "conn-convert",
            },
          },
        },
        null,
        2,
      ),
    );

    expect(migrateLegacySettingsTaskOverrides(dir)).toBe(true);
    // Second run is a clean no-op
    expect(migrateLegacySettingsTaskOverrides(dir)).toBe(false);

    const reg = getRegistry(dir);
    expect(reg.taskProviders).toEqual({
      generation: "conn-gen",
      chapter: "conn-chap",
      character: "conn-char",
      tag: "conn-tag",
      brainstorm: "conn-brain",
      characterConvert: "conn-convert",
    });

    // Legacy keys stripped from user-settings.json while preserving sibling preferences
    const cleanedSettings = JSON.parse(
      readFileSync(join(dir, "user-settings.json"), "utf8"),
    ) as {
      brainstormTextProviderId?: unknown;
      viewPreferences?: { library?: Record<string, unknown> };
    };
    expect(cleanedSettings.brainstormTextProviderId).toBeUndefined();
    expect(
      cleanedSettings.viewPreferences?.library?.characterConvertProviderId,
    ).toBeUndefined();
    expect(cleanedSettings.viewPreferences?.library?.viewMode).toBe("grid");

    // Verify providerRegistry.ts never imports appSettingsStore
    const registrySrc = readFileSync(
      join(process.cwd(), "src", "server", "providerRegistry.ts"),
      "utf8",
    );
    expect(registrySrc).not.toContain("appSettingsStore");
  });
});
