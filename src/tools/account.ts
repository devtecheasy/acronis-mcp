import { z } from "zod";
import { AcronisApiError } from "../client.ts";
import { cursor, id, ids, limit } from "../filters.ts";
import { jsonResult, pageResult, toPage } from "../result.ts";
import type { Registry } from "./registry.ts";

const API = "/api/2";
const DEFAULT_TENANT = "Defaults to the tenant the API client belongs to.";

const contact = z
  .object({
    email: z.email().optional(),
    firstname: z.string().optional(),
    lastname: z.string().optional(),
    phone: z.string().optional(),
    address1: z.string().optional(),
    address2: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    zipcode: z.string().optional(),
    country: z.string().optional(),
  })
  .describe("Contact details");

export function registerAccountTools(registry: Registry): void {
  const { client } = registry;

  registry.read("acronis_whoami", {
    title: "Show API client",
    description: "Shows which API client this server signs in as and its tenant. Use it to check the connection.",
    input: {},
    run: async () => {
      const own = await client.ownClient();
      const tenant = await client.get(`${API}/tenants/${await client.ownTenantId()}`);
      return jsonResult({ client_id: own.client_id, client: own.data, status: own.status, tenant });
    },
  });

  registry.read("acronis_search", {
    title: "Search tenants and users",
    description:
      "Finds tenants (by name or contact) and users (by login, email or name). " +
      "Start here to turn a customer's or person's name into an ID.",
    input: {
      text: z.string().trim().min(3).describe("Text to find, at least 3 characters"),
      tenant_id: id.optional().describe(`Tenant to search beneath. ${DEFAULT_TENANT}`),
      limit: limit(100, 20),
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(`${API}/search`, {
            tenant: args.tenant_id ?? (await client.ownTenantId()),
            text: args.text,
            limit: args.limit,
          }),
        ),
      ),
  });

  registry.read("acronis_list_tenants", {
    title: "List tenants",
    description:
      "Lists the tenants (partners, folders, customers, units) directly beneath a tenant, or its whole subtree.",
    input: {
      parent_id: id.optional().describe(DEFAULT_TENANT),
      recursive: z.boolean().default(false).describe("Include the parent itself and every level beneath it"),
      detail: z.enum(["basic", "full"]).default("basic"),
      limit: limit(1000, 100),
      cursor,
    },
    run: async (args) => {
      // The cursor already carries the filters, and the API expects it on its own.
      if (args.cursor) return pageResult(toPage(await client.get(`${API}/tenants`, { after: args.cursor })));
      const parent = args.parent_id ?? (await client.ownTenantId());
      return pageResult(
        toPage(
          await client.get(`${API}/tenants`, {
            [args.recursive ? "subtree_root_id" : "parent_id"]: parent,
            lod: args.detail,
            limit: args.limit,
          }),
        ),
      );
    },
  });

  registry.read("acronis_get_tenant", {
    title: "Get tenant",
    description: "Gets one tenant's full record, including contact, status and place in the hierarchy.",
    input: { tenant_id: id },
    run: async (args) => jsonResult(await client.get(`${API}/tenants/${args.tenant_id}`, { embed_path: true })),
  });

  registry.read("acronis_get_usage", {
    title: "Get service usage",
    description:
      "Gets current usage and quotas (storage, workloads and so on) for one or more tenants. " +
      "Check measurement_unit: storage is in bytes.",
    input: {
      tenant_ids: ids,
      usage_names: z.array(id).optional().describe("Only these usages, for example storage, workstations, servers, vms"),
      editions: z.array(id).optional(),
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(`${API}/tenants/usages`, {
            tenants: args.tenant_ids.join(","),
            usage_names: args.usage_names?.join(","),
            editions: args.editions?.join(","),
          }),
        ),
      ),
  });

  registry.read("acronis_list_offering_items", {
    title: "List offering items and quotas",
    description:
      "Lists a tenant's offering items (billable services and features) with their status and quotas. " +
      "A quota value of null means unlimited.",
    input: {
      tenant_id: id,
      enabled_only: z.boolean().default(true),
      type: z.enum(["count", "feature", "infra"]).optional(),
      edition: z.string().default("*").describe('Edition name, or "*" for all editions'),
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(`${API}/tenants/${args.tenant_id}/offering_items`, {
            edition: args.edition,
            type: args.type,
            status: args.enabled_only ? 1 : undefined,
          }),
        ),
      ),
  });

  registry.read("acronis_list_users", {
    title: "List users",
    description: "Lists the user accounts in a tenant, optionally including every tenant beneath it.",
    input: {
      tenant_id: id.optional().describe(DEFAULT_TENANT),
      recursive: z.boolean().default(false).describe("Include users of all tenants beneath it"),
      limit: limit(100, 50),
      cursor: cursor.describe("next_cursor from the previous page. Keep recursive and tenant_id the same."),
    },
    run: async (args) => {
      if (args.recursive) {
        const query = args.cursor
          ? { after: args.cursor }
          : { subtree_root_tenant_id: args.tenant_id ?? (await client.ownTenantId()), limit: args.limit };
        return pageResult(toPage(await client.get(`${API}/users`, query)));
      }
      // A single tenant's users come back as bare IDs, so look up one page of them. The cursor is an offset.
      const offset = Number(args.cursor ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("That cursor is not from this listing");
      const tenant = args.tenant_id ?? (await client.ownTenantId());
      const all = toPage(await client.get(`${API}/tenants/${tenant}/users`)).items;
      const wanted = all.slice(offset, offset + args.limit);
      const items = wanted.length ? toPage(await client.get(`${API}/users`, { uuids: wanted.join(",") })).items : [];
      const end = offset + wanted.length;
      return pageResult({ items, total: all.length, ...(end < all.length ? { next_cursor: String(end) } : {}) });
    },
  });

  registry.read("acronis_get_user", {
    title: "Get user",
    description: "Gets one user account with its roles (access policies) and MFA status.",
    input: { user_id: id },
    run: async (args) => {
      const [user, policies] = await Promise.all([
        client.get(`${API}/users/${args.user_id}`),
        client.get(`${API}/users/${args.user_id}/access_policies`),
      ]);
      return jsonResult({ user, access_policies: toPage(policies).items });
    },
  });

  registry.write("acronis_create_tenant", {
    title: "Create tenant",
    description:
      "Creates a tenant. New customer tenants start in trial mode, and no services are enabled on them by this call.",
    input: {
      name: z.string().trim().min(1),
      kind: z.enum(["partner", "folder", "customer", "unit"]),
      parent_id: id,
      contact: contact.optional(),
      language: z.string().optional().describe("Language code, for example en"),
      internal_tag: z.string().optional().describe("Your own reference for the tenant"),
    },
    run: async (args) => jsonResult(await client.request("POST", `${API}/tenants`, { body: args })),
  });

  registry.write("acronis_update_tenant", {
    title: "Update tenant",
    description:
      "Changes a tenant's name, contact, language or tag, or enables or disables it. " +
      "Disabling a tenant stops its services and blocks its users. Only the given fields change.",
    destructive: true,
    input: {
      tenant_id: id,
      name: z.string().trim().min(1).optional(),
      contact: contact.optional(),
      language: z.string().optional(),
      internal_tag: z.string().optional(),
      enabled: z.boolean().optional(),
    },
    run: async ({ tenant_id, ...changes }) => jsonResult(await update(`${API}/tenants/${tenant_id}`, changes)),
  });

  registry.write("acronis_create_user", {
    title: "Create user",
    description:
      "Creates a user account. It has no roles and is not activated: send the activation email separately, " +
      "and assign roles in the Management Portal.",
    input: {
      tenant_id: id,
      login: z.string().trim().min(3),
      contact: contact.extend({ email: z.email() }),
      language: z.string().optional(),
    },
    run: async (args) => {
      try {
        await client.get(`${API}/users/check_login`, { username: args.login });
      } catch (error) {
        if (error instanceof AcronisApiError && error.status === 409) {
          throw new Error(`The login "${args.login}" is already taken`);
        }
        throw error;
      }
      return jsonResult(await client.request("POST", `${API}/users`, { body: args }));
    },
  });

  registry.write("acronis_set_user_enabled", {
    title: "Enable or disable user",
    description: "Enables or disables a user account. A disabled user cannot sign in.",
    destructive: true,
    input: { user_id: id, enabled: z.boolean() },
    run: async (args) => jsonResult(await update(`${API}/users/${args.user_id}`, { enabled: args.enabled })),
  });

  registry.write("acronis_send_activation_email", {
    title: "Send activation email",
    description: "Emails a user the link to activate their account and set a password.",
    input: { user_id: id },
    run: async (args) => {
      await client.request("POST", `${API}/users/${args.user_id}/send-activation-email`);
      return jsonResult("Activation email sent.");
    },
  });

  /** Updates must quote the record's current version, which lets Acronis reject conflicting edits. */
  async function update(path: string, changes: Record<string, unknown>): Promise<unknown> {
    if (!Object.values(changes).some((value) => value !== undefined)) throw new Error("No changes were given");
    const { version } = (await client.get(path)) as { version: number };
    return client.request("PUT", path, { body: { ...changes, version } });
  }
}
