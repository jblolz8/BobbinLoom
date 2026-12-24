import { z } from "zod";
import {
  buildCcv2CardPayload,
  normalizeIdList,
  normalizeStringList,
} from "../../engine/ccv2Interop";
import { normalizeCreator, normalizeTags } from "../../engine/characterCards";
import { sanitizeFilenameSlug } from "../../engine/promptEditorState";
import {
  buildScenarioCcv2Input,
  foldCcv2ToScenarioContent,
} from "../../engine/scenarioCards";
import type { LorebookFile, ScenarioCard } from "../../schemas";
import {
  createMinimalPlaceholderPng,
  encodeWebpBlomChunk,
  ensurePngBytes,
  ensureWebpBytes,
  extractWebpBlomChunk,
  isWebpBuffer,
} from "../cards/cardMedia";
import {
  type ImportedCardLorebookInfo,
  importEmbeddedCharacterBook,
} from "../cards/embeddedLorebook";
import { parseCard } from "../characterCards/parseCard";
import {
  encodePngCharaChunk,
  extractCharaPayload,
  PNG_SIG,
  parseCharaJsonPayload,
} from "../characterCards/pngText";
import { getLorebook, LOREBOOKS_DIR } from "../stores/lorebooks";
import {
  createScenario,
  getScenario,
  readScenarioCover,
  SCENARIOS_DIR,
  saveScenarioCover,
} from "../stores/scenarios";

export const ScenarioExportFormatSchema = z.enum([
  "webp",
  "png",
  "json",
  "ccv2-png",
  "ccv2-json",
]);
export type ScenarioExportFormat = z.infer<typeof ScenarioExportFormatSchema>;

const ExportedScenarioDataSchema = z.object({
  name: z.string().trim().min(1),
  summary: z.string().optional(),
  content: z.string().optional().default(""),
  tags: z.array(z.string()).optional().default([]),
  creator: z.string().optional(),
  creatorNotes: z.string().optional(),
  cardVersion: z.string().optional(),
  firstMes: z.string().optional(),
  alternateGreetings: z.array(z.string()).optional(),
  linkedLorebookIds: z.array(z.string()).optional(),
  ccv2Content: z.string().optional(),
  ccv2Scenario: z.string().optional(),
  ccv2Personality: z.string().optional(),
  ccv2MesExample: z.string().optional(),
  ccv2CreatorNotes: z.string().optional(),
  ccv2Tags: z.array(z.string()).optional(),
});

export const ScenarioCardPackagePayloadSchema = z.object({
  spec: z.literal("bobbinloom_scenario"),
  specVersion: z.string().optional().default("1.0"),
  data: ExportedScenarioDataSchema,
  coverBase64: z.string().optional(),
});
export type ScenarioCardPackagePayload = z.infer<
  typeof ScenarioCardPackagePayloadSchema
>;

export type ExportScenarioOptions = {
  format?: ScenarioExportFormat;
  includeLorebooks?: boolean;
};

export type ExportedScenarioPackage = {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  actualFormat: ScenarioExportFormat;
};

export type ScenarioPackageDirs = {
  scenariosDir?: string;
  lorebooksDir?: string;
};

