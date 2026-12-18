# Odyssey ordering

Odyssey is a local ordering backend for multiple restaurants, with a React operations panel. The API prices a cart for ASAP pickup or delivery and rechecks the quote at checkout. Operators can manage settings and orders directly or review a change proposed by the assistant. **Only an authenticated operator can confirm a proposal.**

It implements the Odyssey backend and AI agent engineering assignment. The assignment text was provided separately and is not included in this repository. The [requirements audit](AUDIT.md) maps each assignment requirement to code, tests and observed results. [Engineering notes](ENGINEERING.md) cover the design, tradeoffs, development history and remaining work.

## Architecture

- The [panel](web/src/main.tsx) calls a [generated Orval fetch client](web/src/generated/ordering.ts). Vite proxies local requests to Hono on Cloudflare Workers. The same [routes](src/http/routes.ts) publish the [OpenAPI contract](contracts/openapi.json).
- The Worker maps each bearer token to a restaurant and operator. [Services](src/services/) scope queries and transactions to that restaurant. HTTP handlers and [assistant tools](src/agent/tools.ts) share pricing, eligibility, validation and lifecycle rules.
- [Drizzle tables](src/db/schema.ts) define the PostgreSQL model. Drizzle-zod derives request and response schemas, with additional validation for writable fields. Checked-in [SQL migrations](drizzle/) and a [deterministic seed](scripts/seed.ts) initialize the data.
- Chat uses OpenAI function calling. The Worker validates calls, stores proposals and renders replies from tool results. The separate decision endpoints work without a model.

## Run locally

Install Node 24 and pnpm 10. For PostgreSQL, use either a running Docker engine with Compose v2 or two existing databases. The verified Linux environment used Node 24.24.0, pnpm 10.34.10, Compose 2.40.3 and PostgreSQL 17.12. The first install needs registry access and Compose may need to pull its image. Wrangler and Orval are project dependencies. Local setup and ordinary tests need no Cloudflare account or model key.

Run from the repository root. For the default Compose setup, **leave `.env` absent** on the first run. Use `pnpm run setup` in full because pnpm also has its own `setup` command.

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

## Configuration

On the first Compose run, setup generates random local database passwords in an ignored `.env`. Keep this file while using the development volume. Setup waits for both databases, applies migrations to each and seeds the development database in a separate transaction. Rerunning setup preserves edits to existing restaurants. The tests seed their own fixtures.

| Database | Local port | Lifetime |
| --- | --- | --- |
| `ody_dev` | 55432 | Persistent Docker volume |
| `ody_test` | 55433 | Disposable test container storage |

Use `docker compose down` to stop the containers. Run `pnpm run setup` to restart them.

