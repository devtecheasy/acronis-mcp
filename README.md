# acronis-mcp

An MCP server for the [Acronis Cyber Protect Cloud APIs](https://developer.acronis.com/doc/outbound/apis/index.html).
It lets an AI assistant look up tenants, users, usage, alerts, devices, protection plans, backups and security
incidents, and, if you allow it, make changes.

## Set up

You need Node.js 22.18 or later, and an API client created in the Acronis Management Portal. The server can see and do
whatever that API client can, in its tenant and every tenant beneath it, so create the client in the lowest tenant that
covers what you need.

```sh
npm install
npm run build
```

| Variable | Required | Meaning |
| --- | --- | --- |
| `ACRONIS_BASE_URL` | yes | URL of the data center that hosts your account, for example `https://eu2-cloud.acronis.com` |
| `ACRONIS_CLIENT_ID` | yes | API client ID |
| `ACRONIS_CLIENT_SECRET` | yes | API client secret |
| `ACRONIS_ENABLE_WRITES` | no | `true` adds the tools that change data. Off by default. |

### Claude Code

```sh
claude mcp add acronis \
  --env ACRONIS_BASE_URL=https://eu2-cloud.acronis.com \
  --env ACRONIS_CLIENT_ID=... \
  --env ACRONIS_CLIENT_SECRET=... \
  -- node /absolute/path/to/acronis-mcp/dist/index.js
```

### Other MCP clients

```json
{
  "mcpServers": {
    "acronis": {
      "command": "node",
      "args": ["/absolute/path/to/acronis-mcp/dist/index.js"],
      "env": {
        "ACRONIS_BASE_URL": "https://eu2-cloud.acronis.com",
        "ACRONIS_CLIENT_ID": "...",
        "ACRONIS_CLIENT_SECRET": "..."
      }
    }
  }
}
```

Then ask the assistant to run `acronis_whoami` to check the connection.

## Tools

All names start with `acronis_`.

| Area | Read | Change (needs `ACRONIS_ENABLE_WRITES=true`) |
| --- | --- | --- |
| Account | `whoami`, `search`, `list_tenants`, `get_tenant`, `get_usage`, `list_offering_items`, `list_users`, `get_user` | `create_tenant`, `update_tenant`, `create_user`, `set_user_enabled`, `send_activation_email` |
| Alerts | `list_alerts`, `get_alert`, `count_alerts` | `dismiss_alert` |
| Devices | `list_agents`, `get_agent`, `list_resources`, `get_resource`, `list_protection_status` | |
| Protection plans | `list_protection_plans`, `get_protection_plan`, `list_plan_runs` | `apply_protection_plan`, `revoke_protection_plan`, `run_protection_plan` |
| Tasks | `list_tasks`, `get_task`, `list_activities` | |
| Backups | `list_vaults`, `list_archives`, `list_backups`, `list_dr_servers` | |
| Security (EDR) | `list_incidents`, `get_incident` | `update_incident`, `respond_to_incident` |
| Anything else | `api_get` | |

`api_get` sends a GET request to any other documented Acronis API. It refuses endpoints that return sign-in material,
such as password reset links and registration tokens.

There are deliberately no tools that delete tenants, users or backups, start a disaster recovery failover, or change
quotas and billing.

## Behaviour worth knowing

- Reads are retried on server errors. Writes are not, because the first attempt may have worked.
- Long replies are cut to 60,000 characters, and say so when that happens.
- Passwords, secrets and tokens in replies are replaced with `[redacted]`.

## Development

```sh
npm test           # runs against a fake Acronis; no account needed
npm run typecheck
```

`src/client.ts` handles sign-in, retries and errors. Each file in `src/tools/` defines the tools for one area.
Acronis publishes an OpenAPI file for each API, for example
<https://developer.acronis.com/doc/alerts/v1/reference/openapi.json>.

## Licence

[MIT](LICENSE)
