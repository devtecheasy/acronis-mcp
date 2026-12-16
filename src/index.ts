#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AcronisClient } from "./client.ts";
import { loadConfig } from "./config.ts";
import { createServer } from "./server.ts";

try {
  const config = loadConfig();
  const server = createServer(new AcronisClient(config), config);
  await server.connect(new StdioServerTransport());
  // stdout carries the protocol, so messages go to stderr.
  console.error(`acronis-mcp ready for ${config.baseUrl} (writes ${config.enableWrites ? "enabled" : "disabled"})`);
} catch (error) {
  console.error(`acronis-mcp: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