export async function exportScenarioPackage(
  id: string,
  options: ExportScenarioOptions = {},
  dirs?: ScenarioPackageDirs,
): Promise<ExportedScenarioPackage | null> {
  const scenariosDir = dirs?.scenariosDir ?? SCENARIOS_DIR;
  const lorebooksDir = dirs?.lorebooksDir ?? LOREBOOKS_DIR;
  const record = getScenario(id, scenariosDir);
  if (!record) return null;

  const requestedFormat: ScenarioExportFormat = options.format ?? "webp";
  const slug = sanitizeFilenameSlug(record.name, "scenario");

  if (requestedFormat === "ccv2-json" || requestedFormat === "ccv2-png") {
    const includeLorebooks = options.includeLorebooks !== false;
    const linkedLorebooks: LorebookFile[] = [];
    if (includeLorebooks && record.linkedLorebookIds?.length) {
      for (const lbId of record.linkedLorebookIds) {
        const lb = getLorebook(lbId, lorebooksDir);
        if (lb) linkedLorebooks.push(lb);
      }
    }

    const ccv2Payload = buildCcv2CardPayload(buildScenarioCcv2Input(record), {
      lorebooks: linkedLorebooks,
    });

    if (requestedFormat === "ccv2-json") {
      return {
        buffer: Buffer.from(JSON.stringify(ccv2Payload, null, 2), "utf8"),
        mimeType: "application/json",
        fileName: `${slug}.ccv2.json`,
        actualFormat: "ccv2-json",
      };
    }

    const cover = readScenarioCover(id, scenariosDir);
    const pngBase = cover
      ? await ensurePngBytes(cover.bytes)
      : await createMinimalPlaceholderPng();
    const encoded = encodePngCharaChunk(pngBase, JSON.stringify(ccv2Payload));
    return {
      buffer: encoded,
      mimeType: "image/png",
      fileName: `${slug}.ccv2.png`,
      actualFormat: "ccv2-png",
    };
  }

  const cover = readScenarioCover(id, scenariosDir);

  // Native bobbinloom_scenario export
  const effectiveFormat: "webp" | "png" | "json" =
    (requestedFormat === "webp" || requestedFormat === "png") && !cover
      ? "json"
      : requestedFormat;

  const basePayload: ScenarioCardPackagePayload = {
    spec: "bobbinloom_scenario",
    specVersion: record.specVersion ?? "1.0",
    data: {
      name: record.name,
      ...(record.summary ? { summary: record.summary } : {}),
      content: record.content,
      tags: [...(record.tags ?? [])],
      ...(record.creator ? { creator: record.creator } : {}),
      ...(record.creatorNotes ? { creatorNotes: record.creatorNotes } : {}),
      ...(record.cardVersion ? { cardVersion: record.cardVersion } : {}),
      ...(record.firstMes ? { firstMes: record.firstMes } : {}),
      ...(record.alternateGreetings?.length
        ? { alternateGreetings: [...record.alternateGreetings] }
        : {}),
      ...(record.linkedLorebookIds?.length
        ? { linkedLorebookIds: [...record.linkedLorebookIds] }
        : {}),
      ...(record.ccv2Content !== undefined
        ? { ccv2Content: record.ccv2Content }
        : {}),
      ...(record.ccv2Scenario !== undefined
        ? { ccv2Scenario: record.ccv2Scenario }
        : {}),
      ...(record.ccv2Personality !== undefined
        ? { ccv2Personality: record.ccv2Personality }
        : {}),
      ...(record.ccv2MesExample !== undefined
        ? { ccv2MesExample: record.ccv2MesExample }
        : {}),
      ...(record.ccv2CreatorNotes !== undefined
        ? { ccv2CreatorNotes: record.ccv2CreatorNotes }
        : {}),
      ...(record.ccv2Tags !== undefined
        ? { ccv2Tags: [...record.ccv2Tags] }
        : {}),
    },
  };

  if (effectiveFormat === "webp" && cover) {
    const webpBytes = await ensureWebpBytes(cover.bytes);
    const encoded = encodeWebpBlomChunk(webpBytes, JSON.stringify(basePayload));
    return {
      buffer: encoded,
      mimeType: "image/webp",
      fileName: `${slug}.scenario.webp`,
      actualFormat: "webp",
    };
  }

  if (effectiveFormat === "png" && cover) {
    const pngBytes = await ensurePngBytes(cover.bytes);
    const encoded = encodePngCharaChunk(pngBytes, JSON.stringify(basePayload));
    return {
      buffer: encoded,
      mimeType: "image/png",
      fileName: `${slug}.scenario.png`,
      actualFormat: "png",
    };
  }

  const jsonPayload: ScenarioCardPackagePayload = {
    ...basePayload,
    ...(cover ? { coverBase64: cover.bytes.toString("base64") } : {}),
  };
  return {
    buffer: Buffer.from(JSON.stringify(jsonPayload, null, 2), "utf8"),
    mimeType: "application/json",
    fileName: `${slug}.scenario.json`,
    actualFormat: "json",
  };
}

export type ExtractedScenarioPackage = {
  payload: ScenarioCardPackagePayload;
  outerCoverBytes: Buffer | null;
  outerCoverExt: string;
};

/**
 * Inspect a buffer (.webp, .png, or .json) for a native `bobbinloom_scenario`
 * package. Returns `null` when the file is a standard CCv2/CCv3/V1 card.
 */
