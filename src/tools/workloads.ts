import { z } from "zod";
import { anyOf, cursor, id, ids, limit, since, timestamp } from "../filters.ts";
import { jsonResult, pageResult, toPage } from "../result.ts";
import type { Registry } from "./registry.ts";

const AGENTS = "/api/agent_manager/v2";
const RESOURCES = "/api/resource_management/v4";
const POLICIES = "/api/policy_management/v4";
const TASKS = "/api/task_manager/v2";

/** Text placed inside like(...); brackets and commas would end the expression. */
const namePart = z.string().min(1).regex(/^[^(),]+$/, "Must not contain brackets or commas");
const samePage = cursor.describe("next_cursor from the previous page. Keep the other filters the same.");

interface Agent {
  id?: string;
  hostname?: string;
  online?: boolean;
  enabled?: boolean;
  platform?: { family?: string; arch?: string; name?: string };
  core_version?: { current?: { release_id?: string; build?: string } };
  registration_date?: string;
  tenant?: unknown;
}

export function registerWorkloadTools(registry: Registry): void {
  const { client } = registry;

  registry.read("acronis_list_agents", {
    title: "List agents",
    description: "Lists installed protection agents in brief: host, online state, OS, version and tenant.",
    input: {
      tenant_id: id.optional().describe("Include only this tenant and those beneath it"),
      hostname_contains: namePart.optional(),
      online: z.boolean().optional(),
      os_family: z.enum(["WINDOWS", "LINUX", "MACOSX", "SOLARIS", "UNKNOWN"]).optional(),
      up_to_date: z.boolean().optional().describe("false lists agents that need an update"),
      limit: limit(500, 100),
      cursor: samePage,
    },
    run: async (args) => {
      const page = toPage(
        await client.get(`${AGENTS}/agents`, {
          tenant_id: args.tenant_id,
          hostname: args.hostname_contains && `like(${args.hostname_contains})`,
          online: args.online,
          os_family: args.os_family,
          up_to_date: args.up_to_date,
          order: "asc(hostname)",
          limit: args.limit,
          after: args.cursor,
        }),
      );
      // Full records carry several kilobytes of component data each; acronis_get_agent returns them.
      page.items = (page.items as Agent[]).map((agent) => ({
        id: agent.id,
        hostname: agent.hostname,
        online: agent.online,
        enabled: agent.enabled,
        os: agent.platform?.family,
        arch: agent.platform?.arch,
        version: agent.core_version?.current,
        registration_date: agent.registration_date,
        tenant: agent.tenant,
      }));
      return pageResult(page);
    },
  });

  registry.read("acronis_get_agent", {
    title: "Get agent",
    description: "Gets one agent in full, including its components and their versions.",
    input: { agent_id: id },
    run: async (args) => jsonResult(await client.get(`${AGENTS}/agents/${args.agent_id}`)),
  });

  registry.read("acronis_list_resources", {
    title: "List protected resources",
    description:
      "Lists workloads known to Acronis: machines, virtual machines, mailboxes, databases and groups of them. " +
      "Resource IDs are used by the protection plan and backup tools.",
    input: {
      tenant_ids: ids.optional(),
      type: z.array(id).max(10).optional().describe("For example resource.machine, resource.virtual_machine.mshyperv"),
      unprotected_only: z.boolean().default(false).describe("Only resources with no protection plan applied"),
      search: z
        .string()
        .optional()
        .describe("Acronis search expression, for example: customerUuid = '<tenant UUID>' AND resourceType = 'machine'"),
      limit: limit(500, 50),
      cursor: samePage,
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(`${RESOURCES}/resources`, {
            tenant_id: anyOf(args.tenant_ids),
            type: anyOf(args.type),
            not_applied_only: args.unprotected_only || undefined,
            search: args.search,
            limit: args.limit,
            after: args.cursor,
          }),
        ),
      ),
  });

  registry.read("acronis_get_resource", {
    title: "Get resource",
    description: "Gets one resource with its attributes, such as OS, memory, addresses and security score.",
    input: { resource_id: id },
    run: async (args) =>
      jsonResult(await client.get(`${RESOURCES}/resources/${args.resource_id}`, { include_attributes: true })),
  });

  registry.read("acronis_list_protection_status", {
    title: "List protection status",
    description:
      "Lists resources with their overall protection status and the last run and last success of each policy. " +
      "Best for 'is this device protected?' and 'when did it last back up?'.",
    input: {
      tenant_ids: ids.optional(),
      resource_ids: ids.optional(),
      type: z.array(id).max(10).optional(),
      limit: limit(500, 50),
      cursor: samePage,
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(`${RESOURCES}/resource_statuses`, {
            tenant_id: anyOf(args.tenant_ids),
            resource_id: anyOf(args.resource_ids),
            type: anyOf(args.type),
            limit: args.limit,
            after: args.cursor,
          }),
        ),
      ),
  });

  registry.read("acronis_list_protection_plans", {
    title: "List protection plans",
    description:
      "Lists protection plans. In each item the policy of type policy.protection.total is the plan itself; " +
      "the rest are its parts (backup, antimalware, patching and so on).",
    input: {
      tenant_ids: ids.optional(),
      applicable_to_resource_id: id.optional().describe("Only plans that could be applied to this resource"),
      include_applied_resources: z.boolean().default(false).describe("Include the resources each plan is applied to"),
      limit: limit(200, 25),
      cursor: samePage,
    },
    run: async (args) => {
      if (args.applicable_to_resource_id && args.include_applied_resources) {
        throw new Error("applicable_to_resource_id and include_applied_resources cannot be combined");
      }
      return pageResult(
        toPage(
          await client.get(`${POLICIES}/policies`, {
            tenant_id: anyOf(args.tenant_ids),
            applicable_to_context_id: args.applicable_to_resource_id,
            include_applied_context: args.include_applied_resources || undefined,
            limit: args.limit,
            after: args.cursor,
          }),
        ),
      );
    },
  });

  registry.read("acronis_get_protection_plan", {
    title: "Get protection plan",
    description: "Gets one protection plan with all of its settings and the resources it is applied to.",
    input: { plan_id: id },
    run: async (args) =>
      jsonResult(
        await client.get(`${POLICIES}/policies/${args.plan_id}`, {
          full_composite: true,
          include_settings: true,
          include_applied_context: true,
        }),
      ),
  });

  registry.read("acronis_list_plan_runs", {
    title: "List plan run status",
    description: "Lists where plans are applied, with each one's current status, progress, last run and next run.",
    input: {
      plan_ids: ids.optional(),
      resource_ids: ids.optional(),
      tenant_ids: ids.optional(),
      limit: limit(500, 50),
      cursor: samePage,
    },
    run: async (args) =>
      pageResult(
        toPage(
          await client.get(`${POLICIES}/applications`, {
            policy_id: anyOf(args.plan_ids),
            context_id: anyOf(args.resource_ids),
            tenant_id: anyOf(args.tenant_ids),
            limit: args.limit,
            after: args.cursor,
          }),
        ),
      ),
  });

  const taskFilters = {
    state: z.array(z.enum(["enqueued", "assigned", "started", "paused", "completed"])).optional(),
    result: z.array(z.enum(["ok", "error", "warning", "cancelled", "abandoned", "timedout"])).optional(),
    resource_id: id.optional(),
    resource_name_contains: namePart.optional(),
    plan_id: id.optional(),
    completed_after: timestamp.optional().describe("ISO 8601, for example 2026-01-31T00:00:00Z"),
    limit: limit(500, 50),
    cursor,
  };
  for (const [kind, title, description] of [
    ["tasks", "List tasks", "Lists tasks, such as backup and recovery jobs, most recently updated first. Filter on result for failures."],
    ["activities", "List activities", "Lists activities, the individual steps within tasks, most recently updated first. Use it to find why a task failed."],
  ] as const) {
    registry.read(`acronis_list_${kind}`, {
      title,
      description,
      input: kind === "activities" ? { ...taskFilters, task_id: id.optional() } : taskFilters,
      run: async (args: z.infer<z.ZodObject<typeof taskFilters>> & { task_id?: string }) =>
        pageResult(
          toPage(
            await client.get(
              `${TASKS}/${kind}`,
              args.cursor
                ? { after: args.cursor, limit: args.limit } // The only parameters allowed together with a cursor.
                : {
                    state: args.state,
                    resultCode: args.result,
                    resourceId: args.resource_id,
                    resourceName: args.resource_name_contains && `like(${args.resource_name_contains})`,
                    policyId: args.plan_id,
                    taskId: args.task_id,
                    completedAt: since(args.completed_after),
                    order: "desc(updatedAt)",
                    limit: args.limit,
                  },
            ),
          ),
        ),
    });
  }

  registry.read("acronis_get_task", {
    title: "Get task",
    description: "Gets one task in full.",
    input: { task_id: id.describe("The task's idString") },
    run: async (args) => jsonResult(await client.get(`${TASKS}/tasks/${args.task_id}`, { lod: "full" })),
  });

  registry.write("acronis_apply_protection_plan", {
    title: "Apply protection plan",
    description: "Applies a protection plan to resources. This may use up licences or quota. Check the issues in the reply.",
    input: { plan_id: id, resource_ids: ids },
    run: async (args) => {
      const reply = await client.request("POST", `${POLICIES}/applications`, {
        body: { policy_id: args.plan_id, context: { items: args.resource_ids } },
      });
      return jsonResult(reply ?? "Plan applied.");
    },
  });

  registry.write("acronis_revoke_protection_plan", {
    title: "Revoke protection plan",
    description: "Removes a protection plan from resources. They stop being backed up and protected by it.",
    destructive: true,
    input: { plan_id: id, resource_ids: ids },
    run: async (args) => {
      const reply = await client.request("DELETE", `${POLICIES}/applications`, {
        query: { policy_id: args.plan_id, context_id: anyOf(args.resource_ids) },
      });
      return jsonResult(reply ?? "Plan revoked.");
    },
  });

  registry.write("acronis_run_protection_plan", {
    title: "Run protection plan now",
    description:
      "Starts a plan or a single policy now, for example an immediate backup. " +
      "A plan's ID runs all of its enabled parts. Follow progress with acronis_list_plan_runs.",
    input: { plan_id: id.describe("Plan ID, or the ID of one policy within it"), resource_ids: ids },
    run: async (args) => {
      const reply = await client.request("PUT", `${POLICIES}/applications/run`, {
        body: { state: "running", policy_id: args.plan_id, context_ids: args.resource_ids },
      });
      return jsonResult(reply ?? "Run requested.");
    },
  });
}
