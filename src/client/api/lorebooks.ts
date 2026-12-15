import type { LorebookFile, LorebookSummary } from "../../schemas";
import { request } from "./client";

const lorebooksUpdatedListeners = new Set<() => void>();

export function onLorebooksUpdated(listener: () => void): () => void {
  lorebooksUpdatedListeners.add(listener);
  return () => {
    lorebooksUpdatedListeners.delete(listener);
  };
}

export function notifyLorebooksUpdated() {
  for (const listener of lorebooksUpdatedListeners) {
    try {
      listener();
    } catch {
      /* isolate observer errors from API callers */
    }
  }
}

export function listLorebooks(): Promise<LorebookSummary[]> {
  return request<LorebookSummary[]>("/api/lorebooks");
}

export function getLorebook(id: string): Promise<LorebookFile> {
  return request<LorebookFile>(`/api/lorebooks/${id}`);
}

export async function createLorebook(
  name: string,
  data?: Partial<LorebookFile>,
): Promise<LorebookFile & { id?: string }> {
  const res = await request<LorebookFile & { id?: string }>("/api/lorebooks", {
    method: "POST",
    body: JSON.stringify(data ? { name, data } : { name }),
  });
  notifyLorebooksUpdated();
  return res;
}

export async function saveLorebook(
  id: string,
  data: LorebookFile,
): Promise<LorebookFile> {
  const res = await request<LorebookFile>(`/api/lorebooks/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
  notifyLorebooksUpdated();
  return res;
}

export async function deleteLorebook(id: string): Promise<void> {
  await request<void>(`/api/lorebooks/${id}`, { method: "DELETE" });
  notifyLorebooksUpdated();
}

export async function importLorebook(
  filename: string,
  contents: unknown,
): Promise<LorebookFile> {
  const res = await request<LorebookFile>("/api/lorebooks/import", {
    method: "POST",
    body: JSON.stringify({ filename, contents }),
  });
  notifyLorebooksUpdated();
  return res;
}