export function tryExtractBobbinLoomScenarioPackage(
  bytes: Buffer,
): ExtractedScenarioPackage | null {
  let parsedObj: unknown;
  let outerCoverBytes: Buffer | null = null;
  let outerCoverExt = "png";

  if (isWebpBuffer(bytes)) {
    const { jsonPayload, cleanWebpBytes } = extractWebpBlomChunk(bytes);
    if (!jsonPayload) {
      throw new Error(
        "WebP image has no embedded BobbinLoom scenario card data.",
      );
    }
    try {
      parsedObj = JSON.parse(jsonPayload);
    } catch {
      throw new Error("Invalid BobbinLoom scenario card JSON payload.");
    }
    outerCoverBytes = cleanWebpBytes;
    outerCoverExt = "webp";
  } else if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIG)) {
    const payload = extractCharaPayload(bytes);
    if (!payload) return null;
    const parsed = parseCharaJsonPayload(payload);
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { spec?: unknown }).spec === "bobbinloom_scenario"
    ) {
      parsedObj = parsed;
      outerCoverBytes = bytes;
      outerCoverExt = "png";
    } else {
      return null;
    }
  } else {
    try {
      const parsed = JSON.parse(bytes.toString("utf8")) as { spec?: unknown };
      if (
        parsed &&
        typeof parsed === "object" &&
        parsed.spec === "bobbinloom_scenario"
      ) {
        parsedObj = parsed;
      } else {
        return null;
      }
    } catch {
      return null;
    }
  }

  const normalizedObj =
    parsedObj &&
    typeof parsedObj === "object" &&
    "spec" in parsedObj &&
    (parsedObj as Record<string, unknown>).spec === "bobbinloom_scenario" &&
    !("data" in parsedObj)
      ? {
          spec: "bobbinloom_scenario",
          specVersion:
            typeof (parsedObj as Record<string, unknown>).specVersion ===
            "string"
              ? ((parsedObj as Record<string, unknown>).specVersion as string)
              : "1.0",
          data: parsedObj,
        }
      : parsedObj;

  const validated = ScenarioCardPackagePayloadSchema.safeParse(normalizedObj);
  if (!validated.success) {
    throw new Error(
      "Invalid BobbinLoom scenario card data: missing required scenario fields.",
    );
  }

  return {
    payload: validated.data,
    outerCoverBytes,
    outerCoverExt,
  };
}

export type ImportScenarioPackageResult = {
  record: ScenarioCard;
  created: boolean;
  importedLorebook?: ImportedCardLorebookInfo;
};

/**
 * Import either a native `bobbinloom_scenario` package (.webp/.png/.json) or a
 * SillyTavern CCv2/CCv3/V1 card (.png/.json) directly into the Scenario Library.
 * - Zero conversion gate: immediately editable and playable.
 * - Security invariant: `system_prompt` and `post_history_instructions` are
 *   strictly excluded via `parseCard()`.
 */
