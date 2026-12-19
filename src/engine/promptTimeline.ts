/**
 * Pure SillyTavern-compatible unified prompt timeline, Engine Marker normalization,
 * depth-interleaving injector, system-message squashing, and budget assembly.
 */
import type {
  PromptEntryRole,
  PromptPresetModule,
  TextJsonMode,
} from "../schemas";

export type PromptTimelineMessage = {
  role: PromptEntryRole;
  content: string;
};

/** Reserved buffer for chat-template framing, role markers, and estimator drift. */
export const CONTEXT_SAFETY_RESERVE = 512;
/** Per-message chat-template role/separator overhead tokens. */
export const PROMPT_MESSAGE_OVERHEAD_TOKENS = 4;

export const ENGINE_MARKER_IDS = {
  WORLD_INFO_BEFORE: "worldInfoBefore",
  PERSONA_DESCRIPTION: "personaDescription",
  CHAR_DESCRIPTION: "charDescription",
  CHAR_PERSONALITY: "charPersonality",
  SCENARIO: "scenario",
  WORLD_INFO_AFTER: "worldInfoAfter",
  DIALOGUE_EXAMPLES: "dialogueExamples",
  CHAT_HISTORY: "chatHistory",
  WORLD_RUNTIME_STATE: "worldRuntimeState",
  OUTPUT_FORMAT: "outputFormat",
} as const;

export type EngineMarkerId =
  (typeof ENGINE_MARKER_IDS)[keyof typeof ENGINE_MARKER_IDS];

export const ENGINE_MARKER_ID_SET = new Set<string>(
  Object.values(ENGINE_MARKER_IDS),
);

/** Non-deletable core Engine Markers required for BobbinLoom's turn loop. */
export const NON_DELETABLE_MARKER_IDS = new Set<string>([
  ENGINE_MARKER_IDS.CHAT_HISTORY,
  ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE,
  ENGINE_MARKER_IDS.OUTPUT_FORMAT,
]);

export const ENGINE_MARKER_DEFAULTS: Record<
  EngineMarkerId,
  { name: string; description: string }
> = {
  worldInfoBefore: {
    name: "Lorebook (Before)",
    description:
      "Activated lorebook entries configured for the leading (before-history) position.",
  },
  personaDescription: {
    name: "Persona Description",
    description: "The player character's static profile (description, body, appearance).",
  },
  charDescription: {
    name: "Character Description",
    description:
      "Compiled sheets of all active (in-scene) characters in group-chat APPEND order.",
  },
  charPersonality: {
    name: "Character Personality",
    description:
      "Compiled personality summaries of active (in-scene) characters in group-chat APPEND order.",
  },
  scenario: {
    name: "Scenario",
    description: "The playthrough's scenario premise and setting context.",
  },
  worldInfoAfter: {
    name: "Lorebook (After)",
    description:
      "Activated lorebook entries configured for the trailing (after-history) position.",
  },
  dialogueExamples: {
    name: "Chat Examples",
    description:
      "Compiled dialogue examples (mes_example) of active (in-scene) characters in group-chat APPEND order.",
  },
  chatHistory: {
    name: "Chat History",
    description:
      "Token-budgeted visible transcript of the current chapter, ending with the player's current turn.",
  },
  worldRuntimeState: {
    name: "World & Runtime State",
    description:
      "Relevant memories, Story So Far, live character runtime state, world state, inventory, allowed IDs, and parsed input.",
  },
  outputFormat: {
    name: "Output Format (JSON & State Patch)",
    description:
      "BobbinLoom's dynamic JSON output & statePatch contract (automatically synced with Character Sheet sections and Choices).",
  },
};

export function isEngineMarker(
  entry: Pick<PromptPresetModule, "id" | "marker">,
): boolean {
  return Boolean(entry.marker) || ENGINE_MARKER_ID_SET.has(entry.id);
}

export function isNonDeletableMarker(id: string): boolean {
  return NON_DELETABLE_MARKER_IDS.has(id);
}

function makeMarker(id: EngineMarkerId, order: number, enabled = true): PromptPresetModule {
  const meta = ENGINE_MARKER_DEFAULTS[id];
  return {
    id,
    name: meta.name,
    description: meta.description,
    content: "",
    order,
    enabled,
    role: "system",
    marker: true,
    injectionPosition: 0,
  };
}

/**
 * Normalize a preset's flat `modules.turn` array into a complete ordered timeline.
 *
 * - Legacy presets (zero marker entries, including `CFG = { modules: { turn: [] } }`)
 *   get the canonical BobbinLoom Engine Markers materialized in default order:
 *   `[user entries...] -> worldInfoBefore -> chatHistory -> worldRuntimeState -> worldInfoAfter -> outputFormat`.
 * - Presets that already include markers keep their exact marker positions while
 *   guaranteeing `chatHistory`, `worldRuntimeState`, and `outputFormat` are present.
 */
