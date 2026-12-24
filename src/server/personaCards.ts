import { readFileSync } from "node:fs";
import { z } from "zod";
import { sanitizeFilenameSlug } from "../engine/promptEditorState";
import {
  ClothingItemSchema,
  type ExportFormat,
  type PlayerPersona,
} from "../schemas";
import {
  encodeWebpBlomChunk,
  ensurePngBytes,
  ensureWebpBytes,
  extractWebpBlomChunk,
  isWebpBuffer,
} from "./cards/cardMedia";
import {
  encodePngCharaChunk,
  extractCharaPayload,
  PNG_SIG,
  parseCharaJsonPayload,
} from "./characterCards/pngText";
import { transcodeToWebp } from "./imageTranscode";
import {
  createPersonaRecord,
  getPersona,
  getPersonaAvatarPath,
  PERSONAS_DIR,
  savePersonaAvatar,
} from "./store";

export { encodePngCharaChunk, isWebpBuffer };
export const extractWebpPersonaChunk = extractWebpBlomChunk;
export const encodeWebpPersonaChunk = encodeWebpBlomChunk;

const PersonaDataFieldsSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().optional().default(""),
  bodyType: z.string().optional().default(""),
  appearance: z.string().optional().default(""),
  initialClothing: z.array(ClothingItemSchema).optional().default([]),
});

export type PersonaCardPayload = {
  spec: "bobbinloom_persona";
  specVersion: "1.0";
  data: {
    name: string;
    description: string;
    bodyType: string;
    appearance: string;
    initialClothing: Array<{ slot: string; name: string; state?: string }>;
  };
  avatars?: {
    portraitBase64?: string;
    profileBase64?: string;
  };
};

export type ExportedPersonaPackage = {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  actualFormat: ExportFormat;
};

export async function exportPersonaPackage(
  id: string,
  requestedFormat: ExportFormat,
  dir: string = PERSONAS_DIR,
): Promise<ExportedPersonaPackage | null> {
  const persona = getPersona(id, dir);
  if (!persona) return null;

  const portraitPath = getPersonaAvatarPath(id, "portrait", dir);
  const profilePath = getPersonaAvatarPath(id, "profile", dir);
  const hasDedicatedProfile = Boolean(
    profilePath && profilePath !== portraitPath,
  );

  const portraitBytes = portraitPath ? readFileSync(portraitPath) : null;
  const profileBytes =
    hasDedicatedProfile && profilePath ? readFileSync(profilePath) : null;

  const baseSlug = sanitizeFilenameSlug(persona.name, "persona");

  // If an image format was requested but the persona has no portrait, fall back to .json
  const effectiveFormat: ExportFormat =
    (requestedFormat === "webp" || requestedFormat === "png") && !portraitBytes
      ? "json"
      : requestedFormat;

  const basePayload: PersonaCardPayload = {
    spec: "bobbinloom_persona",
    specVersion: "1.0",
    data: {
      name: persona.name,
      description: persona.description,
      bodyType: persona.bodyType,
      appearance: persona.appearance,
      initialClothing: persona.initialClothing,
    },
  };

  if (effectiveFormat === "webp" && portraitBytes) {
    const webpImage = await ensureWebpBytes(portraitBytes);
    const payload: PersonaCardPayload = {
      ...basePayload,
      ...(profileBytes
        ? { avatars: { profileBase64: profileBytes.toString("base64") } }
        : {}),
    };
    const encoded = encodeWebpPersonaChunk(webpImage, JSON.stringify(payload));
    return {
      buffer: encoded,
      mimeType: "image/webp",
      fileName: `${baseSlug}.persona.webp`,
      actualFormat: "webp",
    };
  }

  if (effectiveFormat === "png" && portraitBytes) {
    const pngImage = await ensurePngBytes(portraitBytes);
    const payload: PersonaCardPayload = {
      ...basePayload,
      ...(profileBytes
        ? { avatars: { profileBase64: profileBytes.toString("base64") } }
        : {}),
    };
    const encoded = encodePngCharaChunk(pngImage, JSON.stringify(payload));
    return {
      buffer: encoded,
      mimeType: "image/png",
      fileName: `${baseSlug}.persona.png`,
      actualFormat: "png",
    };
  }

  // JSON format
  const avatars: NonNullable<PersonaCardPayload["avatars"]> = {};
  if (portraitBytes) {
    avatars.portraitBase64 = portraitBytes.toString("base64");
  }
  if (profileBytes) {
    avatars.profileBase64 = profileBytes.toString("base64");
  }
  const jsonPayload: PersonaCardPayload = {
    ...basePayload,
    ...(Object.keys(avatars).length > 0 ? { avatars } : {}),
  };

  return {
    buffer: Buffer.from(JSON.stringify(jsonPayload, null, 2), "utf8"),
    mimeType: "application/json",
    fileName: `${baseSlug}.persona.json`,
    actualFormat: "json",
  };
}

