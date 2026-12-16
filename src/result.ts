import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** Keeps one reply from filling the model's context. */
export const MAX_RESULT_CHARS = 60_000;

const SECRET_KEY = /^(.*_)?(password|secret|access_token|refresh_token|id_token|registration_access_token)$/i;

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SECRET_KEY.test(key) && typeof item === "string" && item ? "[redacted]" : redact(item),
    ]),
  );
}

export interface Page {
  items: unknown[];
  total?: number;
  next_cursor?: string;
  note?: string;
}

/** Acronis APIs return cursors in three different places; this gives every list tool the same shape. */
export function toPage(response: unknown): Page {
  const data = (response ?? {}) as {
    items?: unknown;
    cursor?: unknown;
    cursors?: Cursors;
    paging?: { cursors?: Cursors; total_count?: unknown };
  };
  const cursors = data.paging?.cursors ?? data.cursors;
  const next = cursors?.after ?? data.cursor;
  const total = cursors?.total ?? data.paging?.total_count;
  return {
    items: Array.isArray(data.items) ? data.items : [],
    ...(typeof total === "number" ? { total } : {}),
    ...(typeof next === "string" && next ? { next_cursor: next } : {}),
  };
}

interface Cursors {
  after?: unknown;
  total?: unknown;
}

export function pageResult(page: Page): CallToolResult {
  const clean = redact(page) as Page;
  if (JSON.stringify(clean, null, 1).length <= MAX_RESULT_CHARS) return jsonResult(clean);

  // Drop whole items so that the reply stays valid JSON.
  const kept: unknown[] = [];
  let size = 1000;
  for (const item of clean.items) {
    size += JSON.stringify(item, null, 1).length * 1.2;
    if (size > MAX_RESULT_CHARS) break;
    kept.push(item);
  }
  if (!kept.length) return jsonResult(clean);
  // The cursor is left out on purpose: following it would silently skip the dropped items.
  return jsonResult({
    items: kept,
    ...(clean.total === undefined ? {} : { total: clean.total }),
    note:
      `Reply too large: only ${kept.length} of the ${clean.items.length} items on this page are shown. ` +
      `Repeat the call with a smaller limit or narrower filters to see the rest.`,
  });
}

export function jsonResult(value: unknown): CallToolResult {
  const text = typeof value === "string" ? value : JSON.stringify(redact(value), null, 1);
  if (text.length <= MAX_RESULT_CHARS) return textResult(text);
  return textResult(
    `${text.slice(0, MAX_RESULT_CHARS)}\n\n[Reply cut: showing the first ${MAX_RESULT_CHARS} of ${text.length} characters]`,
  );
}

function textResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

export function errorResult(error: unknown): CallToolResult {
  return { ...textResult(error instanceof Error ? error.message : String(error)), isError: true };
}
