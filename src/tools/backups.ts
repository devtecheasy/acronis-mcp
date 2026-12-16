import { z } from "zod";
import { cursor, id, ids, limit, since, timestamp } from "../filters.ts";
import { pageResult, toPage } from "../result.ts";
import type { Registry } from "./registry.ts";

const VAULTS = "/api/vault_manager/v1";
const DR = "/api/dr/v2";

const samePage = cursor.describe("next_cursor from the previous page. Keep the other filters the same.");

export function registerBackupTools(registry: Registry): void {
  const { client } = registry;

  registry.read("acronis_list_vaults", {
    title: "List backup storages",
    description: "Lists backup storages (vaults), cloud and local.",
    input: {
      tenant_id: id.optional().describe("Only vaults directly in this tenant, not those beneath it"),
      text: z.string().optional().describe("Text to find in the name, address or host name"),
      hostname: z.string().optional().describe("Host name; * matches any characters"),
      include_stats: z.boolean().default(false).describe("Include sizes and last backup time (slower)"),
      limit: limit(500, 50),
      cursor: samePage,
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(`${VAULTS}/vaults`, {
            tenantId: args.tenant_id,
            query: args.text,
            hostname: args.hostname,
            includeStats: args.include_stats || undefined,
            includeLastBackupTime: args.include_stats || undefined,
            limit: args.limit,
            after: args.cursor,
          }),
        ),
      ),
  });

  registry.read("acronis_list_archives", {
    title: "List backup archives",
    description: "Lists backup archives. An archive is the set of backups that a plan has made of a resource.",
    input: {
      resource_ids: ids.optional(),
      name: z.string().optional().describe("Archive name; * matches any characters"),
      limit: limit(500, 50),
      cursor: samePage,
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(`${VAULTS}/archives`, {
            resourceId: args.resource_ids,
            name: args.name,
            wildcard: args.name?.includes("*") || undefined,
            includeStats: true,
            limit: args.limit,
            after: args.cursor,
          }),
        ),
      ),
  });

  registry.read("acronis_list_backups", {
    title: "List backups",
    description: "Lists individual backups (recovery points), newest first. Sizes are in bytes.",
    input: {
      resource_ids: ids.optional(),
      vault_id: id.optional(),
      created_after: timestamp.optional().describe("ISO 8601, for example 2026-01-31T00:00:00Z"),
      malware_status: z.array(z.enum(["notScanned", "clean", "malware"])).optional(),
      limit: limit(500, 50),
      cursor: samePage,
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(`${VAULTS}/backups`, {
            resourceId: args.resource_ids,
            vaultId: args.vault_id,
            created: since(args.created_after),
            malwareAssessmentStatus: args.malware_status,
            order: "desc(created)",
            limit: args.limit,
            after: args.cursor,
          }),
        ),
      ),
  });

  registry.read("acronis_list_dr_servers", {
    title: "List disaster recovery servers",
    description: "Lists one customer's Disaster Recovery cloud servers, with failover state and any issues.",
    input: {
      customer_tenant_id: id,
      type: z.enum(["PRIMARY", "RECOVERY"]).optional(),
      limit: limit(50, 25),
      cursor,
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(
            `${DR}/servers`,
            args.cursor ? { after: args.cursor } : { type: args.type, limit: args.limit },
            { scopeTenantId: args.customer_tenant_id },
          ),
        ),
      ),
  });
}
