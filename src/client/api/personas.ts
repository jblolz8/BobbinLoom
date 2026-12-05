import type { ExportFormat } from "../../schemas";
import { parseApiErrorMessage, request } from "./client";
import {
  downloadBlob,
  parseContentDispositionFilename,
  sanitizeFilenameSlug,
} from "../utils/download";

export type Persona = {
  id: string;
  name: string;
  description: string;
  bodyType: string;
  appearance: string;
  initialClothing: Array<{ slot: string; name: string; state?: string }>;
  isDefault: boolean;
  customPortrait?: string;
  profileImage?: string;
  avatarUpdatedAt?: number;
};

export type PersonaUpdate = Partial<
  Pick<
    Persona,
    "name" | "description" | "bodyType" | "appearance" | "initialClothing"
  >
>;

export function listPersonas(): Promise<Persona[]> {
  return request<Persona[]>("/api/personas");
}

export function getPersona(id: string): Promise<Persona> {
  return request<Persona>(`/api/personas/${id}`);
}

export type PersonaCreateOptions = Omit<PersonaUpdate, "name"> & {
  cloneFromId?: string;
  isDefault?: boolean;
};

export function createPersona(
  name: string,
  cloneFromIdOrOptions?: string | PersonaCreateOptions,
): Promise<Persona> {
  const payload: Record<string, unknown> = { name };
  if (typeof cloneFromIdOrOptions === "string") {
    payload.cloneFromId = cloneFromIdOrOptions;
  } else if (cloneFromIdOrOptions) {
    Object.assign(payload, cloneFromIdOrOptions);
  }
  return request<Persona>("/api/personas", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updatePersona(
  id: string,
  updates: PersonaUpdate,
): Promise<Persona> {
  return request<Persona>(`/api/personas/${id}`, {
    method: "PUT",
    body: JSON.stringify(updates),
  });
}

export function deletePersona(id: string): Promise<void> {
  return request<void>(`/api/personas/${id}`, { method: "DELETE" });
}

export function setDefaultPersona(id: string): Promise<Persona> {
  return request<Persona>(`/api/personas/${id}/set-default`, {
    method: "POST",
  });
}

export function uploadPersonaAvatar(
  id: string,
  type: "portrait" | "profile",
  dataBase64: string,
  fileName?: string,
): Promise<{ record: Persona }> {
  return request<{ record: Persona }>(`/api/personas/${id}/avatar`, {
    method: "POST",
    body: JSON.stringify({ type, dataBase64, fileName }),
  });
}

export function deletePersonaPortraitAvatar(
  id: string,
): Promise<{ record: Persona }> {
  return request<{ record: Persona }>(`/api/personas/${id}/avatar/portrait`, {
    method: "DELETE",
  });
}

export function deletePersonaProfileAvatar(
  id: string,
): Promise<{ record: Persona }> {
  return request<{ record: Persona }>(`/api/personas/${id}/avatar/profile`, {
    method: "DELETE",
  });
}

export function getPersonaAvatarUrl(
  id: string,
  type: "portrait" | "profile" = "portrait",
  updatedAt?: number,
): string {
  const query = new URLSearchParams();
  if (type !== "portrait") query.set("type", type);
  if (updatedAt) query.set("t", String(updatedAt));
  const qs = query.toString();
  return `/api/personas/${id}/avatar${qs ? `?${qs}` : ""}`;
}

export async function downloadPersonaExport(
  id: string,
  name: string,
  format: ExportFormat,
): Promise<void> {
  const res = await fetch(
    `/api/personas/${encodeURIComponent(id)}/export?format=${encodeURIComponent(format)}`,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      parseApiErrorMessage(text, res.status, "Failed to export persona."),
    );
  }
  const actualFormat = (res.headers.get("X-Export-Format") ||
    format) as ExportFormat;
  const fallbackSlug = sanitizeFilenameSlug(name, "persona");
  const filename = parseContentDispositionFilename(
    res.headers.get("Content-Disposition"),
    `${fallbackSlug}.persona.${actualFormat}`,
  );

  const blob = await res.blob();
  downloadBlob(blob, filename);
}

export function importPersonaData(
  dataBase64: string,
  fileName?: string,
): Promise<{ record: Persona }> {
  return request<{ record: Persona }>("/api/personas/import", {
    method: "POST",
    body: JSON.stringify({ dataBase64, fileName }),
  });
}
