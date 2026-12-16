import { setTimeout as sleep } from "node:timers/promises";
import type { Config } from "./config.ts";

export type QueryValue = string | number | boolean | readonly (string | number)[] | undefined;
export type Query = Record<string, QueryValue>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** Use a token restricted to this customer tenant (required by the Disaster Recovery API). */
  scopeTenantId?: string;
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

const REQUEST_TIMEOUT_MS = 60_000;
/** Refresh tokens this long before they expire. */
const TOKEN_MARGIN_MS = 60_000;
const MAX_RETRIES = 2;
const MAX_RETRY_DELAY_MS = 30_000;

export class AcronisApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "AcronisApiError";
    this.status = status;
  }
}

interface Token {
  value: string;
  expiresAt: number;
}

export interface ClientDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
}

export class AcronisClient {
  readonly #config: Config;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<unknown>;
  /** Keyed by scope tenant ID; "" is the API client's own token. Holds promises so parallel calls share one request. */
  readonly #tokens = new Map<string, Promise<Token>>();
  #ownClient: Promise<Record<string, unknown>> | undefined;

  constructor(config: Config, deps: ClientDeps = {}) {
    this.#config = config;
    this.#fetch = deps.fetch ?? fetch;
    this.#sleep = deps.sleep ?? ((ms) => sleep(ms));
  }

  get(path: string, query?: Query, options: Omit<RequestOptions, "query" | "body"> = {}): Promise<unknown> {
    return this.request("GET", path, { ...options, query });
  }

  async request(method: Method, path: string, options: RequestOptions = {}): Promise<unknown> {
    const url = this.#url(path, options.query);
    const scope = options.scopeTenantId ?? "";
    const hasBody = options.body !== undefined;
    let refreshedToken = false;

    for (let attempt = 0; ; attempt++) {
      const token = await this.#token(scope);
      let response: Response;
      try {
        response = await this.#send(url, {
          method,
          headers: {
            Authorization: `Bearer ${token.value}`,
            Accept: "application/json",
            ...(hasBody ? { "Content-Type": "application/json" } : {}),
          },
          body: hasBody ? JSON.stringify(options.body) : undefined,
        });
      } catch (error) {
        // A write may have been applied even though the reply was lost, so only reads are retried.
        if (method === "GET" && attempt < MAX_RETRIES) {
          await this.#sleep(1000 * (attempt + 1));
          continue;
        }
        const note = method === "GET" ? "" : " The change may or may not have been applied; check before retrying.";
        throw new Error(`Could not complete ${method} ${path}: ${describe(error)}.${note}`);
      }

      if (response.status === 401 && !refreshedToken) {
        await response.body?.cancel();
        refreshedToken = true;
        this.#tokens.delete(scope);
        if (scope) this.#tokens.delete("");
        continue;
      }
      // 429 means the request was rejected, so it is safe to repeat for any method.
      const retryable = response.status === 429 || (method === "GET" && response.status >= 500);
      if (retryable && attempt < MAX_RETRIES) {
        await response.body?.cancel();
        await this.#sleep(retryDelay(response, attempt));
        continue;
      }
      return readResponse(method, path, response);
    }
  }

  /** The API client's own registration record. */
  ownClient(): Promise<Record<string, unknown>> {
    this.#ownClient ??= this.get(`/api/2/clients/${encodeURIComponent(this.#config.clientId)}`).then(
      (value) => value as Record<string, unknown>,
      (error: unknown) => {
        this.#ownClient = undefined;
        throw error;
      },
    );
    return this.#ownClient;
  }

  /** The tenant in which the API client was created; the root of everything it can see. */
  async ownTenantId(): Promise<string> {
    const { tenant_id: tenantId } = await this.ownClient();
    if (typeof tenantId !== "string") throw new Error("Acronis did not return a tenant ID for this API client");
    return tenantId;
  }

  #url(path: string, query: Query = {}): URL {
    const url = new URL(path, this.#config.baseUrl);
    if (url.origin !== this.#config.baseUrl) throw new Error("Request path must stay on the configured Acronis host");
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(item));
    }
    return url;
  }

  #send(url: URL, init: RequestInit): Promise<Response> {
    return this.#fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  }

  async #token(scope: string): Promise<Token> {
    const cached = this.#tokens.get(scope);
    if (cached) {
      const token = await cached;
      if (token.expiresAt - TOKEN_MARGIN_MS > Date.now()) return token;
      // Another caller may already have replaced the expired entry.
      if (this.#tokens.get(scope) !== cached) return this.#token(scope);
    }
    const pending = this.#issueToken(scope);
    this.#tokens.set(scope, pending);
    pending.catch(() => {
      if (this.#tokens.get(scope) === pending) this.#tokens.delete(scope);
    });
    return pending;
  }

  async #issueToken(scope: string): Promise<Token> {
    let authorization: string;
    let form: Record<string, string>;
    if (scope) {
      const base = await this.#token("");
      authorization = `Bearer ${base.value}`;
      form = {
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: base.value,
        scope: `urn:acronis.com:tenant-id:${scope}`,
      };
    } else {
      const credentials = `${this.#config.clientId}:${this.#config.clientSecret}`;
      authorization = `Basic ${Buffer.from(credentials).toString("base64")}`;
      form = { grant_type: "client_credentials" };
    }

    const path = "/api/2/idp/token";
    let response: Response;
    try {
      response = await this.#send(this.#url(path), {
        method: "POST",
        headers: { Authorization: authorization, Accept: "application/json" },
        body: new URLSearchParams(form),
      });
    } catch (error) {
      throw new Error(`Could not reach Acronis to sign in: ${describe(error)}. Check ACRONIS_BASE_URL.`);
    }
    if (!scope && (response.status === 400 || response.status === 401)) {
      await response.body?.cancel();
      throw new AcronisApiError(
        response.status,
        "Acronis rejected the API client credentials. Check ACRONIS_CLIENT_ID and ACRONIS_CLIENT_SECRET, " +
          "and that ACRONIS_BASE_URL is the data center where the API client was created.",
      );
    }
    const data = (await readResponse("POST", path, response)) as { access_token?: unknown; expires_on?: unknown };
    if (typeof data?.access_token !== "string") throw new Error("Acronis did not return an access token");
    return {
      value: data.access_token,
      // expires_on is in Unix seconds. Documented lifetime is two hours; assume less if it is missing.
      expiresAt: typeof data.expires_on === "number" ? data.expires_on * 1000 : Date.now() + 30 * 60_000,
    };
  }
}

