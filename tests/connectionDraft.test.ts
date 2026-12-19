import { describe, it, expect } from "vitest";
import {
  apiKeyPayloadFromIntent,
  isApiKeyIntentDirty,
  isConnectionDirty,
  isConnectionDraftDirty,
  type ApiKeyIntent,
} from "../src/client/utils/connectionDraft";
import type { ProviderConnectionPayload } from "../src/client/api";

/** The shape the predicate actually sees: one flat payload, image-only fields
 *  simply absent on a text row. */
function textForm(
  overrides: Partial<ProviderConnectionPayload> = {},
): ProviderConnectionPayload {
  return {
    kind: "text",
    label: "Local LM Studio",
    baseUrl: "http://localhost:1234/v1",
    model: "llama-3",
    apiKey: "",
    temperature: 0.8,
    maxTokens: 1200,
    contextWindow: 32768,
    ...overrides,
  };
}

describe("isConnectionDirty", () => {
  it("is false for an untouched form", () => {
    expect(isConnectionDirty(textForm(), textForm())).toBe(false);
  });

  it("is true when a single field changes", () => {
    expect(isConnectionDirty(textForm({ model: "llama-4" }), textForm())).toBe(
      true,
    );
  });

  it('treats undefined, null and "" as the same absence', () => {
    const baseline = textForm({ apiKey: null });
    expect(isConnectionDirty(textForm({ apiKey: "" }), baseline)).toBe(false);
    expect(isConnectionDirty(textForm({ apiKey: undefined }), baseline)).toBe(
      false,
    );
  });

  it("does NOT collapse a real 0 into absence", () => {
    expect(isConnectionDirty(textForm({ maxTokens: 0 }), textForm())).toBe(
      true,
    );
  });

  it("compares image-only fields", () => {
    const base = textForm({
      kind: "image",
      aspectRatio: "3:2",
      stylePreset: "Anime",
    });
    const same = textForm({
      kind: "image",
      aspectRatio: "3:2",
      stylePreset: "Anime",
    });
    const changed = textForm({
      kind: "image",
      aspectRatio: "3:2",
      stylePreset: "Cinematic",
    });
    expect(isConnectionDirty(same, base)).toBe(false);
    expect(isConnectionDirty(changed, base)).toBe(true);
  });

  it("is dirty when a key exists on only one side", () => {
    const base = textForm({ seed: undefined });
    expect(isConnectionDirty(textForm({ seed: 42 }), base)).toBe(true);
    expect(isConnectionDirty(textForm({ seed: null }), base)).toBe(false);
  });
});

describe("API key-intent sentinels", () => {
  it("evaluates isApiKeyIntentDirty across unchanged, clear, and replace states", () => {
    expect(isApiKeyIntentDirty("unchanged", true)).toBe(false);
    expect(isApiKeyIntentDirty("unchanged", false)).toBe(false);

    expect(isApiKeyIntentDirty("clear", true)).toBe(true);
    expect(isApiKeyIntentDirty("clear", false)).toBe(false);

    expect(isApiKeyIntentDirty({ replace: "sk-new-key" }, true)).toBe(true);
    expect(isApiKeyIntentDirty({ replace: "sk-new-key" }, false)).toBe(true);
    expect(isApiKeyIntentDirty({ replace: "   " }, true)).toBe(false);
    expect(isApiKeyIntentDirty({ replace: "" }, false)).toBe(false);
  });

  it("maps key intents to wire apiKey payloads accurately", () => {
    expect(apiKeyPayloadFromIntent("unchanged")).toBeUndefined();
    expect(apiKeyPayloadFromIntent("clear")).toBeNull();
    expect(apiKeyPayloadFromIntent({ replace: "  sk-live-123  " })).toBe(
      "sk-live-123",
    );
    expect(apiKeyPayloadFromIntent({ replace: "   " })).toBeUndefined();
  });

  it("combines form fields and key-intent sentinels in isConnectionDraftDirty without eager key hydration", () => {
    const base = textForm({ apiKey: "" });
    const same = textForm({ apiKey: "" });

    expect(isConnectionDraftDirty(same, base, "unchanged", true)).toBe(false);
    expect(isConnectionDraftDirty(same, base, "clear", true)).toBe(true);
    expect(isConnectionDraftDirty(same, base, "clear", false)).toBe(false);
    expect(
      isConnectionDraftDirty(same, base, { replace: "sk-rotated" }, true),
    ).toBe(true);

    // Non-key field change marks draft dirty even when keyIntent is unchanged
    const editedModel = textForm({ model: "llama-4" });
    expect(isConnectionDraftDirty(editedModel, base, "unchanged", true)).toBe(
      true,
    );

    // Resetting form + baseline to saved row with keyIntent="unchanged" is immediately clean
    const intentAfterSave: ApiKeyIntent = "unchanged";
    expect(
      isConnectionDraftDirty(editedModel, editedModel, intentAfterSave, true),
    ).toBe(false);
  });
});
