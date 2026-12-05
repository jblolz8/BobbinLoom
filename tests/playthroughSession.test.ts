import { describe, expect, it } from "vitest";
import {
  advancePlaythroughSession,
  beginPlaythroughLoad,
  beginSlotRequest,
  createPlaythroughSession,
  isLoadCurrent,
  isRequestCurrent,
  isSessionCurrent,
  resolveContinueTurn,
} from "../src/client/engine/playthroughSession";

describe("playthroughSession monotonic epoch & slot fence (BUG-059)", () => {
  it("rejects out-of-order loadPlaythrough arrivals via loadSeq", () => {
    const session = createPlaythroughSession("play_a");
    const loadA = beginPlaythroughLoad(session);
    const loadB = beginPlaythroughLoad(session);

    expect(isLoadCurrent(session, loadA)).toBe(false);
    expect(isLoadCurrent(session, loadB)).toBe(true);
  });

  it("invalidates in-flight turn/image/action tickets across A -> B -> A re-entry", () => {
    const session = createPlaythroughSession("play_a");
    const turnTicketA1 = beginSlotRequest(session, "turn");
    const imageTicketA1 = beginSlotRequest(session, "image");
    const epochA1 = session.sessionEpoch;

    expect(isRequestCurrent(session, turnTicketA1)).toBe(true);
    expect(isRequestCurrent(session, imageTicketA1)).toBe(true);
    expect(isSessionCurrent(session, "play_a", epochA1)).toBe(true);

    // Switch A -> B
    advancePlaythroughSession(session, "play_b");
    expect(isRequestCurrent(session, turnTicketA1)).toBe(false);
    expect(isRequestCurrent(session, imageTicketA1)).toBe(false);
    expect(isSessionCurrent(session, "play_a", epochA1)).toBe(false);

    // Switch back B -> A (same ID!) and start a new turn
    advancePlaythroughSession(session, "play_a");
    const turnTicketA2 = beginSlotRequest(session, "turn");

    // Stale A1 ticket must NOT pass fencing or clobber A2's loading/controller state
    expect(isRequestCurrent(session, turnTicketA1)).toBe(false);
    expect(isRequestCurrent(session, imageTicketA1)).toBe(false);
    expect(isRequestCurrent(session, turnTicketA2)).toBe(true);
  });

  it("keeps independent slots isolated within the same playthrough epoch", () => {
    const session = createPlaythroughSession("play_1");
    const turnTicket = beginSlotRequest(session, "turn");
    const imageTicket = beginSlotRequest(session, "image");
    const actionTicket = beginSlotRequest(session, "action");

    expect(isRequestCurrent(session, turnTicket)).toBe(true);
    expect(isRequestCurrent(session, imageTicket)).toBe(true);
    expect(isRequestCurrent(session, actionTicket)).toBe(true);

    // Starting a second image request invalidates only the previous image ticket
    const imageTicket2 = beginSlotRequest(session, "image");
    expect(isRequestCurrent(session, imageTicket)).toBe(false);
    expect(isRequestCurrent(session, imageTicket2)).toBe(true);
    expect(isRequestCurrent(session, turnTicket)).toBe(true);
    expect(isRequestCurrent(session, actionTicket)).toBe(true);
  });
});

describe("resolveContinueTurn (Continue AI)", () => {
  it("returns null for empty or hidden-only transcripts", () => {
    expect(resolveContinueTurn([])).toBeNull();
    expect(
      resolveContinueTurn([
        { role: "user", hidden: true },
        { role: "system", hidden: false },
      ]),
    ).toBeNull();
  });

  it("returns 'reply' when the latest visible message is user", () => {
    const res = resolveContinueTurn([
      { role: "assistant" },
      { role: "user" },
      { role: "user", hidden: true },
    ]);
    expect(res?.mode).toBe("reply");
    expect(res?.instruction).toContain("player's last message");
  });

  it("returns 'resume_truncated' when the latest visible assistant message hit finishReason length", () => {
    const res = resolveContinueTurn([
      { role: "user" },
      { role: "assistant", finishReason: "length" },
    ]);
    expect(res?.mode).toBe("resume_truncated");
    expect(res?.instruction).toContain("cut off");
    expect(res?.tooltip).toContain("truncated");
  });

  it("returns 'continue_scene' for normal trailing assistant messages", () => {
    const res = resolveContinueTurn([
      { role: "user" },
      { role: "assistant", finishReason: "stop" },
    ]);
    expect(res?.mode).toBe("continue_scene");
    expect(res?.instruction).toContain("Continue the scene");
  });
});
