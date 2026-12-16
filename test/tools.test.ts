import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_RESULT_CHARS } from "../src/result.ts";
import { checkPath } from "../src/tools/raw.ts";
import { connect, fakeAcronis, json } from "./helpers.ts";

test("tools that change data exist only when writes are enabled", async () => {
  const names = async (enableWrites: boolean) => {
    const { client } = await connect(fakeAcronis(() => undefined).client, enableWrites);
    return (await client.listTools()).tools;
  };
  const readOnly = await names(false);
  assert.ok(readOnly.length > 0);
  assert.ok(readOnly.every((tool) => tool.annotations?.readOnlyHint === true));
  const extra = (await names(true)).filter((tool) => !readOnly.some((other) => other.name === tool.name));
  assert.ok(extra.some((tool) => tool.name === "acronis_run_protection_plan"));
  assert.ok(extra.every((tool) => tool.annotations?.readOnlyHint === false));
});

test("alert filters use the Acronis operators", async () => {
  const { client, calls } = fakeAcronis(() => undefined);
  const { call } = await connect(client);
  await call("acronis_list_alerts", {
    tenant_ids: ["t1", "t2"],
    severity: ["critical"],
    created_after: "2026-01-31T00:00:00Z",
  });
  const query = calls()[0]!.url.searchParams;
  assert.equal(query.get("tenant"), "or(t1,t2)");
  assert.equal(query.get("severity"), "critical");
  assert.equal(query.get("created_at"), "ge(1769817600000000000)");
});

test("IDs that could alter a path or filter are rejected before any request", async () => {
  const { client, sent } = fakeAcronis(() => undefined);
  const { call } = await connect(client);
  for (const bad of ["..", "../users", "a/b", "x),descendants(y", "a?b=c", ""]) {
    const result = await call("acronis_get_tenant", { tenant_id: bad });
    assert.ok(result.isError, bad);
  }
  assert.equal(sent.length, 0);
});

test("every cursor style becomes next_cursor", async () => {
  const replies = [{ paging: { cursors: { after: "c1", total: 9 } } }, { cursors: { after: "c2" } }, { cursor: "c3" }];
  const { client } = fakeAcronis((r) =>
    r.url.pathname === "/api/alert_manager/v1/alerts" ? json({ items: [1], ...replies.shift() }) : undefined,
  );
  const { call } = await connect(client);
  const pages = [];
  for (let i = 0; i < 3; i++) pages.push(JSON.parse((await call("acronis_list_alerts")).text));
  assert.deepEqual(pages, [
    { items: [1], total: 9, next_cursor: "c1" },
    { items: [1], next_cursor: "c2" },
    { items: [1], next_cursor: "c3" },
  ]);
});

test("an oversized page says what is missing and withholds the cursor", async () => {
  const items = Array.from({ length: 100 }, (_, n) => ({ n, text: "x".repeat(2000) }));
  const { client } = fakeAcronis((r) =>
    r.url.pathname.endsWith("/alerts") ? json({ items, paging: { cursors: { after: "next" } } }) : undefined,
  );
  const { call } = await connect(client);
  const { text } = await call("acronis_list_alerts");
  const page = JSON.parse(text);
  assert.ok(text.length <= MAX_RESULT_CHARS);
  assert.match(page.note, new RegExp(`only ${page.items.length} of the 100`));
  assert.equal(page.next_cursor, undefined);
});

test("secrets in replies are hidden", async () => {
  const { client } = fakeAcronis((r) =>
    r.url.pathname === "/api/2/applications" ? json({ a: [{ client_secret: "abc", smtp_password: "def" }] }) : undefined,
  );
  const { call } = await connect(client);
  const { text } = await call("acronis_api_get", { path: "/api/2/applications" });
  assert.doesNotMatch(text, /abc|def/);
});

test("users of one tenant are looked up page by page", async () => {
  const { client, calls } = fakeAcronis((r) => {
    if (r.url.pathname === "/api/2/tenants/t1/users") return json({ items: ["u1", "u2", "u3"] });
    if (r.url.pathname === "/api/2/users") return json({ items: r.url.searchParams.get("uuids")!.split(",") });
    return undefined;
  });
  const { call } = await connect(client);
  const first = JSON.parse((await call("acronis_list_users", { tenant_id: "t1", limit: 2 })).text);
  assert.deepEqual(first, { items: ["u1", "u2"], total: 3, next_cursor: "2" });
  const second = JSON.parse((await call("acronis_list_users", { tenant_id: "t1", limit: 2, cursor: "2" })).text);
  assert.deepEqual(second, { items: ["u3"], total: 3 });
  assert.equal(calls().length, 4);
});

test("updates quote the current version and send only what changed", async () => {
  const { client, calls } = fakeAcronis((r) =>
    r.url.pathname === "/api/2/tenants/t1" ? json({ id: "t1", name: "Old", version: 7 }) : undefined,
  );
  const { call } = await connect(client);
  await call("acronis_update_tenant", { tenant_id: "t1", name: "New" });
  assert.equal(calls()[1]?.method, "PUT");
  assert.deepEqual(JSON.parse(calls()[1]!.body), { name: "New", version: 7 });
  assert.ok((await call("acronis_update_tenant", { tenant_id: "t1" })).isError);
});

test("a taken login stops user creation", async () => {
  const { client, calls } = fakeAcronis((r) => (r.url.pathname.endsWith("/check_login") ? json({}, 409) : undefined));
  const { call } = await connect(client);
  const result = await call("acronis_create_user", { tenant_id: "t1", login: "taken", contact: { email: "a@b.com" } });
  assert.match(result.text, /already taken/);
  assert.ok(calls().every((r) => r.method === "GET"));
});

test("the general GET tool accepts only documented, non-sensitive paths", () => {
  for (const path of ["/api/2/applications", "/api/dr/v2/sites", "/api/2/tenants/t1/mfa/status"]) {
    assert.equal(checkPath(path), path);
  }
  for (const path of [
    "https://evil.test/api/2/x",
    "//evil.test/api/2/x",
    "/api/2/../other",
    "/api/2/%2e%2e/other",
    "/api/2//idp/ott",
    "/api/2/users?x=1",
    "/api/unknown/v1/x",
    "/api/2/idp/logout",
    "/api/2/accounts/forgot_link",
    "/api/2/registration_tokens",
    "/api/2/tenants/t1/registration_tokens",
  ]) {
    assert.throws(() => checkPath(path), Error, path);
  }
});
