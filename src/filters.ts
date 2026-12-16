import { z } from "zod";

/**
 * IDs are placed in URL paths and in Acronis filter expressions such as or(a,b), so anything that could
 * change the meaning of either is rejected.
 */
export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._@-]{0,199}$/, "Not a valid Acronis ID");
export const ids = z.array(id).min(1).max(100);
export const timestamp = z.iso.datetime({ offset: true });

export const limit = (max: number, fallback: number) =>
  z.number().int().min(1).max(max).default(fallback).describe(`Items per page (1-${max})`);
export const cursor = z.string().min(1).optional().describe("next_cursor from the previous page");

/** One value as is, several as or(a,b). */
export function anyOf(values: readonly string[] | undefined): string | undefined {
  if (!values?.length) return undefined;
  return values.length === 1 ? values[0] : `or(${values.join(",")})`;
}

export function since(value: string | undefined): string | undefined {
  return value && `ge(${new Date(value).toISOString()})`;
}

/** The alert API takes Unix nanoseconds. */
export function sinceNanos(value: string | undefined): string | undefined {
  return value && `ge(${BigInt(Date.parse(value)) * 1_000_000n})`;
}
