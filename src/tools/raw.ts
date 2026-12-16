import { z } from "zod";
import { id } from "../filters.ts";
import { jsonResult } from "../result.ts";
import type { Registry } from "./registry.ts";

const ALLOWED = [
  "/api/2/",
  "/api/advanced-automation/v1/",
  "/api/agent_manager/v2/",
  "/api/alert_manager/v1/",
  "/api/dr/v2/",
  "/api/event_manager/v1/",
  "/api/mdr/v1/",
  "/api/policy_management/v4/",
  "/api/price_sync/v1/",
  "/api/resource_management/v4/",
  "/api/task_manager/v2/",
  "/api/vault_manager/v1/",
];
/** Readable endpoints that hand out sign-in material: sessions, password reset links, registration tokens. */
const BLOCKED = /^\/api\/2\/(idp(\/|$)|accounts\/forgot_link|(.*\/)?registration_tokens(\/|$))/i;

export function checkPath(path: string): string {
  // Encoded or relative segments could make the server see a different path from the one checked here.
  if (!/^\/[A-Za-z0-9._~@:/-]+$/.test(path) || /\/\.{0,2}(\/|$)/.test(path)) {
    throw new Error("path must be a plain absolute path without a query string, for example /api/2/applications");
  }
  if (!ALLOWED.some((prefix) => path.startsWith(prefix))) {
    throw new Error(`path must start with one of: ${ALLOWED.join(", ")}`);
  }
  if (BLOCKED.test(path)) throw new Error("This endpoint returns sign-in material, so it is not available here");
  return path;
}

export function registerRawTools(registry: Registry): void {
  registry.read("acronis_api_get", {
    title: "Read any Acronis API",
    description:
      "Sends a GET request to a documented Acronis API that has no tool of its own, such as reports, locations, " +
      "branding, DR sites or PSA. Prefer the specific tools. Endpoints: https://developer.acronis.com/doc/outbound/apis/",
    input: {
      path: z.string().describe("Path only, for example /api/2/applications"),
      query: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
        .optional()
        .describe("Query parameters. Set limit where the API supports it."),
      customer_tenant_id: id
        .optional()
        .describe("Restrict the access token to this customer. Needed for /api/dr/."),
    },
    run: async (args) =>
      jsonResult(
        await registry.client.get(checkPath(args.path), args.query, { scopeTenantId: args.customer_tenant_id }),
      ),
  });
}
