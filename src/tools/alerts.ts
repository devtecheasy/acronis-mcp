import { z } from "zod";
import { anyOf, cursor, id, ids, limit, sinceNanos, timestamp } from "../filters.ts";
import { jsonResult, pageResult, toPage } from "../result.ts";
import type { Registry } from "./registry.ts";

const API = "/api/alert_manager/v1";

export function registerAlertTools(registry: Registry): void {
  const { client } = registry;

  registry.read("acronis_list_alerts", {
    title: "List alerts",
    description: "Lists alerts (failed backups, offline agents, malware and so on), newest first. Active alerts only by default.",
    input: {
      tenant_ids: ids.optional().describe("Tenant UUIDs. Defaults to everything the API client can see."),
      severity: z.array(z.enum(["ok", "information", "warning", "error", "critical"])).min(1).optional(),
      category: z.array(z.string()).optional().describe("Alert categories, for example Backup"),
      type: z.array(z.string()).optional().describe("Alert types, as they appear in the type field"),
      text: z.string().optional().describe("Text to find in the plan or device name"),
      resource_ids: ids.optional(),
      created_after: timestamp.optional().describe("ISO 8601, for example 2026-01-31T00:00:00Z"),
      include_dismissed: z.boolean().default(false),
      limit: limit(500, 50),
      cursor: cursor.describe("next_cursor from the previous page. Keep the other filters the same."),
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(`${API}/alerts`, {
            tenant: anyOf(args.tenant_ids),
            severity: anyOf(args.severity),
            category: args.category,
            type: args.type,
            query: args.text,
            resourceId: anyOf(args.resource_ids),
            created_at: sinceNanos(args.created_after),
            show_deleted: args.include_dismissed || undefined,
            order: "desc(created_at)",
            limit: args.limit,
            after: args.cursor,
          }),
        ),
      ),
  });

  registry.read("acronis_get_alert", {
    title: "Get alert",
    description: "Gets one alert in full, including dismissed ones.",
    input: { alert_id: id },
    run: async (args) => jsonResult(await client.get(`${API}/alerts/${args.alert_id}`, { show_deleted: true })),
  });

  registry.read("acronis_count_alerts", {
    title: "Count alerts",
    description: "Counts active alerts, grouped. Cheaper than listing them when only totals are needed.",
    input: {
      group_by: z.enum(["severity", "type", "category"]).default("severity"),
      per_tenant: z.boolean().default(false).describe("Also break the counts down by tenant"),
    },
    run: async (args) =>
      jsonResult(
        await client.get(`${API}/count`, {
          embed_severities: args.group_by === "severity" || undefined,
          embed_types: args.group_by === "type" || undefined,
          embed_categories: args.group_by === "category" || undefined,
          embed_tenants: args.per_tenant || undefined,
        }),
      ),
  });

  registry.write("acronis_dismiss_alert", {
    title: "Dismiss alert",
    description: "Dismisses one alert. This does not fix its cause.",
    destructive: true,
    input: { alert_id: id },
    run: async (args) => {
      await client.request("DELETE", `${API}/alerts/${args.alert_id}`);
      return jsonResult("Alert dismissed.");
    },
  });
}
