import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AcronisClient } from "../src/client.ts";
import { createServer } from "../src/server.ts";

export const config = {
  baseUrl: "https://acronis.test",
  clientId: "11111111-1111-1111-1111-111111111111",
  clientSecret: "s3cret",
  enableWrites: true,
};

export interface Sent {
  method: string;
  url: URL;
  headers: Headers;
  body: string;
}

export const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });

export const inSeconds = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

/** A fake Acronis. Sign-in is answered here unless the handler does so itself. */
export function fakeAcronis(handler: (request: Sent) => Response | undefined) {
  const sent: Sent[] = [];
  const waits: number[] = [];
  let issued = 0;
  const client = new AcronisClient(config, {
    sleep: async (ms) => waits.push(ms),
    fetch: async (input, init) => {
      const request: Sent = {
        method: init?.method ?? "GET",
        url: new URL(String(input)),
        headers: new Headers(init?.headers),
        body: init?.body ? String(init.body) : "",
      };
      sent.push(request);
      const reply = handler(request);
      if (reply) return reply;
      if (request.url.pathname === "/api/2/idp/token") {
        return json({ access_token: `token-${++issued}`, expires_on: inSeconds(7200) });
      }
      if (request.url.pathname.startsWith("/api/2/clients/")) return json({ tenant_id: "own-tenant" });
      return json({ items: [] });
    },
  });
  const calls = () => sent.filter((request) => request.url.pathname !== "/api/2/idp/token");
  return { client, sent, calls, waits };
}

export async function connect(acronis: AcronisClient, enableWrites = true) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([createServer(acronis, { enableWrites }).connect(serverSide), client.connect(clientSide)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { text: string }[];
    return { text: content?.text ?? "", isError: result.isError === true };
  };
  return { client, call };
}
