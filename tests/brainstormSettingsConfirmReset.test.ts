import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { AppSettingsSchema } from "../src/schemas";
import {
  DEFAULT_APP_SETTINGS,
  resolveAppSettings,
} from "../src/schemas/settingsDefaults";
import { ProviderManager } from "../src/server/providerManager";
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

describe("Brainstorm confirmReset server-owned preference (ADR-0003)", () => {
  it("schema accepts optional brainstormConfirmReset and defaults resolve to true", () => {
    const parsedLegacy = AppSettingsSchema.parse({ schemaVersion: 1 });
    expect(parsedLegacy.brainstormConfirmReset).toBeUndefined();

    const parsedFalse = AppSettingsSchema.parse({
      schemaVersion: 1,
      brainstormConfirmReset: false,
    });
    expect(parsedFalse.brainstormConfirmReset).toBe(false);

    expect(DEFAULT_APP_SETTINGS.brainstormConfirmReset).toBe(true);
    expect(resolveAppSettings({}).brainstormConfirmReset).toBe(true);
    expect(
      resolveAppSettings({ brainstormConfirmReset: false })
        .brainstormConfirmReset,
    ).toBe(false);
  });

  it("GET/PUT /api/settings/brainstorm and GET/PATCH /api/settings persist confirmReset cleanly", async () => {
    const settingsDir = makeDir("bl-brainstorm-confirm-reset-");
    const app = Fastify();
    await app.register(settingsRoutes, {
      settingsDir,
      manager: new ProviderManager(settingsDir),
    });

    try {
      // Defaults
      const getBrainstormDefault = await app.inject({
        method: "GET",
        url: "/api/settings/brainstorm",
      });
      expect(getBrainstormDefault.statusCode).toBe(200);
      expect(getBrainstormDefault.json()).toEqual({
        includeOriginalCard: false,
        textProviderId: null,
        allowNewSections: true,
        confirmReset: true,
      });

      // PUT confirmReset: false without clobbering sibling brainstorm flags
      const putDisable = await app.inject({
        method: "PUT",
        url: "/api/settings/brainstorm",
        payload: {
          includeOriginalCard: true,
          confirmReset: false,
        },
      });
      expect(putDisable.statusCode).toBe(200);
      expect(putDisable.json()).toMatchObject({
        includeOriginalCard: true,
        allowNewSections: true,
        confirmReset: false,
      });

      // Reflected in GET /api/settings/brainstorm and unified GET /api/settings
      const getAfterDisable = await app.inject({
        method: "GET",
        url: "/api/settings/brainstorm",
      });
      expect(getAfterDisable.json()).toMatchObject({
        includeOriginalCard: true,
        allowNewSections: true,
        confirmReset: false,
      });

      const getUnified = await app.inject({
        method: "GET",
        url: "/api/settings",
      });
      expect(getUnified.statusCode).toBe(200);
      expect(getUnified.json().brainstormConfirmReset).toBe(false);

      // Re-enable via PATCH /api/settings
      const patchReenable = await app.inject({
        method: "PATCH",
        url: "/api/settings",
        payload: { brainstormConfirmReset: true },
      });
      expect(patchReenable.statusCode).toBe(200);
      expect(patchReenable.json().brainstormConfirmReset).toBe(true);

      const getAfterReenable = await app.inject({
        method: "GET",
        url: "/api/settings/brainstorm",
      });
      expect(getAfterReenable.json().confirmReset).toBe(true);
    } finally {
      await app.close();
    }
  });
});
