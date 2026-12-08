/**
 * Small HTTP helpers shared by all route modules: JSON responses, typed HTTP errors
 * and safe JSON body parsing. Errors are always rendered as `{error: string}`.
 */

/** Error carrying an HTTP status; thrown by handlers/stores and rendered by the router. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function errorResponse(status: number, message: string): Response {
  return json({ error: message }, status);
}

/** Shared body checks: JSON content type, valid JSON, object shape. */
function parseJsonObject(raw: string, type: string | null): Record<string, unknown> {
  // Requiring application/json forces a CORS preflight for cross-site callers (text/plain would not).
  // A body-less request may omit the header, but one that declares another type is refused.
  if ((raw.trim() || type) && !/^application\/json\b/i.test(type ?? "")) {
    throw new HttpError(415, "Content-Type must be application/json");
  }
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Request body is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

/** Parses a JSON object body; rejects non-objects and malformed JSON with 400. */
export async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  return parseJsonObject(await req.text(), req.headers.get("content-type"));
}

/**
 * Like readJsonObject, but answers 413 once the body exceeds maxBytes. The body is always read to
 * the end (chunks past the cap are discarded, not retained): returning early would leave unread
 * bytes on the keep-alive connection and stall the next request. Bun's own maxRequestBodySize and
 * idle timeout bound how much a client can send.
 */
export async function readJsonObjectCapped(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let over = false;
  if (reader) {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      total += r.value.byteLength;
      if (total > maxBytes) over = true;
      else chunks.push(r.value);
    }
  }
  if (over) throw new HttpError(413, `Request body is larger than ${Math.floor(maxBytes / (1024 * 1024))} MB`);
  return parseJsonObject(Buffer.concat(chunks).toString("utf8"), req.headers.get("content-type"));
}

/** Reads a required, trimmed, non-empty name (projects/tasks). */
export function requireName(body: Record<string, unknown>, field = "name"): string {
  const value = body[field];
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `'${field}' must be a non-empty string`);
  const trimmed = value.trim();
  if (trimmed.length > 200) throw new HttpError(400, `'${field}' must be at most 200 characters`);
  return trimmed;
}

/** Narrowing helper for unknown JSON values. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Provider file location without the query string, which carries the signed access credentials. */
export function originOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return undefined;
  }
}
