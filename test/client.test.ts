import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJson } from "../src/client.ts";
import { loadConfig } from "../src/config.ts";
import { fakeAcronis, inSeconds, json } from "./helpers.ts";

const isToken = (pathname: string) => pathname === "/api/2/idp/token";

test("signs in once with Basic credentials and shares the token between parallel calls", async () => {
  const { client, sent, calls } = fakeAcronis(() => undefined);
  await Promise.all([client.get("/api/2/a"), client.get("/api/2/b")]);
  const signIns = sent.filter((r) => isToken(r.url.pathname));
  assert.equal(signIns.length, 1);
  assert.equal(
    signIns[0]?.headers.get("authorization"),
    `Basic ${Buffer.from("11111111-1111-1111-1111-111111111111:s3cret").toString("base64")}`,
  );
  assert.equal(signIns[0]?.body, "grant_type=client_credentials");
  assert.deepEqual(calls().map((r) => r.headers.get("authorization")), ["Bearer token-1", "Bearer token-1"]);
});

test("replaces a token that is about to expire", async () => {
  let issued = 0;
  const { client, calls } = fakeAcronis((r) =>
    isToken(r.url.pathname) ? json({ access_token: `t${++issued}`, expires_on: inSeconds(30) }) : undefined,
  );
  await client.get("/api/2/a");
  await client.get("/api/2/a");
  assert.deepEqual(calls().map((r) => r.headers.get("authorization")), ["Bearer t1", "Bearer t2"]);
});

test("signs in again after a 401, but only once", async () => {
  const { client, calls } = fakeAcronis((r) => (isToken(r.url.pathname) ? undefined : json({}, 401)));
  await assert.rejects(client.get("/api/2/a"), /HTTP 401/);
  assert.deepEqual(calls().map((r) => r.headers.get("authorization")), ["Bearer token-1", "Bearer token-2"]);
});

test("exchanges its token for a customer-scoped one", async () => {
  const { client, sent } = fakeAcronis(() => undefined);
  await client.get("/api/dr/v2/servers", {}, { scopeTenantId: "customer-1" });
  const form = new URLSearchParams(sent[1]?.body);
  assert.equal(sent[1]?.headers.get("authorization"), "Bearer token-1");
  assert.equal(form.get("assertion"), "token-1");
  assert.equal(form.get("scope"), "urn:acronis.com:tenant-id:customer-1");
  assert.equal(sent[2]?.headers.get("authorization"), "Bearer token-2");
});

test("retries reads on server errors, and never repeats a failed write", async () => {
  const { client, calls } = fakeAcronis((r) => (isToken(r.url.pathname) ? undefined : json({}, 503)));
  await assert.rejects(client.get("/api/2/a"), /HTTP 503/);
  assert.equal(calls().length, 3);
  await assert.rejects(client.request("POST", "/api/2/a", { body: {} }), /HTTP 503/);
  assert.equal(calls().length, 4);
});

test("reports a write with no reply as possibly applied", async () => {
  const { client, calls } = fakeAcronis((r) => {
    if (isToken(r.url.pathname)) return undefined;
    throw new TypeError("fetch failed", { cause: new Error("socket closed") });
  });
  await assert.rejects(client.request("POST", "/api/2/a"), /socket closed.*may or may not have been applied/);
  assert.equal(calls().length, 1);
});

test("waits as long as Retry-After says", async () => {
  let count = 0;
  const { client, waits } = fakeAcronis((r) =>
    isToken(r.url.pathname) || count++ ? undefined : json({}, 429, { "retry-after": "7" }),
  );
  await client.request("POST", "/api/2/a");
  assert.deepEqual(waits, [7000]);
});

test("does not follow redirects or leave the configured host", async () => {
  const { client } = fakeAcronis((r) =>
    isToken(r.url.pathname) ? undefined : new Response(null, { status: 302, headers: { location: "https://evil.test" } }),
  );
  await assert.rejects(client.get("/api/2/a"), /redirected/);
  await assert.rejects(client.get("//evil.test/api/2/a"), /configured Acronis host/);
});

test("explains API errors and bad credentials without revealing the secret", async () => {
  const body = { error: { code: 1006, message: "It is prohibited to delete a non-disabled tenant.", details: {} } };
  const failing = fakeAcronis((r) => (isToken(r.url.pathname) ? undefined : json(body, 400)));
  await assert.rejects(failing.client.get("/api/2/a"), /1006: It is prohibited/);

  const rejected = fakeAcronis(() => json({ error: "invalid_client" }, 401));
  await assert.rejects(rejected.client.get("/api/2/a"), (error: Error) => {
    assert.match(error.message, /ACRONIS_CLIENT_ID/);
    assert.doesNotMatch(error.message, /s3cret/);
    return true;
  });
});

test("keeps 64-bit IDs exact", () => {
  assert.deepEqual(parseJson('{"id": 944455285181775873, "size": 12, "ratio": 0.5}'), {
    id: "944455285181775873",
    size: 12,
    ratio: 0.5,
  });
});

test("configuration requires https and leaves writes off by default", () => {
  const env = { ACRONIS_BASE_URL: "https://eu2-cloud.acronis.com/", ACRONIS_CLIENT_ID: "a", ACRONIS_CLIENT_SECRET: "b" };
  assert.equal(loadConfig(env).baseUrl, "https://eu2-cloud.acronis.com");
  assert.equal(loadConfig(env).enableWrites, false);
  assert.throws(() => loadConfig({ ...env, ACRONIS_BASE_URL: "http://eu2-cloud.acronis.com" }), /https/);
  assert.throws(() => loadConfig({ ...env, ACRONIS_CLIENT_ID: "" }), /ACRONIS_CLIENT_ID/);
});