export function normalizeTimelineModules(
  modules: readonly PromptPresetModule[] | undefined,
): PromptPresetModule[] {
  const sorted = [...(modules ?? [])]
    .map((m) => ({ ...m }))
    .sort((a, b) => a.order - b.order);

  const hasAnyMarker = sorted.some((m) => isEngineMarker(m));

  if (!hasAnyMarker) {
    let nextOrder = sorted.length > 0 ? sorted[sorted.length - 1].order + 1 : 1;
    return [
      ...sorted,
      makeMarker(ENGINE_MARKER_IDS.WORLD_INFO_BEFORE, nextOrder++, true),
      makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, nextOrder++, true),
      makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, nextOrder++, true),
      makeMarker(ENGINE_MARKER_IDS.WORLD_INFO_AFTER, nextOrder++, true),
      makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, nextOrder++, true),
    ];
  }

  const ids = new Set(sorted.map((m) => m.id));
  let nextOrder = sorted.length > 0 ? sorted[sorted.length - 1].order + 1 : 1;

  if (!ids.has(ENGINE_MARKER_IDS.CHAT_HISTORY)) {
    sorted.push(makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, nextOrder++, true));
  }
  if (!ids.has(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE)) {
    sorted.push(
      makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, nextOrder++, true),
    );
  }
  if (!ids.has(ENGINE_MARKER_IDS.OUTPUT_FORMAT)) {
    sorted.push(makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, nextOrder++, true));
  }

  return sorted.map((m) =>
    ENGINE_MARKER_ID_SET.has(m.id) ? { ...m, marker: true } : m,
  );
}

export type DepthInjection = {
  role: PromptEntryRole;
  content: string;
  depth: number;
  order: number;
};

/**
 * Splice in-chat depth injections into a chronological message list (`messages` oldest-first,
 * with the player's current turn `input.raw` as the newest/last message).
 *
 * Matches SillyTavern's `populationInjectionPrompts` (`openai.js:L801-L866`):
 * - `depth: 0` lands AFTER the newest message (`input.raw`).
 * - `depth: 1` lands immediately BEFORE the newest message.
 * - `depth > messages.length` clamps cleanly to index `0` (before the oldest kept message).
 * - At the same depth, higher `order` lands closer to generation (later chronologically).
 * - At the same `(depth, order)`, role ordering puts `assistant` before `user` before `system`
 *   (matching ST's reverse pass), merging same `(depth, order, role)` contents with `\n`.
 */
export function spliceDepthInjections(
  messages: readonly PromptTimelineMessage[],
  injections: readonly DepthInjection[],
): PromptTimelineMessage[] {
  const nonEmpty = injections.filter((inj) => inj.content.trim().length > 0);
  if (nonEmpty.length === 0) return [...messages];

  // Bucket injections directly by chronological insertion slot in O(K log K + N)
  // without iterating `0..maxDepth` (ST presets commonly use depth 999/9999+).
  const bySlot = new Map<number, DepthInjection[]>();
  for (const inj of nonEmpty) {
    const depth = Math.max(0, Math.floor(inj.depth));
    const slot = Math.max(0, messages.length - depth);
    const list = bySlot.get(slot);
    if (list) list.push({ ...inj, depth });
    else bySlot.set(slot, [{ ...inj, depth }]);
  }

  const slotMessages = new Map<number, PromptTimelineMessage[]>();
  for (const [slot, items] of bySlot) {
    // Larger depth sits earlier chronologically; at equal depth, lower `order`
    // comes earlier so higher `order` sits closer to generation.
    items.sort((a, b) => b.depth - a.depth || a.order - b.order);

    const emitted: PromptTimelineMessage[] = [];
    let i = 0;
    while (i < items.length) {
      const curDepth = items[i].depth;
      const curOrder = items[i].order;
      let j = i + 1;
      while (
        j < items.length &&
        items[j].depth === curDepth &&
        items[j].order === curOrder
      ) {
        j += 1;
      }
      const group = items.slice(i, j);
      // Chronological role tie-break matching ST: assistant -> user -> system,
      // merging same (depth, order, role) contents with "\n".
      for (const role of ["assistant", "user", "system"] as const) {
        const joined = group
          .filter((g) => g.role === role)
          .map((g) => g.content.trim())
          .filter(Boolean)
          .join("\n");
        if (joined) {
          emitted.push({ role, content: joined });
        }
      }
      i = j;
    }

    if (emitted.length > 0) {
      slotMessages.set(slot, emitted);
    }
  }

  const out: PromptTimelineMessage[] = [];
  for (let slot = 0; slot <= messages.length; slot += 1) {
    const injected = slotMessages.get(slot);
    if (injected) out.push(...injected);
    if (slot < messages.length) out.push(messages[slot]);
  }
  return out;
}

/**
 * Merge consecutive `role: "system"` messages into one (joined by `\n\n`),
 * matching SillyTavern's `squashSystemMessages` while preserving non-system roles.
 */
export function squashConsecutiveSystemMessages(
  messages: readonly PromptTimelineMessage[],
): PromptTimelineMessage[] {
  const out: PromptTimelineMessage[] = [];
  for (const msg of messages) {
    if (!msg.content.trim()) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === "system" && msg.role === "system") {
      prev.content = `${prev.content}\n\n${msg.content}`;
    } else {
      out.push({ role: msg.role, content: msg.content });
    }
  }
  return out;
}

/**
 * Determine whether `assistantPrefill` should be emitted or skipped with a warning
 * based on the active Text Provider connection's `jsonMode`.
 */
export function resolveAssistantPrefill(
  assistantPrefill: string | undefined,
  jsonMode: TextJsonMode | undefined,
): { prefill: string; warning?: string } {
  const trimmed = assistantPrefill?.trim() ?? "";
  if (!trimmed) return { prefill: "" };
  if (jsonMode !== "off") {
    return {
      prefill: "",
      warning:
        'Skipped preset assistant_prefill because the active Text Provider uses JSON Mode (set JSON Mode to "off" on the connection to send assistant prefill).',
    };
  }
  return { prefill: trimmed };
}
