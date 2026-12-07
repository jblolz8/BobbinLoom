import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findMatchingTagIndex,
  normalizeTag,
} from "../src/engine/stateMutations";
import { LorebookFileSchema } from "../src/schemas";
import { characterRoutes } from "../src/server/routes/characters";
import { lorebookRoutes } from "../src/server/routes/lorebooks";
import {
  createCharacterTemplateRecord,
  saveLorebook,
} from "../src/server/store";
import type { ProviderManager } from "../src/server/providerManager";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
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

describe("Phase 6A — normalizeTag & findMatchingTagIndex digit preservation", () => {
  it("strips pictographs, variation selectors, ZWJ, and keycap emojis while preserving ASCII digits", () => {
    expect(normalizeTag("🔥 Stage 2")).toBe("stage 2");
    expect(normalizeTag("❤️‍🩹 Tier 1")).toBe("tier 1");
    expect(normalizeTag("🗡️ Iron_Sword!")).toBe("iron sword");
    expect(normalizeTag("2024")).toBe("2024");
    expect(normalizeTag("1️⃣ Chapter 3")).toBe("chapter 3");
    expect(normalizeTag("Stage 1")).not.toBe(normalizeTag("Stage 2"));
  });

  it("does not falsely collide numbered stages in findMatchingTagIndex", () => {
    expect(findMatchingTagIndex(["Stage 1"], "Stage 2")).toBe(-1);
    expect(findMatchingTagIndex(["🔥 Stage 2"], "Stage 2")).toBe(0);
    expect(findMatchingTagIndex(["abx"], "ab")).toBe(-1);
  });
});

describe("Phase 6A — Character AI routes CharacterFormatSchema validation", () => {
  it("rejects malformed format payloads with HTTP 400 on convert, reformat, and brainstorm without invoking provider", async () => {
    const charactersDir = makeTempDir("bl-chars-6a-");
    const settingsDir = makeTempDir("bl-settings-6a-");
    const dataDir = makeTempDir("bl-data-6a-");

    const created = createCharacterTemplateRecord("Aria", charactersDir, {
      content: "## Identity\nA brave scout.",
    });

    const getProvider = vi.fn(() => {
      throw new Error("provider should not be called on malformed format");
    });
    const fakeManager = {
      getProvider,
    } as unknown as ProviderManager;

    const app = Fastify({ logger: false });
    await app.register(characterRoutes, {
      charactersDir,
      settingsDir,
      dataDir,
      providerManager: fakeManager,
    });

    const malformedFormat = { sections: "not-an-array" };

    const convertRes = await app.inject({
      method: "POST",
      url: `/api/characters/${created.id}/convert`,
      payload: { action: "generate", format: malformedFormat },
    });
    expect(convertRes.statusCode).toBe(400);

    const reformatRes = await app.inject({
      method: "POST",
      url: `/api/characters/${created.id}/reformat`,
      payload: { action: "generate", format: malformedFormat },
    });
    expect(reformatRes.statusCode).toBe(400);

    const brainstormRes = await app.inject({
      method: "POST",
      url: "/api/characters/brainstorm",
      payload: {
        character: { name: "Aria", content: "## Identity\nScout." },
        userMessage: "Add a flaw",
        format: { sections: [{ name: 123 }] },
      },
    });
    expect(brainstormRes.statusCode).toBe(400);
    expect(getProvider).not.toHaveBeenCalled();

    await app.close();
  });
});

describe("Phase 6A — LorebookFileSchema top-level ST metadata passthrough", () => {
  it("preserves unknown top-level ST metadata across schema parsing and PUT /api/lorebooks/:id", async () => {
    const lorebooksDir = makeTempDir("bl-lore-6a-");
    const initial = {
      name: "Realm Lore",
      scanDepth: 3,
      caseSensitive: false,
      matchWholeWords: false,
      entries: {},
      description: "Top-level ST metadata",
      recursiveScanning: true,
      extensions: { stVersion: 2 },
    };

    const parsed = LorebookFileSchema.safeParse(initial);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect((parsed.data as Record<string, unknown>).description).toBe(
        "Top-level ST metadata",
      );
      expect((parsed.data as Record<string, unknown>).recursiveScanning).toBe(
        true,
      );
    }

    saveLorebook("realm-lore", initial, lorebooksDir);

    const app = Fastify({ logger: false });
    await app.register(lorebookRoutes, { lorebooksDir });

    const res = await app.inject({
      method: "PUT",
      url: "/api/lorebooks/realm-lore",
      payload: { name: "Realm Lore Updated" },
    });
    expect(res.statusCode).toBe(200);
    const updated = res.json() as Record<string, unknown>;
    expect(updated.name).toBe("Realm Lore Updated");
    expect(updated.description).toBe("Top-level ST metadata");
    expect(updated.recursiveScanning).toBe(true);
    expect(updated.extensions).toEqual({ stVersion: 2 });

    await app.close();
  });
});
