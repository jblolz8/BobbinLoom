import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  Chapter,
  CharacterInstance,
  ChatMessage,
  GalleryImage,
  MessageImage,
  Playthrough,
} from "../../src/schemas";
import * as api from "../../src/client/api";
import {
  buildCoverMedia,
  groupCoverMedia,
} from "../../src/client/engine/coverMedia";
import { JournalCastCard } from "../../src/client/components/views/PlayView/InfoPanel/JournalCastCard";
import { JournalMediaCard } from "../../src/client/components/views/PlayView/InfoPanel/JournalMediaCard";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("coverMedia & InfoPanel journal media/cast cards", () => {
  it("CoverMedia_ScaleDeduplicationAndOrphanGrouping_IsDeterministicAcross500Messages", () => {
    const rng = mulberry32(42);
    const chapters: Chapter[] = Array.from({ length: 40 }, (_, i) =>
      makeChapter(`ch_${i + 1}`, `Chapter ${i + 1}`, i * 10 + 1, (i + 1) * 10),
    );
    const orphanIds = [
      "orphan_1",
      "orphan_2",
      "orphan_3",
      "orphan_4",
      "orphan_5",
    ];
    const pool = Array.from({ length: 120 }, (_, i) => `pool_${i + 1}.webp`);

    const messages: ChatMessage[] = Array.from({ length: 500 }, (_, i) => {
      let chapterId: string | undefined;
      if (i % 10 === 0) {
        chapterId = undefined;
      } else if (i % 10 === 5) {
        chapterId = orphanIds[Math.floor(i / 10) % orphanIds.length];
      } else {
        chapterId = chapters[Math.floor(rng() * chapters.length)]!.id;
      }

      const createdAt = `2026-12-01T${String(Math.floor(i / 60) % 24).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00.000Z`;
      const imageCount = Math.floor(rng() * 4);
      const images: MessageImage[] = [];
      for (let j = 0; j < imageCount; j += 1) {
        const file = pool[Math.floor(rng() * pool.length)]!;
        images.push(makeImage(file, `Prompt ${i}-${j}`, createdAt));
      }
      if (rng() < 0.25) {
        images.push(makeImage("", "phantom", createdAt));
      }
      if (i === 200) {
        images.push(makeImage("shared.webp", "", createdAt));
      }
      if (i === 499) {
        images.push(makeImage("pool_120.webp", "Newest render", createdAt));
        images.push(makeImage("", "phantom", createdAt));
      }

      return makeMessage({
        id: `msg_${i + 1}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Message ${i + 1}`,
        turn: Math.floor(i / 2) + 1,
        hidden: Boolean(chapterId),
        chapterId,
        images,
        createdAt,
      });
    });

    const galleryImages: GalleryImage[] = Array.from({ length: 80 }, (_, i) => {
      const createdAt = `2026-12-02T00:${String(i % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
      if (i === 0 || i === 10 || i === 20) {
        return { file: "", label: `blank-${i}`, createdAt };
      }
      if (i === 5) {
        return { file: "dup.webp", label: "First", createdAt };
      }
      if (i === 65) {
        return { file: "dup.webp", label: "Second", createdAt };
      }
      if (i === 40) {
        return { file: "shared.webp", label: "Uploaded Ref", createdAt };
      }
      return { file: `gallery_${i}.webp`, label: `Upload ${i}`, createdAt };
    });

    const inputA = { messages, chapters, galleryImages };
    const inputB = structuredClone(inputA);

    const itemsA = buildCoverMedia(inputA);
    const groupsA = groupCoverMedia(itemsA, inputA.chapters);

    const itemsB = buildCoverMedia(inputB);
    const groupsB = groupCoverMedia(itemsB, inputB.chapters);

    // Determinism across cloned inputs
    expect(itemsB).toEqual(itemsA);
    expect(groupsB).toEqual(groupsA);

    // Uniqueness and non-empty file keys
    expect(new Set(itemsA.map((item) => item.file)).size).toBe(itemsA.length);
    expect(itemsA.every((item) => item.file.length > 0)).toBe(true);

    // Last duplicate gallery entry wins
    const dupEntries = itemsA.filter((item) => item.file === "dup.webp");
    expect(dupEntries).toHaveLength(1);
    expect(dupEntries[0]?.prompt).toBe("Second");
    expect(dupEntries[0]?.isUploaded).toBe(true);

    // Shared message/gallery file inherits gallery label and isUploaded flag
    const sharedEntry = itemsA.find((item) => item.file === "shared.webp");
    expect(sharedEntry?.prompt).toBe("Uploaded Ref");
    expect(sharedEntry?.isUploaded).toBe(true);

    // Orphan chapters fold into groups[0] ("Current chapter") with no orphan_* headers
    const orphanItems = itemsA.filter((item) =>
      item.chapterId?.startsWith("orphan_"),
    );
    expect(orphanItems.length).toBeGreaterThan(0);
    expect(groupsA[0]?.chapterId).toBeNull();
    expect(
      groupsA.some(
        (group) =>
          group.chapterId?.startsWith("orphan_") ||
          group.name.startsWith("orphan_"),
      ),
    ).toBe(false);
    const currentGroupFiles = new Set(
      groupsA[0]!.items.map((item) => item.file),
    );
    for (const orphanItem of orphanItems) {
      expect(currentGroupFiles.has(orphanItem.file)).toBe(true);
    }

    // First item matches the last non-empty image on the newest message carrying images
    let expectedFirstFile: string | undefined;
    for (let i = messages.length - 1; i >= 0 && !expectedFirstFile; i -= 1) {
      const imgs = messages[i]!.images ?? [];
      for (let j = imgs.length - 1; j >= 0; j -= 1) {
        if (imgs[j]?.file) {
          expectedFirstFile = imgs[j]!.file;
          break;
        }
      }
    }
    expect(expectedFirstFile).toBeDefined();
    expect(itemsA[0]?.file).toBe(expectedFirstFile);
  });

  it("JournalMediaCard_EmptyToPopulated4TileCapAndCoverBadge_EnforcesGridContracts", () => {
    const onPlaythroughChange = vi.fn();

    // 0 images: empty state, no count badge, no <img>, Open Gallery Media button present
    const { container, rerender } = render(
      <JournalMediaCard
        playthrough={makePlaythrough()}
        onPlaythroughChange={onPlaythroughChange}
      />,
    );
    expect(screen.getByText(/No images yet\./)).toBeInTheDocument();
    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(
      screen.getByRole("button", { name: /Open Gallery Media/i }),
    ).toBeInTheDocument();
    expect(container.querySelector(".base-badge")).toBeNull();

    // 1 image: singular footer copy and count badge "1"
    rerender(
      <JournalMediaCard
        playthrough={makePlaythrough({
          messages: [
            makeMessage({
              id: "m1",
              role: "assistant",
              content: "Scene 1",
              images: [makeImage("only.png", "First scene")],
            }),
          ],
        })}
        onPlaythroughChange={onPlaythroughChange}
      />,
    );
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("1 image across every chapter")).toBeInTheDocument();
    expect(container.querySelectorAll("img")).toHaveLength(1);

    // 6 message image refs deduplicating to 4 unique files; cover on oldest (f1.png = media[3])
    rerender(
      <JournalMediaCard
        playthrough={makePlaythrough({
          cover: { file: "f1.png", updatedAt: "2026-12-01T00:00:00.000Z" },
          messages: [
            makeMessage({
              id: "m1",
              role: "assistant",
              content: "One",
              images: [makeImage("f1.png")],
            }),
            makeMessage({
              id: "m2",
              role: "assistant",
              content: "Two",
              images: [makeImage("f2.png"), makeImage("f3.png")],
            }),
            makeMessage({
              id: "m3",
              role: "assistant",
              content: "Three",
              images: [
                makeImage("f3.png"),
                makeImage("f2.png"),
                makeImage("f4.png"),
              ],
            }),
          ],
        })}
        onPlaythroughChange={onPlaythroughChange}
      />,
    );
    expect(screen.getByText("4")).toBeInTheDocument();
    expect(screen.queryByText("6")).toBeNull();
    expect(container.querySelectorAll("img")).toHaveLength(4);
    expect(screen.getAllByText("Cover")).toHaveLength(1);

    // 5 unique files across archived hidden, 3 live, and 1 standalone gallery upload; cover on 5th item
    const fiveMediaBase = {
      chapters: [makeChapter("ch_1", "Chapter 1", 1, 2)],
      messages: [
        makeMessage({
          id: "m_arch",
          role: "assistant",
          content: "Archived",
          hidden: true,
          chapterId: "ch_1",
          images: [makeImage("arch.png")],
        }),
        makeMessage({
          id: "m_live",
          role: "assistant",
          content: "Live",
          hidden: false,
          images: [
            makeImage("live1.png"),
            makeImage("live2.png"),
            makeImage("live3.png"),
          ],
        }),
      ],
      galleryImages: [
        {
          file: "upload.png",
          label: "Standalone Upload",
          createdAt: "2026-12-10T00:00:00.000Z",
        },
      ],
    };

    rerender(
      <JournalMediaCard
        playthrough={makePlaythrough({
          ...fiveMediaBase,
          cover: { file: "upload.png", updatedAt: "2026-12-10T00:00:00.000Z" },
        })}
        onPlaythroughChange={onPlaythroughChange}
      />,
    );
    expect(screen.getByText("5")).toBeInTheDocument();
    expect(
      screen.getByText("5 images across every chapter"),
    ).toBeInTheDocument();
    const previewImgs = Array.from(container.querySelectorAll("img"));
    expect(previewImgs).toHaveLength(4);
    expect(previewImgs.map((img) => img.getAttribute("src"))).toEqual([
      api.buildImageUrl("live3.png"),
      api.buildImageUrl("live2.png"),
      api.buildImageUrl("live1.png"),
      api.buildImageUrl("arch.png"),
    ]);
    expect(screen.queryAllByText("Cover")).toHaveLength(0);

    // Move cover onto live2.png inside the 2x2 grid
    rerender(
      <JournalMediaCard
        playthrough={makePlaythrough({
          ...fiveMediaBase,
          cover: { file: "live2.png", updatedAt: "2026-12-11T00:00:00.000Z" },
        })}
        onPlaythroughChange={onPlaythroughChange}
      />,
    );
    const coverBadges = screen.getAllByText("Cover");
    expect(coverBadges).toHaveLength(1);
    const coverTile = coverBadges[0]!.closest("button");
    expect(coverTile).not.toBeNull();
    expect(coverTile!.querySelector("img")?.getAttribute("src")).toBe(
      api.buildImageUrl("live2.png"),
    );
  });

  it("JournalMediaCard_GalleryModalErrorIsolation_KeepsClosedCardCleanAndHandlesNonErrorRejections", async () => {
    const setCoverSpy = vi
      .spyOn(api, "setPlaythroughCover")
      .mockRejectedValueOnce(new Error("Cover write failed"))
      .mockRejectedValueOnce("quota exceeded");
    const onPlaythroughChange = vi.fn();

    const playthrough = makePlaythrough({
      cover: { file: "a.png", updatedAt: "2026-12-01T00:00:00.000Z" },
      messages: [
        makeMessage({
          id: "m1",
          role: "assistant",
          content: "Two renders",
          images: [makeImage("b.png", "Second"), makeImage("a.png", "First")],
        }),
      ],
    });

    render(
      <JournalMediaCard
        playthrough={playthrough}
        onPlaythroughChange={onPlaythroughChange}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /Open Gallery Media/i }),
    );
    const dialog = screen.getByRole("dialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Use as cover" }),
    );
    expect(
      await within(dialog).findByText("Cover write failed"),
    ).toBeInTheDocument();
    expect(setCoverSpy).toHaveBeenCalledTimes(1);
    expect(setCoverSpy).toHaveBeenCalledWith(playthrough.id, { file: "b.png" });
    expect(onPlaythroughChange).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Use as cover" }),
    );
    expect(
      await within(dialog).findByText("quota exceeded"),
    ).toBeInTheDocument();
    expect(setCoverSpy).toHaveBeenCalledTimes(2);
    expect(within(dialog).queryByText("Cover write failed")).toBeNull();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Close gallery" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Cover write failed")).toBeNull();
    expect(screen.queryByText("quota exceeded")).toBeNull();
    expect(onPlaythroughChange).not.toHaveBeenCalled();
  });

  // Regression guard for BUG-196: closing GalleryModal clears coverError so reopening never replays stale errors
  it("JournalMediaCard_GalleryModalReopenAfterError_ClearsStaleErrorBanner", async () => {
    vi.spyOn(api, "setPlaythroughCover").mockRejectedValueOnce(
      new Error("Disk full"),
    );

    const playthrough = makePlaythrough({
      cover: { file: "a.png", updatedAt: "2026-12-01T00:00:00.000Z" },
      messages: [
        makeMessage({
          id: "m1",
          role: "assistant",
          content: "Two renders",
          images: [makeImage("b.png", "Second"), makeImage("a.png", "First")],
        }),
      ],
    });

    render(
      <JournalMediaCard
        playthrough={playthrough}
        onPlaythroughChange={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /Open Gallery Media/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Use as cover" }));
    expect(await screen.findByText("Disk full")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Close gallery" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /Open Gallery Media/i }),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByText("Disk full")).toBeNull();
  });

  // Regression guard for BUG-195: partial multi-file upload failure still commits earlier uploaded playthrough
  it("JournalMediaCard_PartialMultiFileUploadFailure_CommitsEarlierUploadedPlaythrough", async () => {
    const ptInitial = makePlaythrough({ id: "pt_upload", messages: [] });
    const ptAfterA = makePlaythrough({
      id: "pt_upload",
      galleryImages: [
        {
          file: "a.png",
          label: "a.png",
          createdAt: "2026-12-19T00:00:00.000Z",
        },
      ],
    });

    const uploadSpy = vi
      .spyOn(api, "uploadGalleryImage")
      .mockResolvedValueOnce({
        playthrough: ptAfterA,
        image: {
          file: "a.png",
          label: "a.png",
          createdAt: "2026-12-19T00:00:00.000Z",
        },
      })
      .mockRejectedValueOnce(new Error("Quota exceeded"));
    const onPlaythroughChange = vi.fn();

    render(
      <JournalMediaCard
        playthrough={ptInitial}
        onPlaythroughChange={onPlaythroughChange}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /Open Gallery Media/i }),
    );
    const dialog = screen.getByRole("dialog");
    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement | null;
    expect(fileInput).not.toBeNull();

    const fileA = new File(["aaa"], "a.png", { type: "image/png" });
    const fileB = new File(["bbb"], "b.png", { type: "image/png" });
    fireEvent.change(fileInput!, { target: { files: [fileA, fileB] } });

    await waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledTimes(2);
    });
    expect(
      await within(dialog).findByText("Quota exceeded"),
    ).toBeInTheDocument();
    expect(onPlaythroughChange).toHaveBeenCalledWith(ptAfterA);
  });

  it("JournalCastCard_EmptyPopulatedActiveBadgesAndDescriptionPrecedence_EnforcesContracts", () => {
    const { rerender } = render(
      <JournalCastCard
        playthrough={makePlaythrough({
          characters: [],
          activeCharacters: [],
        })}
      />,
    );
    expect(screen.getByText("0 persons")).toBeInTheDocument();
    expect(
      screen.getByText("No cast or characters encountered yet"),
    ).toBeInTheDocument();

    rerender(
      <JournalCastCard
        playthrough={makePlaythrough({
          activeCharacters: ["c_active"],
          characters: [
            makeCharacter({
              id: "c_active",
              name: "Mira",
              storyRole: "Ally",
              description: "Harbor pilot",
              memorySummary: "Old memory",
            }),
            makeCharacter({
              id: "c_away",
              name: "Dorian",
              storyRole: "",
              description: undefined,
              memorySummary: "Left for the northern pass",
            }),
            makeCharacter({
              id: "c_minimal",
              name: "Stranger",
              storyRole: "",
              description: undefined,
              memorySummary: undefined as unknown as string,
            }),
          ],
        })}
      />,
    );

    expect(screen.getByText("3 persons")).toBeInTheDocument();
    expect(screen.getAllByText("● In Scene")).toHaveLength(1);
    expect(screen.getAllByText("○ Off-Screen")).toHaveLength(2);
    expect(screen.getByText("Ally")).toBeInTheDocument();
    expect(screen.getByText("Harbor pilot")).toBeInTheDocument();
    expect(screen.queryByText("Old memory")).toBeNull();
    expect(screen.getByText("Left for the northern pass")).toBeInTheDocument();

    const miraCard = screen.getByText("Mira").closest(".base-card") as HTMLElement | null;
    expect(miraCard).not.toBeNull();
    expect(within(miraCard!).getByText("● In Scene")).toBeInTheDocument();
    expect(within(miraCard!).getByText("Ally")).toBeInTheDocument();
    expect(within(miraCard!).getByText("Harbor pilot")).toBeInTheDocument();
    expect(within(miraCard!).queryByText("Old memory")).toBeNull();

    const dorianCard = screen.getByText("Dorian").closest(".base-card") as HTMLElement | null;
    expect(dorianCard).not.toBeNull();
    expect(within(dorianCard!).getByText("○ Off-Screen")).toBeInTheDocument();
    expect(
      within(dorianCard!).getByText("Left for the northern pass"),
    ).toBeInTheDocument();
    expect(dorianCard!.querySelector('[title^="Role:"]')).toBeNull();

    const strangerCard = screen
      .getByText("Stranger")
      .closest(".base-card") as HTMLElement | null;
    expect(strangerCard).not.toBeNull();
    expect(within(strangerCard!).getByText("○ Off-Screen")).toBeInTheDocument();
    expect(strangerCard!.querySelector('[title^="Role:"]')).toBeNull();
    expect(strangerCard!.querySelectorAll("p")).toHaveLength(0);
  });
});

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeImage(
  file: string,
  prompt = "",
  createdAt = "2026-12-01T00:00:00.000Z",
): MessageImage {
  return {
    file,
    prompt,
    providerId: "",
    model: "",
    createdAt,
  };
}

function makeMessage(
  overrides: Partial<ChatMessage> & Pick<ChatMessage, "id">,
): ChatMessage {
  return {
    role: "assistant",
    content: "",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeChapter(
  id: string,
  name: string,
  start: number,
  end: number,
): Chapter {
  return {
    id,
    name,
    shortDescription: "",
    fullSummary: "",
    turnRange: { start, end },
    messageIds: [],
    memoryEventIds: [],
    createdAt: "2026-12-01T00:00:00.000Z",
  };
}

function makeCharacter(
  overrides: Partial<CharacterInstance> &
    Pick<CharacterInstance, "id" | "name">,
): CharacterInstance {
  return {
    playthroughId: "pt_1",
    branchId: "br_main",
    storyRole: "Stranger",
    mood: "neutral",
    towardPlayer: "neutral",
    memorySummary: "",
    conditions: [],
    flags: [],
    clothing: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makePlaythrough(overrides: Partial<Playthrough> = {}): Playthrough {
  return {
    schemaVersion: 2,
    id: "pt_1",
    name: "Test Story",
    branchId: "br_main",
    turn: 1,
    worldState: [],
    playerCharacter: {
      name: "Hero",
      description: "",
      bodyType: "",
      appearance: "",
      clothing: [],
      conditions: [],
      flags: [],
    },
    characters: [],
    activeCharacters: [],
    characterTemplates: [],
    inventory: [],
    memoryEvents: [],
    messages: [],
    lorebookIds: [],
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}