| Variables | Where to set them | Purpose |
| --- | --- | --- |
| `ODY_DEV_PASSWORD`, `ODY_TEST_PASSWORD` | Automatically generated in `.env` | Local Compose accounts. Leave these values unchanged for the lifetime of their databases. |
| `DATABASE_URL`, `TEST_DATABASE_URL` | Both in the shell or root `.env` | Skip Compose. Copy [.env.example](.env.example) for this path only. Supply two PostgreSQL URLs including a database name. Only the optional `sslmode` query parameter is supported. |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Root `.dev.vars` | Optional [live chat and evaluation](#model-configuration-and-compatibility). The evaluation command also accepts shell variables. |
| `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` | Set by the launcher or tests | Local connection string derived from the selected database. No manual configuration needed. |

For external databases, give each account permission to create schemas and own its tables. Choose distinct database names, with a disposable test name using lowercase letters, digits and underscores ending in `_test`. Keep credentials out of `web/` and never use a `VITE_` prefix for secrets.

## Verify

```sh
pnpm typecheck
pnpm db:check
pnpm test
pnpm generate
pnpm build:web
```

**The integration suite resets the test database's restaurant tables and dependent rows.** It checks the configured database name and the live connection before resetting fixtures. Run one suite or live evaluation at a time per test database. Tests use real PostgreSQL. `pnpm smoke:worker` runs the local Workers runtime check, including a rolled-back write on the test database. Run `pnpm test tests/agent` for the deterministic assistant suite.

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

1. In **Settings**, save before leaving the view. Prices use euros and hours use local 24-hour time. Toggle a day off to close it.
2. In **Orders**, inspect the item prices captured at purchase, available actions and history. Use **Copy ID** to include a full UUID in an assistant request. Order and proposal timestamps use the browser timezone.
3. In **AI Assistant**, select an example and press **Send**. Expand **Tool trace** to inspect the calls. Review the original and proposed values before **Confirm** or **Reject**. To test a stale proposal, change settings manually after generating a settings proposal, then return to the same conversation and try confirming it. The saved manual change must survive.

## Try the API

All 16 operations use the `/api` prefix and `Authorization: Bearer <demo token>`. Send JSON for writes. The [contract](contracts/openapi.json) contains the full schemas. The following table omits the prefix.

| Operations | Purpose |
| --- | --- |
| `GET /restaurant`, `GET /settings`, `PATCH /settings` | Inspect the current restaurant or read and change its settings with `expectedVersion` and `patch`. |
| `GET /menu-items`, `POST /menu-items`, `PATCH /menu-items/{id}` | List, create or update items. New items require `name` and `priceCents`. |
| `GET /customers`, `POST /customers` | List customers or add one with `{"name":"Ada"}`. |
| `POST /quotes`, `POST /orders` | Price a cart, then submit its quote ID and optional note. Set `Idempotency-Key` on submission, including when using the generated client's `options.headers`. |
| `GET /orders`, `GET /orders/{id}`, `POST /orders/{id}/actions` | Filter by `customerId` or `status`, inspect items and history, or submit an allowed action with the observed order version. |
| `POST /agent/chat`, `POST /agent/proposals/{id}/confirm`, `POST /agent/proposals/{id}/reject` | Ask a question or request a proposal. Confirm or reject it in a separate request. |

Errors include `code`, `message` and optional `details`. Expect 400 for invalid fields, 401 for invalid authentication, 404 for missing or out-of-scope resources, 409 for conflicts and 422 for business rejections. For chat, also inspect `outcome` on HTTP 200.

The following Bash example uses Node 24 and curl with a freshly seeded Olive Kitchen. It creates one development order, replays the same submission, accepts it and reads its history.

```bash
base=http://127.0.0.1:8787/api
auth='Authorization: Bearer demo-olive'
json='Content-Type: application/json'
curl -fsS -w '\n' -H "$auth" "$base/settings"
curl -fsS -w '\n' -H "$auth" "$base/menu-items"
curl -fsS -w '\n' -H "$auth" "$base/customers"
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
curl -fsS -w '\n' -H "$auth" -H "$json" -H "$key" "$base/orders" -d "$body"
oid=$(node -p 'JSON.parse(process.argv[1]).orderId' "$receipt")
curl -fsS -w '\n' -H "$auth" -H "$json" "$base/orders/$oid/actions" -d '{"action":"accept","expectedVersion":1}'
curl -fsS -w '\n' -H "$auth" "$base/orders/$oid"
```

Expect a subtotal of 2,500 cents and a fee of 250. The first submission returns 201, the replay returns 200 with the same order ID, and the final order is accepted at version 2 with one creation and one acceptance event.

## Ordering rules and conflicts

- The authenticated restaurant scopes every operation. Cross-restaurant IDs are treated as missing. Lists contain only the current restaurant's records.
- Use integer euro cents. A cart holds 1–100 distinct menu items with positive integer quantities. The minimum applies before fees. Only delivery incurs a fee.
- ASAP fulfillment adds preparation minutes to the current instant, then evaluates that time in the restaurant's timezone. Each weekday uses a single half-open window, or `null` for closed. Set `00:00` to `24:00` for a full day. A window ending earlier than it opens continues into the next day. All seven days are required when replacing the schedule.
- Quotes have no time limit and are single-use. Submission checks live eligibility, locks current settings and menu rows, then recalculates the total. A changed total returns `409 PRICE_CHANGED`. Get a fresh quote and review it. If the total is unchanged and the order is eligible, the latest item and fee snapshots are stored.
- Retry a successful submission using the same restaurant, key, quote ID and note. The server returns the original order ID even after closure. Keys are 1–128 printable ASCII characters without spaces. Reusing the key for different input returns `409 IDEMPOTENCY_CONFLICT`. A failed transaction releases its key.
- Pending orders allow accept, reject or cancel. Accepted orders allow complete or cancel. The other statuses are terminal. Existing orders remain manageable after ordering is paused.
- For settings, send `PATCH /api/settings` with `{"expectedVersion":1,"patch":{"deliveryFeeCents":350}}` using the version you read. Both settings and order actions use atomic version checks. On `409 VERSION_CONFLICT`, reload and review the change before retrying. Even edits to different fields of a settings record may conflict.

## Demonstrate Concurrent Updates

1. Open Olive Kitchen in two tabs and load **Settings** in both. In the first tab edit the fee. In the second edit the pickup minimum. Save the first, then save the second.
2. The second save returns 409 and shows the current version. Choose **Reload latest**. Verify that the first change survived and the second was never applied. Review and reapply if desired.
3. Open the same pending order in both tabs. Accept in one and try to cancel the original version in the other. Refresh after the conflict. Only the acceptance event should have been appended.
4. To force simultaneous writes on separate PostgreSQL connections, run `pnpm test tests/concurrency.test.ts tests/agent/confirmation.test.ts`. The suite also covers competing proposal decisions and manual edits racing confirmation.

## Operations assistant

### Model configuration and compatibility

Only live chat and `pnpm eval:live` need an OpenAI API key. If either setting is missing, chat returns `503 MODEL_UNCONFIGURED`. The rest of the API, including decisions on saved proposals, remains available.

1. If the repository root has no `.dev.vars`, copy [.dev.vars.example](.dev.vars.example) to `.dev.vars`. Keep any existing local values.
2. Set `OPENAI_API_KEY` to a key with API access and available quota. Set `OPENAI_MODEL` to the model ID. Restart `pnpm dev:api` after editing the file.
3. To check a different model, use the [live evaluation](#live-evaluation) on the isolated test database. This sends requests to OpenAI and can incur charges.

**Tested model.** All three saved traces used [`gpt-4.1-mini`](https://developers.openai.com/api/docs/models/gpt-4.1-mini). OpenAI lists it as deprecated and [schedules shutdown for January 14, 2027](https://developers.openai.com/api/docs/deprecations). The template preserves the ID used in the recorded runs. If it is unavailable to your project, choose an accessible model that meets the requirements below. No alternative model was verified for this submission.

**Compatibility.** The [adapter](src/agent/provider.ts) posts to OpenAI's `/v1/chat/completions` endpoint. The model must support [function calling](https://developers.openai.com/api/docs/guides/function-calling) with `tool_choice: "required"` and `parallel_tool_calls: false`. The adapter expects one function call per step, uses `strict: false` for optional patch fields and validates arguments on the server. Changing the model ID cannot enable a different provider or a model that requires the Responses API for tools. There is no automatic fallback.

**Observed limitation.** In an early live run, the model inspected settings when asked to diagnose delivery. The evaluator caught the missing diagnosis. Clearer tool instructions led to the successful recorded run. Tool selection and interpretation can still vary. Inspect the trace, target and proposed values before confirming any change.

### Example requests

Send one self-contained message per turn. At Luna Night Café, try “Why can't customers place delivery orders right now?” For a specific cart, include the full menu item IDs and quantities. At a freshly seeded Olive Kitchen, try “Inspect order 10000000-0000-4000-8000-000000000041” or “Cancel order 10000000-0000-4000-8000-000000000041”. The following request previews a settings change.

```bash
curl -fsS http://127.0.0.1:8787/api/agent/chat \
  -H 'Authorization: Bearer demo-olive' -H 'Content-Type: application/json' \
  -d '{"message":"Set the delivery minimum to €20 and the fee to €3.50. Leave pickup unchanged."}'
```

Inspect the response's `outcome`, `message` and `trace`. A `needs_confirmation` response includes the server's proposed operation and previous values. Review the target and all fields. To approve, send a separate authenticated `POST /api/agent/proposals/{id}/confirm` with only `{"expectedVersion":1}`, using the returned **proposal** version. To decline, use `/reject` instead. Neither endpoint accepts replacement parameters. Chat text cannot authorize execution.

The seven tools cover diagnosis, two reads, two proposal types, reporting the last read and asking a clarifying question. The model chooses functions, and the server validates arguments and renders each outcome. Stored notes, descriptions, names and customer details are excluded from model context. Tool failures end the turn with `outcome: failed` and a sanitized error. Each turn has up to four serial calls, repeat detection and a 30-second model deadline.

Proposals expire after ten minutes. The operator and restaurant come from the original authenticated context. The stored target version comes from an actual read in the same turn. Confirmation conditionally changes the proposal status and executes the stored action in one transaction. Stale targets require a new proposal. Repeated, expired or competing decisions return 409. The public demo tokens represent one operator per restaurant.

### Live evaluation

After setup and model configuration, run `pnpm eval:live` from an interactive terminal. No running Worker or Vite process is required. **This command incurs provider usage, resets the test database and overwrites each corresponding trace after its check succeeds.** The [evaluation script](scripts/eval-live.ts) calls the real provider through the same Hono handlers. It first checks Luna's delivery blocker, then an ambiguous minimum request, then Olive's proposed change. Review the printed proposal and type `CONFIRM` only if it changes the delivery minimum to €20 and the fee to €3.50. Press Enter to stop without applying it. The script reads back the entire settings record after confirmation.

On 2026-12-18, `gpt-4.1-mini` passed the [diagnosis](traces/diagnosis.json) and [clarification](traces/clarification-or-failure.json) checks and proposed the two requested settings changes. After explicit operator approval, the script verified the [confirmed change](traces/confirmed-change.json) against the persisted settings. Only the delivery minimum and fee changed, along with the version and update time. The [deterministic tests](tests/agent/) use injected model calls with PostgreSQL and never generate live traces.

## Limits and troubleshooting

- **Local scope.** The two public tokens each represent a single operator. Keep the services on loopback. There is no production login, pagination or retention job. The panel handles operations. Use the API for catalog edits, customers, quotes and checkout. Ordering is ASAP in euros with one opening window per day, without payments or inventory reservations.
- **Startup failures.** Check `node -v`, `pnpm -v`, `docker compose version` and `docker compose ps`. Ensure ports 55432 and 55433 are free or use the external database option. If an old volume rejects a password, restore its matching `.env`. Deleting the volume destroys development orders.
- **Panel cannot reach the API.** Check `http://127.0.0.1:8787/health` and that Vite runs on 5173. A 404 at the Worker root is expected. A failed network response can leave a write's outcome unknown. Refresh settings or order history before retrying an action. For checkout, replay the identical request with its original key.
- **Unexpected demo results.** Setup preserves prior edits. Check the current settings, order status and version. Luna always starts with delivery disabled, but a second closed-hours blocker depends on the local fulfillment time.
- **Model errors.** For 503, check the root `.dev.vars` and restart the Worker. For a provider 429, check the reported quota or rate-limit code. Chat exposes the failed step when available. The model can misinterpret intent, so inspect every proposed field before approving. Messages go to OpenAI. Keep sensitive data out of prompts.