async function readResponse(method: string, path: string, response: Response): Promise<unknown> {
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new AcronisApiError(
      response.status,
      `${method} ${path} was redirected instead of answered. Check that ACRONIS_BASE_URL is your account's data center URL.`,
    );
  }

  const type = response.headers.get("content-type") ?? "";
  if (response.ok && type && !/json|^text\//i.test(type)) {
    await response.body?.cancel();
    throw new Error(`${method} ${path} returned ${type}, which this server cannot display`);
  }

  const text = await response.text();
  if (!response.ok) throw new AcronisApiError(response.status, errorMessage(method, path, response.status, text));
  if (!text) return null;
  return /json/i.test(type) || /^\s*[[{]/.test(text) ? parseJson(text) : text;
}

/** Parses JSON, keeping 64-bit IDs (used by the task API) as exact strings instead of rounded numbers. */
export function parseJson(text: string): unknown {
  const reviver = (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value) && context?.source
      ? context.source
      : value;
  return JSON.parse(text, reviver as (key: string, value: unknown) => unknown);
}

const STATUS_HINTS: Record<number, string> = {
  401: "The access token was not accepted.",
  403: "The API client has no right to do this. Its role, or the tenant's access settings, may not allow it.",
  404: "Not found, or not visible to this API client.",
  409: "Conflict: the object already exists or was changed by someone else. Read it again before retrying.",
  429: "Acronis is limiting the request rate. Wait before trying again.",
};

function errorMessage(method: string, path: string, status: number, text: string): string {
  let detail = "";
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const error = (parsed.error && typeof parsed.error === "object" ? parsed.error : parsed) as Record<string, unknown>;
    const info = (error.details as Record<string, unknown> | undefined)?.info;
    const parts = [error.code, error.message ?? parsed.error_description ?? parsed.message, info];
    detail = parts.filter((part) => typeof part === "string" || typeof part === "number").join(": ");
    if (!detail) detail = JSON.stringify(parsed);
  } catch {
    if (!/^\s*</.test(text)) detail = text;
  }
  const hint = STATUS_HINTS[status];
  return [`${method} ${path} failed with HTTP ${status}.`, hint, detail.slice(0, 1000)].filter(Boolean).join(" ");
}

function retryDelay(response: Response, attempt: number): number {
  const seconds = Number(response.headers.get("retry-after"));
  const delay = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000 * (attempt + 1);
  return Math.min(delay, MAX_RETRY_DELAY_MS);
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === "TimeoutError") return `no reply within ${REQUEST_TIMEOUT_MS / 1000} seconds`;
  return error.cause instanceof Error ? error.cause.message : error.message;
}