export async function importScenarioPackage(
  fileName: string,
  bytes: Buffer,
  dirs?: ScenarioPackageDirs,
): Promise<ImportScenarioPackageResult> {
  const scenariosDir = dirs?.scenariosDir ?? SCENARIOS_DIR;
  const lorebooksDir = dirs?.lorebooksDir ?? LOREBOOKS_DIR;

  const nativePkg = tryExtractBobbinLoomScenarioPackage(bytes);
  if (nativePkg) {
    const { payload, outerCoverBytes, outerCoverExt } = nativePkg;
    const data = payload.data;
    const alternateGreetings = normalizeStringList(data.alternateGreetings);
    const linkedLorebookIds = normalizeIdList(data.linkedLorebookIds);

    let record = createScenario(
      {
        name: data.name.trim(),
        ...(data.summary?.trim() ? { summary: data.summary.trim() } : {}),
        content: data.content ?? "",
        tags: normalizeTags(data.tags ?? []),
        ...(data.creator?.trim()
          ? { creator: normalizeCreator(data.creator) }
          : {}),
        ...(data.creatorNotes ? { creatorNotes: data.creatorNotes } : {}),
        spec: "bobbinloom_scenario",
        specVersion: payload.specVersion ?? "1.0",
        ...(data.cardVersion?.trim()
          ? { cardVersion: data.cardVersion.trim() }
          : {}),
        ...(data.firstMes?.trim() ? { firstMes: data.firstMes } : {}),
        ...(alternateGreetings ? { alternateGreetings } : {}),
        ...(linkedLorebookIds ? { linkedLorebookIds } : {}),
        ...(data.ccv2Content !== undefined
          ? { ccv2Content: data.ccv2Content }
          : {}),
        ...(data.ccv2Scenario !== undefined
          ? { ccv2Scenario: data.ccv2Scenario }
          : {}),
        ...(data.ccv2Personality !== undefined
          ? { ccv2Personality: data.ccv2Personality }
          : {}),
        ...(data.ccv2MesExample !== undefined
          ? { ccv2MesExample: data.ccv2MesExample }
          : {}),
        ...(data.ccv2CreatorNotes !== undefined
          ? { ccv2CreatorNotes: data.ccv2CreatorNotes }
          : {}),
        ...(data.ccv2Tags !== undefined
          ? { ccv2Tags: [...data.ccv2Tags] }
          : {}),
      },
      scenariosDir,
    );

    const decodedCover = payload.coverBase64
      ? Buffer.from(payload.coverBase64, "base64")
      : null;
    const coverBytes =
      (decodedCover && decodedCover.length > 0 ? decodedCover : null) ??
      (outerCoverBytes && outerCoverBytes.length > 0 ? outerCoverBytes : null);
    if (coverBytes) {
      const ext =
        decodedCover && decodedCover.length > 0
          ? isWebpBuffer(decodedCover)
            ? "webp"
            : "png"
          : outerCoverExt;
      record =
        (await saveScenarioCover(record.id, coverBytes, ext, scenariosDir)) ??
        record;
    }

    return { record, created: true };
  }

  // Standard SillyTavern CCv2 / CCv3 / V1 card
  const parsed = parseCard(fileName, bytes);
  const foldedContent = foldCcv2ToScenarioContent(parsed);
  const { linkedLorebookIds, importedLorebook } = importEmbeddedCharacterBook(
    parsed.characterBook,
    parsed.name,
    undefined,
    lorebooksDir,
  );
  const alternateGreetings = normalizeStringList(parsed.alternateGreetings);
  const normalizedTags = normalizeTags(parsed.tags);

  let record = createScenario(
    {
      name: parsed.name,
      content: foldedContent,
      tags: normalizedTags,
      ...(parsed.creator.trim()
        ? { creator: normalizeCreator(parsed.creator) }
        : {}),
      ...(parsed.creatorNotes.trim()
        ? { creatorNotes: parsed.creatorNotes }
        : {}),
      spec: "bobbinloom_scenario",
      specVersion: "1.0",
      ...(parsed.characterVersion.trim()
        ? { cardVersion: parsed.characterVersion.trim() }
        : {}),
      ...(parsed.firstMes?.trim() ? { firstMes: parsed.firstMes } : {}),
      ...(alternateGreetings ? { alternateGreetings } : {}),
      ...(linkedLorebookIds ? { linkedLorebookIds } : {}),
      // Preserve all 6 raw CCv2 backup fields
      ...(parsed.description.trim()
        ? { ccv2Content: parsed.description }
        : {}),
      ...(parsed.scenario.trim() ? { ccv2Scenario: parsed.scenario } : {}),
      ...(parsed.personality.trim()
        ? { ccv2Personality: parsed.personality }
        : {}),
      ...(parsed.mesExample?.trim()
        ? { ccv2MesExample: parsed.mesExample }
        : {}),
      ...(parsed.creatorNotes.trim()
        ? { ccv2CreatorNotes: parsed.creatorNotes }
        : {}),
      ...(normalizedTags.length > 0 ? { ccv2Tags: [...normalizedTags] } : {}),
    },
    scenariosDir,
  );

  // Extract cover art from PNG container when importing a CCv2/CCv3 PNG
  const isPng = bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIG);
  if (isPng) {
    record =
      (await saveScenarioCover(record.id, bytes, "png", scenariosDir)) ??
      record;
  }

  return {
    record,
    created: true,
    ...(importedLorebook ? { importedLorebook } : {}),
  };
}
