import { z } from "zod";
import { anyOf, cursor, id, ids, limit, since, timestamp } from "../filters.ts";
import { jsonResult, pageResult, toPage } from "../result.ts";
import type { Registry } from "./registry.ts";

const API = "/api/mdr/v1";
const states = z.enum(["NOT_STARTED", "INVESTIGATING", "TRIAGED", "FALSE_POSITIVE", "CLOSED"]);
const severities = z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);

export function registerEdrTools(registry: Registry): void {
  const { client } = registry;

  registry.read("acronis_list_incidents", {
    title: "List security incidents",
    description:
      "Lists EDR security incidents. Give customer_ids, or partner_id for all customers beneath a partner; " +
      "with neither, it uses the API client's own tenant as the partner.",
    input: {
      customer_ids: ids.optional(),
      partner_id: id.optional(),
      state: z.array(states).min(1).optional(),
      severity: z.array(severities).min(1).optional(),
      mitigated: z.boolean().optional(),
      created_after: timestamp.optional().describe("ISO 8601, for example 2026-01-31T00:00:00Z"),
      limit: limit(1000, 50),
      cursor: cursor.describe("next_cursor from the previous page. The other filters must stay exactly the same."),
    },
    run: async (args) => {
      if (args.customer_ids && args.partner_id) throw new Error("Give customer_ids or partner_id, not both");
      const customers =
        anyOf(args.customer_ids) ?? `descendants(${args.partner_id ?? (await partnerTenantId())})`;
      return pageResult(
        toPage(
          await client.get(`${API}/incidents`, {
            customer_id: customers,
            state: anyOf(args.state),
            severity: anyOf(args.severity),
            is_mitigated: args.mitigated,
            created_at: since(args.created_after),
            with_multi_workload: true,
            limit: args.limit,
            cursor: args.cursor,
          }),
        ),
      );
    },
  });

  registry.read("acronis_get_incident", {
    title: "Get security incident",
    description: "Gets one EDR incident with its detections, activities and available response actions.",
    input: { incident_id: id, customer_id: id.describe("The incident's customer_id") },
    run: async (args) =>
      jsonResult(
        await client.get(`${API}/incidents/${args.incident_id}`, {
          customer_id: args.customer_id,
          with_incident_actions: true,
        }),
      ),
  });

  registry.write("acronis_update_incident", {
    title: "Update incident investigation",
    description: "Sets an EDR incident's investigation state, comment, priority or linked ticket.",
    input: {
      incident_id: id,
      customer_id: id,
      state: states.optional(),
      comment: z.string().optional(),
      priority: severities.optional(),
      ticket_id: z.string().optional(),
      ticket_subject: z.string().optional(),
    },
    run: async ({ incident_id, customer_id, ...body }) => {
      if (!Object.values(body).some((value) => value !== undefined)) throw new Error("No changes were given");
      const reply = await client.request("POST", `${API}/incidents/${incident_id}/investigation_state`, {
        query: { customer_id },
        body,
      });
      return jsonResult(reply ?? "Incident updated.");
    },
  });

  registry.write("acronis_respond_to_incident", {
    title: "Respond to incident on device",
    description:
      "Acts on the device in an EDR incident: isolates it from the network, ends isolation, restarts it or shuts it " +
      "down. This interrupts whoever is using the device. Confirm the device with the user first.",
    destructive: true,
    input: {
      incident_id: id,
      customer_id: id,
      action: z.enum(["WORKLOAD_ISOLATE", "WORKLOAD_DEISOLATE", "WORKLOAD_RESTART", "WORKLOAD_SHUTDOWN"]),
      workload_id: id.optional().describe("Required when the incident involves several devices"),
      restart_delay_minutes: z.number().int().min(0).max(60).default(0).describe("Used only by WORKLOAD_RESTART"),
      comment: z.string().optional(),
    },
    run: async (args) =>
      jsonResult(
        await client.request("POST", `${API}/incidents/${args.incident_id}/response_action`, {
          query: {
            customer_id: args.customer_id,
            action: args.action,
            workload_id: args.workload_id,
            delay: args.action === "WORKLOAD_RESTART" ? args.restart_delay_minutes : undefined,
            comment: args.comment,
          },
        }),
      ),
  });

  async function partnerTenantId(): Promise<string> {
    const tenantId = await client.ownTenantId();
    const { kind } = (await client.get(`/api/2/tenants/${tenantId}`)) as { kind?: string };
    if (kind === "customer" || kind === "unit") {
      throw new Error(`This API client belongs to a ${kind}, not a partner. Give customer_ids (its tenant is ${tenantId}).`);
    }
    return tenantId;
  }
}
