export class ApiError extends Error {
  readonly status: number;
  readonly rawBody: string;

  constructor(message: string, status: number, rawBody: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.rawBody = rawBody;
  }
}

/**
 * Unwrap a Fastify/API `{ error: string }` JSON response body into a clean
 * human-readable message, falling back to plain text or HTTP status.
 */
export function parseApiErrorMessage(
  text: string,
  status: number,
  fallback?: string,
): string {
  const trimmed = text.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown; message?: unknown };
      if (parsed && typeof parsed === "object") {
        if (typeof parsed.error === "string" && parsed.error.trim()) {
          return parsed.error.trim();
        }
        if (typeof parsed.message === "string" && parsed.message.trim()) {
          return parsed.message.trim();
        }
      }
    } catch {
      // Plain text error body — return as-is.
    }
    return trimmed;
  }
  return fallback || `Request failed: ${status}`;
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const hasBody = init?.body !== undefined && init?.body !== null;
  const response = await fetch(url, {
    ...init,
    headers: {
      // Only declare JSON when sending a body (Fastify rejects empty body with JSON header)
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    const message = parseApiErrorMessage(text, response.status);
    throw new ApiError(message, response.status, text);
  }

  return (text ? JSON.parse(text) : undefined) as T;
}
