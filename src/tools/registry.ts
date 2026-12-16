import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import type { AcronisClient } from "../client.ts";
import { errorResult } from "../result.ts";

type Shape = Record<string, z.ZodType>;
type Args<S extends Shape> = z.infer<z.ZodObject<S>>;

interface ToolDefinition<S extends Shape> {
  title: string;
  description: string;
  input: S;
  run: (args: Args<S>) => Promise<CallToolResult>;
}

export class Registry {
  readonly client: AcronisClient;
  readonly #server: McpServer;
  readonly #enableWrites: boolean;

  constructor(server: McpServer, client: AcronisClient, enableWrites: boolean) {
    this.#server = server;
    this.client = client;
    this.#enableWrites = enableWrites;
  }

  read<S extends Shape>(name: string, tool: ToolDefinition<S>): void {
    this.#register(name, tool, { readOnlyHint: true, openWorldHint: true });
  }

  /** Registered only when writes are enabled, so that otherwise the model never sees the tool. */
  write<S extends Shape>(name: string, tool: ToolDefinition<S> & { destructive?: boolean }): void {
    if (!this.#enableWrites) return;
    this.#register(name, tool, {
      readOnlyHint: false,
      destructiveHint: tool.destructive ?? false,
      openWorldHint: true,
    });
  }

  #register<S extends Shape>(name: string, tool: ToolDefinition<S>, hints: Record<string, boolean>): void {
    const handler = async (args: Args<S>): Promise<CallToolResult> => {
      try {
        return await tool.run(args);
      } catch (error) {
        return errorResult(error);
      }
    };
    this.#server.registerTool(
      name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: { title: tool.title, ...hints },
      },
      // The SDK's callback type cannot be resolved for a generic shape; the arguments are validated against it.
      handler as never,
    );
  }
}
