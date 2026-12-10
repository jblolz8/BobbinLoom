import { describe, expect, it } from "vitest";
import {
  CHAT_PREFERENCE_DEFAULTS,
  resolveChatPreferences,
} from "../src/client/api/settings";

describe("the chat toggles, resolved", () => {
  it("gives every leaf its default when nothing was ever chosen", () => {
    expect(resolveChatPreferences(undefined)).toEqual(CHAT_PREFERENCE_DEFAULTS);
    expect(resolveChatPreferences({})).toEqual(CHAT_PREFERENCE_DEFAULTS);
  });

  it("lets a stored false beat a default true", () => {
    const resolved = resolveChatPreferences({ chat: { showDebug: false } });
    expect(resolved.showDebug).toBe(false);
    expect(resolved.choicesEnabled).toBe(true);
  });

  it("lets a stored true beat a default false", () => {
    const resolved = resolveChatPreferences({
      chat: { autoImageAfterTurn: true },
    });
    expect(resolved.autoImageAfterTurn).toBe(true);
    expect(resolved.alwaysDiscardOldImage).toBe(false);
  });

  it("ignores other groups while resolving the chat one", () => {
    const resolved = resolveChatPreferences({ library: { viewMode: "grid" } });
    expect(resolved).toEqual(CHAT_PREFERENCE_DEFAULTS);
  });

  it("resolves autoScrollBehavior with default 'start' and honors stored values", () => {
    expect(resolveChatPreferences(undefined).autoScrollBehavior).toBe("start");
    expect(
      resolveChatPreferences({ chat: { autoScrollBehavior: "bottom" } })
        .autoScrollBehavior,
    ).toBe("bottom");
    expect(
      resolveChatPreferences({ chat: { autoScrollBehavior: "none" } })
        .autoScrollBehavior,
    ).toBe("none");
  });

  it("resolves showMessageNumbers with default true and honors stored false", () => {
    expect(resolveChatPreferences(undefined).showMessageNumbers).toBe(true);
    expect(
      resolveChatPreferences({ chat: { showMessageNumbers: false } })
        .showMessageNumbers,
    ).toBe(false);
  });

  it("covers every leaf the chat preferences carry", () => {
    // 12 leaves: 10 toggles + autoScrollBehavior + messageFontSize
    expect(Object.keys(CHAT_PREFERENCE_DEFAULTS)).toHaveLength(12);
  });
});
