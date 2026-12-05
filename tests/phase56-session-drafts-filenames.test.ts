import { describe, expect, it } from "vitest";
import {
  advancePlaythroughSession,
  beginPlaythroughLoad,
  beginSlotRequest,
  createPlaythroughSession,
  isImageActionBusy,
  isLoadCurrent,
  isRequestCurrent,
  isSessionCurrent,
  resolveContinueTurn,
  resolveDraftToFlushOnSwitch,
  type ImageActionBusyFlags,
  type PlaythroughRequestSlot,
  type PlaythroughRequestTicket,
} from "../src/client/engine/playthroughSession";
import {
  isPersonaFormDirty,
  parseOptionalSeed,
  type PersonaDirtyFields,
} from "../src/client/engine/editorDrafts";
import {
  parseContentDispositionFilename,
  sanitizeFilenameSlug,
} from "../src/client/utils/download";

const IDLE_IMAGE_FLAGS: ImageActionBusyFlags = {
  imageGeneratingId: null,
  imagePreviewMessageId: null,
  imageDeletingId: null,
  imageSaving: false,
  hasImageAbort: false,
};

function makePersonaFields(
  overrides: Partial<PersonaDirtyFields> = {},
): PersonaDirtyFields {
  return {
    name: "",
    description: "",
    bodyType: "",
    appearance: "",
    isDefault: false,
    ...overrides,
  };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mixFnv1a(hash: number, text: string): number {
  let h = hash >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

describe("Phase 5.6 — playthroughSession, editorDrafts, and filename helpers", () => {
  it("resolveDraftToFlushOnSwitch handles skipDraftFlush, continue turns, in-flight sends, and idle drafts", () => {
    expect(
      resolveDraftToFlushOnSwitch({
        input: "unsaved draft",
        sendingMessage: null,
        loading: false,
        skipDraftFlush: true,
      }),
    ).toBeNull();

    expect(
      resolveDraftToFlushOnSwitch({
        input: "keep",
        sendingMessage: "in-flight",
        loading: true,
        skipDraftFlush: true,
      }),
    ).toBeNull();

    // Continue turn: loading is true while sendingMessage is null
    expect(
      resolveDraftToFlushOnSwitch({
        input: "keep",
        sendingMessage: null,
        loading: true,
      }),
    ).toBeNull();

    // Normal in-flight user send: input was cleared, sendingMessage preserves sent text
    expect(
      resolveDraftToFlushOnSwitch({
        input: "",
        sendingMessage: "sent text",
        loading: true,
      }),
    ).toBe("sent text");

    // Idle drafts
    expect(
      resolveDraftToFlushOnSwitch({
        input: "draft",
        sendingMessage: null,
        loading: false,
      }),
    ).toBe("draft");

    expect(
      resolveDraftToFlushOnSwitch({
        input: "",
        sendingMessage: null,
        loading: false,
      }),
    ).toBe("");

    // Empty-string sendingMessage takes nullish precedence over input
    expect(
      resolveDraftToFlushOnSwitch({
        input: "ignored",
        sendingMessage: "",
        loading: true,
      }),
    ).toBe("");

    expect(
      resolveDraftToFlushOnSwitch({
        input: "ignored",
        sendingMessage: "",
        loading: false,
        skipDraftFlush: false,
      }),
    ).toBe("");
  });

  it("isImageActionBusy reports false when idle or empty-string IDs and true for any active flag", () => {
    expect(isImageActionBusy(IDLE_IMAGE_FLAGS)).toBe(false);

    expect(
      isImageActionBusy({
        imageGeneratingId: "",
        imagePreviewMessageId: "",
        imageDeletingId: "",
        imageSaving: false,
        hasImageAbort: false,
      }),
    ).toBe(false);

    const singleFlagCases: Array<Partial<ImageActionBusyFlags>> = [
      { imageGeneratingId: "msg_gen" },
      { imagePreviewMessageId: "msg_prev" },
      { imageDeletingId: "msg_del" },
      { imageSaving: true },
      { hasImageAbort: true },
    ];
    for (const override of singleFlagCases) {
      expect(isImageActionBusy({ ...IDLE_IMAGE_FLAGS, ...override })).toBe(true);
    }

    expect(
      isImageActionBusy({
        ...IDLE_IMAGE_FLAGS,
        imageGeneratingId: "msg_1",
        imageSaving: true,
      }),
    ).toBe(true);

    expect(
      isImageActionBusy({
        imageGeneratingId: "msg_1",
        imagePreviewMessageId: "msg_2",
        imageDeletingId: "msg_3",
        imageSaving: true,
        hasImageAbort: true,
      }),
    ).toBe(true);
  });

  it("playthroughSession fences null-epoch & A -> null -> A re-entry and resolveContinueTurn skips hidden user messages", () => {
    const session = createPlaythroughSession();
    expect(session).toEqual({
      activePlaythroughId: null,
      sessionEpoch: 0,
      loadSeq: 0,
      slots: { turn: 0, image: 0, action: 0 },
    });

    const nullTicket0 = beginSlotRequest(session, "turn");
    expect(nullTicket0).toEqual({
      playthroughId: null,
      sessionEpoch: 0,
      slot: "turn",
      token: 1,
    });
    expect(isRequestCurrent(session, nullTicket0)).toBe(true);
    expect(isSessionCurrent(session, null, 0)).toBe(true);
    expect(isSessionCurrent(session, "play_a", 0)).toBe(false);

    // null -> A
    const epochA1 = advancePlaythroughSession(session, "play_a");
    expect(epochA1).toBe(1);
    expect(isRequestCurrent(session, nullTicket0)).toBe(false);
    expect(isSessionCurrent(session, null, 0)).toBe(false);
    expect(isSessionCurrent(session, "play_a", epochA1)).toBe(true);

    const ticketA1TurnOld = beginSlotRequest(session, "turn");
    const ticketA1TurnNew = beginSlotRequest(session, "turn");
    const ticketA1Image = beginSlotRequest(session, "image");
    const ticketA1Action = beginSlotRequest(session, "action");
    expect(isRequestCurrent(session, ticketA1TurnOld)).toBe(false);
    expect(isRequestCurrent(session, ticketA1TurnNew)).toBe(true);
    expect(isRequestCurrent(session, ticketA1Image)).toBe(true);
    expect(isRequestCurrent(session, ticketA1Action)).toBe(true);

    // A -> null
    const epochNull2 = advancePlaythroughSession(session, null);
    expect(epochNull2).toBe(2);
    expect(isRequestCurrent(session, nullTicket0)).toBe(false);
    expect(isSessionCurrent(session, null, 0)).toBe(false);
    expect(isRequestCurrent(session, ticketA1TurnNew)).toBe(false);
    expect(isRequestCurrent(session, ticketA1Image)).toBe(false);
    expect(isRequestCurrent(session, ticketA1Action)).toBe(false);
    expect(isSessionCurrent(session, "play_a", epochA1)).toBe(false);
    expect(isSessionCurrent(session, null, epochNull2)).toBe(true);

    const nullTicket2 = beginSlotRequest(session, "action");
    expect(isRequestCurrent(session, nullTicket2)).toBe(true);

    // null -> A re-entry: stale A tickets and stale null tickets must remain invalid
    const epochA2 = advancePlaythroughSession(session, "play_a");
    expect(epochA2).toBe(3);
    expect(isRequestCurrent(session, ticketA1TurnNew)).toBe(false);
    expect(isRequestCurrent(session, ticketA1Image)).toBe(false);
    expect(isRequestCurrent(session, ticketA1Action)).toBe(false);
    expect(isRequestCurrent(session, nullTicket2)).toBe(false);
    expect(isSessionCurrent(session, "play_a", epochA1)).toBe(false);
    expect(isSessionCurrent(session, null, epochNull2)).toBe(false);
    expect(isSessionCurrent(session, "play_a", epochA2)).toBe(true);

    // Non-null initial ID check
    const seededSession = createPlaythroughSession("play_a");
    expect(seededSession.activePlaythroughId).toBe("play_a");
    expect(seededSession.sessionEpoch).toBe(0);

    // resolveContinueTurn progressive scan past trailing hidden user messages
    expect(resolveContinueTurn([])).toBeNull();
    expect(
      resolveContinueTurn([
        { role: "assistant", hidden: true, finishReason: "stop" },
        { role: "user", hidden: true },
      ]),
    ).toBeNull();

    const continueScene = resolveContinueTurn([
      { role: "assistant", finishReason: "stop" },
      { role: "user", hidden: true },
      { role: "user", hidden: true },
    ]);
    expect(continueScene?.mode).toBe("continue_scene");
    expect(continueScene?.instruction.length).toBeGreaterThan(0);
    expect(continueScene?.tooltip.length).toBeGreaterThan(0);

    const resumeTruncated = resolveContinueTurn([
      { role: "assistant", finishReason: "length" },
      { role: "user", hidden: true },
    ]);
    expect(resumeTruncated?.mode).toBe("resume_truncated");
    expect(resumeTruncated?.instruction.length).toBeGreaterThan(0);
    expect(resumeTruncated?.tooltip.length).toBeGreaterThan(0);

    const replyMode = resolveContinueTurn([
      { role: "user" },
      { role: "user", hidden: true },
    ]);
    expect(replyMode?.mode).toBe("reply");
    expect(replyMode?.instruction.length).toBeGreaterThan(0);
    expect(replyMode?.tooltip.length).toBeGreaterThan(0);

    expect(
      resolveContinueTurn([
        { role: "system" },
        { role: "user", hidden: true },
      ]),
    ).toBeNull();
  });

  it("playthroughSession deterministic 600-step Mulberry32 soak preserves monotonic fences and twin-run parity", () => {
    const PLAYTHROUGH_IDS: readonly (string | null)[] = [
      "play_a",
      "play_b",
      "play_c",
      null,
    ];
    const SLOTS: readonly PlaythroughRequestSlot[] = ["turn", "image", "action"];

    const runSoak = (seed: number) => {
      const rng = mulberry32(seed);
      const session = createPlaythroughSession(null);

      let shadowId: string | null = null;
      let shadowEpoch = 0;
      let shadowLoadSeq = 0;
      const shadowSlots: Record<PlaythroughRequestSlot, number> = {
        turn: 0,
        image: 0,
        action: 0,
      };
      const tickets: PlaythroughRequestTicket[] = [];
      const loadSeqs: number[] = [];
      const epochRecords: Array<{ playthroughId: string | null; epoch: number }> =
        [{ playthroughId: null, epoch: 0 }];
      let digest = 0x811c9dc5;

      for (let step = 0; step < 600; step += 1) {
        const op = Math.floor(rng() * 3);
        if (op === 0) {
          const nextId =
            PLAYTHROUGH_IDS[Math.floor(rng() * PLAYTHROUGH_IDS.length)] ?? null;
          const prevEpoch = session.sessionEpoch;
          const prevSlots = { ...session.slots };

          const nextEpoch = advancePlaythroughSession(session, nextId);
          shadowId = nextId;
          shadowEpoch += 1;
          shadowSlots.turn += 1;
          shadowSlots.image += 1;
          shadowSlots.action += 1;

          expect(nextEpoch).toBe(shadowEpoch);
          expect(nextEpoch).toBeGreaterThan(prevEpoch);
          expect(session.activePlaythroughId).toBe(shadowId);
          expect(session.sessionEpoch).toBe(shadowEpoch);
          for (const s of SLOTS) {
            expect(session.slots[s]).toBe(shadowSlots[s]);
            expect(session.slots[s]).toBeGreaterThan(prevSlots[s]);
          }
          epochRecords.push({ playthroughId: shadowId, epoch: shadowEpoch });
        } else if (op === 1) {
          const slot = SLOTS[Math.floor(rng() * SLOTS.length)] ?? "turn";
          const prevToken = session.slots[slot];

          const ticket = beginSlotRequest(session, slot);
          shadowSlots[slot] += 1;

          expect(ticket).toEqual({
            playthroughId: shadowId,
            sessionEpoch: shadowEpoch,
            slot,
            token: shadowSlots[slot],
          });
          expect(ticket.token).toBeGreaterThan(prevToken);
          expect(session.slots[slot]).toBe(shadowSlots[slot]);
          tickets.push(ticket);
        } else {
          const prevLoad = session.loadSeq;
          const seq = beginPlaythroughLoad(session);
          shadowLoadSeq += 1;

          expect(seq).toBe(shadowLoadSeq);
          expect(seq).toBeGreaterThan(prevLoad);
          expect(session.loadSeq).toBe(shadowLoadSeq);
          loadSeqs.push(seq);
        }

        const activeCountBySlot: Record<PlaythroughRequestSlot, number> = {
          turn: 0,
          image: 0,
          action: 0,
        };
        const activeTokenBySlot: Record<PlaythroughRequestSlot, number> = {
          turn: -1,
          image: -1,
          action: -1,
        };

        for (const t of tickets) {
          const expectedCurrent =
            t.sessionEpoch === shadowEpoch &&
            t.playthroughId === shadowId &&
            t.token === shadowSlots[t.slot];
          const actualCurrent = isRequestCurrent(session, t);
          if (actualCurrent !== expectedCurrent) {
            expect(actualCurrent).toBe(expectedCurrent);
          }
          if (expectedCurrent) {
            activeCountBySlot[t.slot] += 1;
            activeTokenBySlot[t.slot] = t.token;
          }
        }
        for (const s of SLOTS) {
          if (activeCountBySlot[s] > 1) {
            expect(activeCountBySlot[s]).toBeLessThanOrEqual(1);
          }
        }

        let currentSessions = 0;
        for (const rec of epochRecords) {
          const expected =
            rec.epoch === shadowEpoch && rec.playthroughId === shadowId;
          const actual = isSessionCurrent(session, rec.playthroughId, rec.epoch);
          if (actual !== expected) {
            expect(actual).toBe(expected);
          }
          if (expected) currentSessions += 1;
        }
        if (currentSessions !== 1) {
          expect(currentSessions).toBe(1);
        }
        for (const candidateId of PLAYTHROUGH_IDS) {
          const expected = candidateId === shadowId;
          const actual = isSessionCurrent(session, candidateId, shadowEpoch);
          if (actual !== expected) {
            expect(actual).toBe(expected);
          }
        }

        let currentLoads = 0;
        for (const seq of loadSeqs) {
          const expected = seq === shadowLoadSeq;
          const actual = isLoadCurrent(session, seq);
          if (actual !== expected) {
            expect(actual).toBe(expected);
          }
          if (expected) currentLoads += 1;
        }
        const expectedLoadCount = shadowLoadSeq > 0 ? 1 : 0;
        if (currentLoads !== expectedLoadCount) {
          expect(currentLoads).toBe(expectedLoadCount);
        }

        digest = mixFnv1a(
          digest,
          `${step}:${shadowId ?? "null"}:${shadowEpoch}:${shadowLoadSeq}:${shadowSlots.turn},${shadowSlots.image},${shadowSlots.action}:${activeTokenBySlot.turn},${activeTokenBySlot.image},${activeTokenBySlot.action}`,
        );
      }

      expect(session.sessionEpoch).toBeGreaterThan(0);
      expect(session.loadSeq).toBeGreaterThan(0);
      expect(session.slots.turn).toBeGreaterThan(0);
      expect(session.slots.image).toBeGreaterThan(0);
      expect(session.slots.action).toBeGreaterThan(0);

      return { digest, finalState: session };
    };

    const runA = runSoak(0x5e5510);
    const runB = runSoak(0x5e5510);
    expect(runA.digest).toBe(runB.digest);
    expect(runA.finalState).toEqual(runB.finalState);
  });

  it("parseOptionalSeed validates optional integer boundaries and rejects malformed or unsafe integers", () => {
    expect(parseOptionalSeed("")).toEqual({ value: undefined, error: null });
    expect(parseOptionalSeed("   ")).toEqual({ value: undefined, error: null });
    expect(parseOptionalSeed("\t\n ")).toEqual({
      value: undefined,
      error: null,
    });

    const validCases: Array<[string, number]> = [
      ["0", 0],
      [" 0 ", 0],
      ["-1", -1],
      ["424242", 424242],
      [String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER],
      [String(Number.MIN_SAFE_INTEGER), Number.MIN_SAFE_INTEGER],
    ];
    for (const [raw, expected] of validCases) {
      expect(parseOptionalSeed(raw)).toEqual({ value: expected, error: null });
    }

    const invalidCases = [
      "9007199254740992",
      "-9007199254740992",
      "+42",
      "1e5",
      "0x10",
      "3.14",
      "abc",
    ];
    for (const raw of invalidCases) {
      const res = parseOptionalSeed(raw);
      expect(res).toEqual({
        value: undefined,
        error: expect.any(String),
      });
      expect(res.error!.length).toBeGreaterThan(0);
    }
  });

  it('parseOptionalSeed("-0") normalizes negative zero to 0 (BUG-069)', () => {
    const res = parseOptionalSeed("-0");
    expect(res.error).toBeNull();
    expect(Object.is(res.value, 0)).toBe(true);
  });

  it("isPersonaFormDirty enforces new-vs-edit whitespace rules and ignores isDefault during edit", () => {
    const blankInitial = makePersonaFields();

    // isNew: true -> whitespace-only strings remain clean (false)
    expect(
      isPersonaFormDirty(blankInitial, blankInitial, "", "", true),
    ).toBe(false);
    expect(
      isPersonaFormDirty(
        makePersonaFields({
          name: "   ",
          description: "\t\n",
          bodyType: "  ",
          appearance: " \n ",
          isDefault: false,
        }),
        blankInitial,
        "  \t ",
        "",
        true,
      ),
    ).toBe(false);

    // isNew: true -> any non-whitespace field or isDefault: true flips dirty to true
    const newFieldCases: Array<Partial<PersonaDirtyFields>> = [
      { name: "Aria" },
      { description: "A wanderer" },
      { bodyType: "Slender" },
      { appearance: "Silver hair" },
      { isDefault: true },
    ];
    for (const override of newFieldCases) {
      expect(
        isPersonaFormDirty(
          makePersonaFields(override),
          blankInitial,
          "",
          "",
          true,
        ),
      ).toBe(true);
    }
    expect(
      isPersonaFormDirty(blankInitial, blankInitial, "cloak", "", true),
    ).toBe(true);

    // isNew: false -> trims name & clothingText, requires exact equality on description/bodyType/appearance
    const savedInitial = makePersonaFields({
      name: "Rowan",
      description: "Scout from the north",
      bodyType: "Athletic",
      appearance: "Green eyes",
      isDefault: false,
    });

    expect(
      isPersonaFormDirty(
        makePersonaFields({
          ...savedInitial,
          name: "  Rowan \t",
        }),
        savedInitial,
        "  boots, cloak\n",
        "boots, cloak",
        false,
      ),
    ).toBe(false);

    // isDefault toggle is ignored in edit mode
    expect(
      isPersonaFormDirty(
        makePersonaFields({ ...savedInitial, isDefault: true }),
        savedInitial,
        "boots",
        "boots",
        false,
      ),
    ).toBe(false);
    expect(
      isPersonaFormDirty(
        makePersonaFields({ ...savedInitial, isDefault: false }),
        makePersonaFields({ ...savedInitial, isDefault: true }),
        "boots",
        "boots",
        false,
      ),
    ).toBe(false);

    // Trimmed name / clothingText changes flip dirty
    expect(
      isPersonaFormDirty(
        makePersonaFields({ ...savedInitial, name: "Rowan II" }),
        savedInitial,
        "boots",
        "boots",
        false,
      ),
    ).toBe(true);
    expect(
      isPersonaFormDirty(
        savedInitial,
        savedInitial,
        "boots, hat",
        "boots",
        false,
      ),
    ).toBe(true);

    // Exact equality (including trailing/leading whitespace) on description, bodyType, appearance
    expect(
      isPersonaFormDirty(
        makePersonaFields({
          ...savedInitial,
          description: `${savedInitial.description} `,
        }),
        savedInitial,
        "boots",
        "boots",
        false,
      ),
    ).toBe(true);
    expect(
      isPersonaFormDirty(
        makePersonaFields({
          ...savedInitial,
          bodyType: ` ${savedInitial.bodyType}`,
        }),
        savedInitial,
        "boots",
        "boots",
        false,
      ),
    ).toBe(true);
    expect(
      isPersonaFormDirty(
        makePersonaFields({
          ...savedInitial,
          appearance: `${savedInitial.appearance}\n`,
        }),
        savedInitial,
        "boots",
        "boots",
        false,
      ),
    ).toBe(true);
  });

  it("parseContentDispositionFilename and sanitizeFilenameSlug handle RFC 5987, fallthrough, traversal, CRLF/NUL, and prototype-key slugs", () => {
    // Missing / empty / filename-less headers -> fallback
    expect(parseContentDispositionFilename(null, "fallback.json")).toBe(
      "fallback.json",
    );
    expect(parseContentDispositionFilename(undefined, "fallback.json")).toBe(
      "fallback.json",
    );
    expect(parseContentDispositionFilename("", "fallback.json")).toBe(
      "fallback.json",
    );
    expect(parseContentDispositionFilename("attachment", "fallback.json")).toBe(
      "fallback.json",
    );

    // Valid RFC 5987 UTF-8 filename* takes precedence over quoted filename
    expect(
      parseContentDispositionFilename(
        'attachment; filename="legacy.json"; filename*=UTF-8\'\'My%20Story%20%231.json',
        "fallback.json",
      ),
    ).toBe("My Story #1.json");
    expect(
      parseContentDispositionFilename(
        "attachment; filename*=utf-8''%E6%97%A5%E6%9C%AC%E8%AA%9E.json",
        "fallback.json",
      ),
    ).toBe("日本語.json");

    // Malformed %ZZ and truncated %E0%A4 fall through to quoted filename="..."
    expect(
      parseContentDispositionFilename(
        'attachment; filename="safe-quoted.json"; filename*=UTF-8\'\'%ZZbad.json',
        "fallback.json",
      ),
    ).toBe("safe-quoted.json");
    expect(
      parseContentDispositionFilename(
        'attachment; filename="safe-truncated.json"; filename*=UTF-8\'\'%E0%A4',
        "fallback.json",
      ),
    ).toBe("safe-truncated.json");
    expect(
      parseContentDispositionFilename(
        "attachment; filename*=UTF-8''%ZZ",
        "fallback.json",
      ),
    ).toBe("fallback.json");

    // Path traversal stripped to leaf across POSIX and Windows separators
    expect(
      parseContentDispositionFilename(
        "attachment; filename*=UTF-8''%2F..%2Fetc%2Fpasswd",
        "fallback.json",
      ),
    ).toBe("passwd");
    expect(
      parseContentDispositionFilename(
        'attachment; filename="C:\\evil\\file.json"',
        "fallback.json",
      ),
    ).toBe("file.json");
    expect(
      parseContentDispositionFilename(
        'attachment; filename="folder/"',
        "fallback.json",
      ),
    ).toBe("fallback.json");

    // CRLF and NUL bytes stripped cleanly
    expect(
      parseContentDispositionFilename(
        'attachment; filename="evil\r\nname\0.json"',
        "fallback.json",
      ),
    ).toBe("evilname.json");
    expect(
      parseContentDispositionFilename(
        "attachment; filename*=UTF-8''evil%0D%0Aname%00.json",
        "fallback.json",
      ),
    ).toBe("evilname.json");

    // Bare unquoted filename=...
    expect(
      parseContentDispositionFilename(
        "attachment; filename=report.json",
        "fallback.json",
      ),
    ).toBe("report.json");
    expect(
      parseContentDispositionFilename(
        "attachment; filename=report.json; size=42",
        "fallback.json",
      ),
    ).toBe("report.json");

    // sanitizeFilenameSlug adversarial inputs & prototype-property labels
    expect(sanitizeFilenameSlug("", "default-slug")).toBe("default-slug");
    expect(sanitizeFilenameSlug("!!!", "default-slug")).toBe("default-slug");
    expect(sanitizeFilenameSlug("日本語", "default-slug")).toBe("default-slug");
    expect(sanitizeFilenameSlug("__proto__", "default-slug")).toBe("proto");
    expect(sanitizeFilenameSlug("constructor", "default-slug")).toBe(
      "constructor",
    );
    expect(sanitizeFilenameSlug("toString", "default-slug")).toBe("tostring");
  });

  it("parseContentDispositionFilename strips NUL/CR/LF before trimming and falls back on whitespace (BUG-068)", () => {
    expect(
      parseContentDispositionFilename(
        'attachment; filename="\0   \0"',
        "fallback.json",
      ),
    ).toBe("fallback.json");
  });
});