function parsePersonaJsonObject(rawJsonOrObj: string | unknown): {
  fields: z.infer<typeof PersonaDataFieldsSchema>;
  portraitBase64?: string;
  profileBase64?: string;
} {
  let parsedUnknown: unknown;
  if (typeof rawJsonOrObj === "string") {
    try {
      parsedUnknown = JSON.parse(rawJsonOrObj);
    } catch {
      throw new Error("File does not contain valid JSON persona metadata.");
    }
  } else {
    parsedUnknown = rawJsonOrObj;
  }

  if (
    !parsedUnknown ||
    typeof parsedUnknown !== "object" ||
    Array.isArray(parsedUnknown)
  ) {
    throw new Error("Persona payload must be a JSON object.");
  }

  const obj = parsedUnknown as Record<string, unknown>;
  if (obj.spec !== undefined && obj.spec !== "bobbinloom_persona") {
    throw new Error(
      `Unsupported persona card spec "${String(obj.spec)}" — expected bobbinloom_persona.`,
    );
  }
  const candidateData =
    obj.data && typeof obj.data === "object"
      ? (obj.data as Record<string, unknown>)
      : obj;

  const validated = PersonaDataFieldsSchema.safeParse(candidateData);
  if (!validated.success) {
    throw new Error(
      "Invalid persona data: missing a valid 'name' or persona fields.",
    );
  }

  const avatarsObj =
    obj.avatars && typeof obj.avatars === "object"
      ? (obj.avatars as Record<string, unknown>)
      : undefined;

  const portraitBase64 =
    typeof avatarsObj?.portraitBase64 === "string" &&
    avatarsObj.portraitBase64.length > 0
      ? avatarsObj.portraitBase64
      : undefined;
  const profileBase64 =
    typeof avatarsObj?.profileBase64 === "string" &&
    avatarsObj.profileBase64.length > 0
      ? avatarsObj.profileBase64
      : undefined;

  return {
    fields: validated.data,
    portraitBase64,
    profileBase64,
  };
}

export async function importPersonaPackage(
  bytes: Buffer,
  dir: string = PERSONAS_DIR,
): Promise<PlayerPersona> {
  let rawOrParsed: string | unknown;
  let embeddedPortraitBytes: Buffer | null = null;

  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIG)) {
    const charaPayload = extractCharaPayload(bytes);
    if (!charaPayload) {
      throw new Error(
        "This PNG image does not contain embedded persona card data.",
      );
    }
    const parsedPngPayload = parseCharaJsonPayload(charaPayload);
    if (parsedPngPayload === undefined) {
      throw new Error("File does not contain valid JSON persona metadata.");
    }
    rawOrParsed = parsedPngPayload;
    embeddedPortraitBytes = bytes;
  } else if (isWebpBuffer(bytes)) {
    const { jsonPayload, cleanWebpBytes } = extractWebpPersonaChunk(bytes);
    if (!jsonPayload) {
      throw new Error(
        "This WebP image does not contain embedded persona card data.",
      );
    }
    rawOrParsed = jsonPayload;
    embeddedPortraitBytes = cleanWebpBytes;
  } else {
    rawOrParsed = bytes.toString("utf8");
  }

  const { fields, portraitBase64, profileBase64 } =
    parsePersonaJsonObject(rawOrParsed);

  let record = createPersonaRecord(fields.name, undefined, dir, {
    description: fields.description,
    bodyType: fields.bodyType,
    appearance: fields.appearance,
    initialClothing: fields.initialClothing,
  });

  const decodedPortraitBytes = portraitBase64
    ? Buffer.from(portraitBase64, "base64")
    : null;
  const portraitBytesToSave =
    (embeddedPortraitBytes && embeddedPortraitBytes.length > 0
      ? embeddedPortraitBytes
      : null) ??
    (decodedPortraitBytes && decodedPortraitBytes.length > 0
      ? decodedPortraitBytes
      : null);

  if (portraitBytesToSave) {
    const transcodedPortrait = await transcodeToWebp(
      portraitBytesToSave,
      "webp",
    );
    record =
      savePersonaAvatar(
        record.id,
        "portrait",
        transcodedPortrait.bytes,
        transcodedPortrait.ext,
        dir,
      ) ?? record;
  }

  if (profileBase64) {
    const profileBytes = Buffer.from(profileBase64, "base64");
    if (profileBytes.length > 0) {
      const transcodedProfile = await transcodeToWebp(profileBytes, "webp");
      record =
        savePersonaAvatar(
          record.id,
          "profile",
          transcodedProfile.bytes,
          transcodedProfile.ext,
          dir,
        ) ?? record;
    }
  }

  return record;
}
