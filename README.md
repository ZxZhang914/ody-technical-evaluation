# Odyssey ordering

Run a React operations panel, a Cloudflare Worker and two seeded restaurants on PostgreSQL. The panel uses the [Orval fetch client](web/src/generated/ordering.ts) generated from the [OpenAPI contract](contracts/openapi.json). See [PLAN.md](PLAN.md) for verification coverage.

## Run locally

Use Node 24, pnpm 10 and Docker with Compose v2. The tested Node and pnpm versions are in `.node-version` and `package.json`. Local setup and ordinary tests need no Cloudflare account or model key.

```sh
pnpm install --frozen-lockfile
pnpm run setup
pnpm dev:api
```

Leave the Worker running. In a second terminal in the same directory, start the panel.

```sh
pnpm dev:web
```

Open **[the panel at http://127.0.0.1:5173](http://127.0.0.1:5173)**. Vite proxies `/api` to port 8787. The [health check](http://127.0.0.1:8787/health) returns `{"ok":true}` when PostgreSQL is reachable. Port 8787 serves the [API contract](http://127.0.0.1:8787/openapi.json) and returns 404 at `/`. Wrangler connects directly to PostgreSQL via its local Hyperdrive binding. The binding ID is a local placeholder.

For live chat, set `OPENAI_API_KEY` and `OPENAI_MODEL` in the ignored project-root `.dev.vars` before starting the Worker. Restart the Worker after changes. Keep these variables out of `web/` and never use a `VITE_` prefix for secrets.

On the first run, setup generates random local database passwords in an ignored `.env`. Keep this file while using the development volume. Setup waits for both databases, applies the checked-in migrations and seeds development data in one transaction. Rerunning setup preserves edits to existing restaurants.

| Database | Local port | Lifetime |
| --- | --- | --- |
| `ody_dev` | 55432 | Persistent Docker volume |
| `ody_test` | 55433 | Disposable test container storage |

Use `docker compose down` to stop the containers. Run `pnpm run setup` to restart them. For existing PostgreSQL servers, set `DATABASE_URL` and `TEST_DATABASE_URL` in an ignored `.env` before setup to skip Docker. Use different database names and a dedicated disposable database ending in `_test`. Only the optional `sslmode` URL parameter is supported.

## Verify

```sh
pnpm typecheck
pnpm db:check
pnpm test
pnpm generate
pnpm build:web
```

**The integration suite resets the test database's restaurant tables and dependent rows.** It checks the configured database name and the live connection before resetting fixtures. Tests use real PostgreSQL. `pnpm smoke:worker` runs just the local Workers runtime check, including a rolled-back write on the test database.

Persisted models live in [src/db/schema.ts](src/db/schema.ts). After a schema change, use `pnpm db:generate --name change_name`, review the generated SQL and metadata, then rerun setup.

Run `pnpm openapi` to regenerate the API contract offline. Tests compare it to the running Worker. [Concurrency tests](tests/concurrency.test.ts) wait for PostgreSQL to report both blocked connections before releasing a write lock. The Worker suite also sends simultaneous HTTP requests. [Checkout tests](tests/checkout.test.ts) inject a failure on the final event insert and compare all business tables on a fresh connection. Use a test database account that owns the migrated tables.

Run `pnpm generate` after API changes to export OpenAPI and regenerate the checked-in client. The production build goes to `web/dist` and expects a same-origin `/api` reverse proxy.

## Demo credentials and panel

The public local demo identifiers in [src/demo.ts](src/demo.ts) map to different restaurants. They are unsuitable for a public deployment.

| Demo bearer | Restaurant | Seeded behavior |
| --- | --- | --- |
| `demo-olive` | Olive Kitchen | Open all day in Paris, pickup and delivery, manual acceptance |
| `demo-luna` | Luna Night Café | 18:00–02:00 in New York, pickup only, automatic acceptance |

Each restaurant has a customer, two available dishes or drinks, one unavailable dessert, a completed order and an active order with snapshot lines and status history.

Choose a restaurant in the header to use its demo bearer automatically. Switching clears the local conversation, pending proposal cards and previously displayed data. Persisted proposals remain scoped to the original restaurant and operator until decided or expired.

1. In **Settings**, save before leaving the view. Prices use euros and hours use local 24-hour time. Toggle a day off to close it. For a conflict, open two tabs, edit the same version and save each in turn. Use **Reload latest** in the second tab and review before reapplying changes.
2. In **Orders**, inspect the item prices captured at purchase, available actions and history. Use **Copy ID** to include a full UUID in an assistant request. Order and proposal timestamps use the browser timezone.
3. In **AI Assistant**, select an example and press **Send**. Expand **Tool trace** to inspect the calls. Review the original and proposed values before **Confirm** or **Reject**. To test a stale proposal, change settings manually after generating a settings proposal, then return to the same conversation and try confirming it. The saved manual change must survive.

## Try the API

The following Bash example uses Node 24 and curl with a freshly seeded Olive Kitchen. It creates one development order, replays the same submission, accepts it and reads its history.

```bash
base=http://127.0.0.1:8787/api
auth='Authorization: Bearer demo-olive'
json='Content-Type: application/json'
curl -fsS -H "$auth" "$base/settings"
curl -fsS -H "$auth" "$base/menu-items"
curl -fsS -H "$auth" "$base/customers"
quote=$(curl -fsS -H "$auth" -H "$json" "$base/quotes" -d '{
  "customerId":"10000000-0000-4000-8000-000000000010",
  "method":"delivery",
  "items":[{"menuItemId":"10000000-0000-4000-8000-000000000020","quantity":2}]
}')
echo "$quote"
qid=$(node -p 'JSON.parse(process.argv[1]).id' "$quote")
key="Idempotency-Key: $qid"
body="{\"quoteId\":\"$qid\"}"
receipt=$(curl -fsS -H "$auth" -H "$json" -H "$key" "$base/orders" -d "$body")
echo "$receipt"
curl -fsS -H "$auth" -H "$json" -H "$key" "$base/orders" -d "$body"
oid=$(node -p 'JSON.parse(process.argv[1]).orderId' "$receipt")
curl -fsS -H "$auth" -H "$json" "$base/orders/$oid/actions" -d '{"action":"accept","expectedVersion":1}'
curl -fsS -H "$auth" "$base/orders/$oid"
```

## Ordering rules and conflicts

- The authenticated restaurant scopes every operation. Unavailable or missing credentials return 401. Cross-restaurant IDs are treated as missing. Lists contain only the current restaurant's records.
- Use integer euro cents. A cart holds 1–100 distinct menu items with positive integer quantities. The minimum applies before fees. Only delivery incurs a fee.
- ASAP fulfillment adds preparation minutes to the current instant, then evaluates that time in the restaurant's timezone. Each weekday uses a single half-open window, or `null` for closed. Set `00:00` to `24:00` for a full day. A window ending earlier than it opens continues into the next day. All seven days are required when replacing the schedule.
- Quotes have no time limit and are single-use. Submission checks live eligibility, locks current settings and menu rows, then recalculates the total. A changed total returns `409 PRICE_CHANGED`. Get a fresh quote and review it. If the total is unchanged and the order is eligible, the latest item and fee snapshots are stored.
- Retry a successful submission using the same restaurant, key, quote ID and note. It returns the original order ID even after closure. Reusing the key for different input returns `409 IDEMPOTENCY_CONFLICT`. A failed transaction releases its key.
- Pending orders allow accept, reject or cancel. Accepted orders allow complete or cancel. The other statuses are terminal. Existing orders remain manageable after ordering is paused.
- For settings, send `PATCH /api/settings` with `{"expectedVersion":1,"patch":{"deliveryFeeCents":350}}` using the version you read. Both settings and order actions use atomic version checks. On `409 VERSION_CONFLICT`, reload and review the change before retrying. Even edits to different fields of a settings record may conflict.

## Operations assistant

Set `OPENAI_API_KEY` and `OPENAI_MODEL` in the ignored root `.dev.vars` and restart `pnpm dev:api`. Use an OpenAI model that supports [Chat Completions function calling](https://developers.openai.com/api/docs/guides/function-calling). Without configuration, chat returns `503 MODEL_UNCONFIGURED`. Other operations, including operator decisions on saved proposals, work independently.

Send one self-contained message per turn. Include an order UUID for order operations. For example, use the following request to preview a change.

```bash
curl -fsS http://127.0.0.1:8787/api/agent/chat \
  -H 'Authorization: Bearer demo-olive' -H 'Content-Type: application/json' \
  -d '{"message":"Set the delivery minimum to €20 and the fee to €3.50. Leave pickup unchanged."}'
```

Inspect the response's `outcome`, `message` and `trace`. A `needs_confirmation` response includes the server's proposed operation and previous values. Review the target and all fields. To approve, send a separate authenticated `POST /api/agent/proposals/{id}/confirm` with only `{"expectedVersion":1}`, using the returned **proposal** version. To decline, use `/reject` instead. Neither endpoint accepts replacement parameters. Chat text cannot authorize execution.

The seven tools cover diagnosis, two reads, two proposal types, reporting the last read and asking a clarifying question. The model chooses functions, and the server validates arguments and renders each outcome. Stored notes, descriptions, names and customer details are excluded from model context. Tool failures end the turn with `outcome: failed` and a sanitized error. Each turn has up to four serial calls, repeat detection and a 30-second model deadline.

Proposals expire after ten minutes. The operator and restaurant come from the original authenticated context. The stored target version comes from an actual read in the same turn. Confirmation conditionally changes the proposal status and executes the stored action in one transaction. Stale targets require a new proposal. Repeated, expired or competing decisions return 409. The public demo tokens represent one operator per restaurant.

### Live evaluation

`pnpm eval:live` uses the same provider and Hono routes, resets the isolated test database and sends seeded scenarios to OpenAI. Run it separately from `pnpm test`. Review the printed proposal and type `CONFIRM` only if the stated change is correct. The script checks the resulting settings and records validated, sanitized results in `traces/diagnosis.json`, `traces/clarification-or-failure.json` and `traces/confirmed-change.json`. Each records the configured model ID. Only successful live checks produce files.

On 2026-12-18, `gpt-4.1-mini` passed the [diagnosis](traces/diagnosis.json) and [clarification](traces/clarification-or-failure.json) checks and proposed the two requested settings changes. After explicit operator approval, the script verified the [confirmed change](traces/confirmed-change.json) against the persisted settings. Only the delivery minimum and fee changed, along with the version and update time. The [deterministic tests](tests/agent/) use injected model calls with PostgreSQL and never generate live traces.
