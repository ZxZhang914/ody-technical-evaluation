# Odyssey restaurant ordering backend and AI operations assistant

**All five phases are complete and approved.** This document records the original plan, acceptance criteria and results. The [assignment](backend_ai_agent_assignment_odyssey_v2.md) defines the requirements. The goal was to let a reviewer set up a clean database, place an order, inspect its history, review and confirm assistant proposals, and reproduce the tests independently within the assignment's one-to-two-day timebox.

See the [README](README.md) for commands, the [requirements audit](AUDIT.md) for evidence by requirement and the [engineering notes](ENGINEERING.md) for decisions, human direction and time accounting.

## 1. Scope and delivery sequence

The plan followed the grading weights of 50% for backend correctness, 30% for the assistant, 15% for verification and 5% for setup and documentation. Each phase included tests and a review before work continued.

The selected challenge was **Concurrent Updates**. The same version checks protect settings edits, order actions and proposal confirmations. An atomic conditional write rejects a stale version with HTTP 409. This matters when another operator changes a record while a proposal is under review.

| Phase | Original estimate | Main deliverables | Acceptance criteria |
| --- | --- | --- | --- |
| 1. Architecture, data and local environment | 1–1.5 h | `package.json`, lockfile, `wrangler.jsonc`, `compose.yaml`, `src/db/`, `drizzle/`, `scripts/` | Connect the Worker to PostgreSQL, migrate an empty database, repeat the seed, enforce restaurant isolation and guard the test database. |
| 2. Ordering backend and API | 2.5–3 h | `src/domain/`, `src/services/`, `src/http/`, `contracts/openapi.json` | Test all ten settings, checkout, snapshots, lifecycle actions, retries, isolation and concurrent edits. |
| 3. Assistant and operator confirmation | 1.5–2 h | `src/agent/`, proposal service and routes, `tests/agent/`, live evaluation script | Run deterministic model calls through the real tools without credentials. Check database state before and after confirmation. Test live calls once credentials are available. |
| 4. Operations panel and generated client | 0.5–1 h | `orval.config.ts`, `web/src/generated/`, `web/src/` | Reproduce generation, type-check and build the panel, then exercise settings, orders and chat decisions. |
| 5. Integration review and documentation | 0.5–1 h | `tests/`, `traces/`, `README.md`, `ENGINEERING.md`, `AUDIT.md` | Repeat setup in a clean environment, verify the contract and three sanitized live traces, and document evidence and unfinished work in English. |

The original planning estimate was **6–8.5 hours**. Sections 9–13 record the actual intervals for each phase. The plan prioritized required checks over optional endpoints or visual polish. Scope was limited to local use, ASAP fulfillment, euro pricing and demo tokens. Scheduled orders, payments, delivery routing, login, automatic rejection and recovery from uncertain outcomes were outside scope.

## 2. Initial workspace and local workflow

On December 18, 2026, the workspace contained only the assignment and had no Git repository. The first local checkpoint on `main` was `4415b40`.

| Initial environment | Phase 1 result |
| --- | --- |
| Ubuntu 24.04 under WSL, Node 18.19.1 and npm 9.2.0. Neither pnpm nor Wrangler was on the path. The Windows Corepack executable could not run in this environment. | A local toolchain verified [Node 24](https://nodejs.org/en/about/previous-releases) 24.24.0, pnpm 10.34.10 and Wrangler 4.176.0 and produced the lockfile. The project uses Node 24 for compatibility with [Orval 8](https://github.com/orval-labs/orval). |
| Docker 29.1.3 ran on the host. The sandbox lacked socket access, and the Compose plugin and cached PostgreSQL image were absent. | Compose 2.40.3 started two PostgreSQL 17.12 containers bound to `127.0.0.1`. Development uses a persistent volume and tests use temporary storage. |
| PostgreSQL 19 tools were installed. The system cluster was stopped and port 5432 was inactive. | The system cluster was left untouched. A separate temporary container verified setup with two supplied PostgreSQL URLs. |
| The shell had no development database URL, test database URL or OpenAI key. | The README lists the variables. Local environment files, credentials and private logs stay outside Git. Only live model calls require an API key. |

### Local workflow

1. Run `pnpm install --frozen-lockfile` followed by [`pnpm run setup`](https://pnpm.io/cli/run). The default path starts Compose, waits for `ody_dev` and `ody_test`, runs the Drizzle migrations and seeds development data. Supplying both `DATABASE_URL` and `TEST_DATABASE_URL` selects existing separate databases. Repeated setup preserves history and operator edits.
2. Each restaurant has a token, a customer, available and unavailable items, prior orders and events with fixed IDs, times and amounts. Olive Kitchen is open all day. Luna Night Café has a different timezone, overnight hours, delivery disabled and automatic acceptance. The server maps each public demo token to one restaurant and operator.
3. `pnpm dev:api` starts the Hono Worker locally on port 8787. Wrangler uses a fixed compatibility date and `nodejs_compat`. The launcher sets `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`. The Worker uses `env.HYPERDRIVE.connectionString`, `pg.Client` and `drizzle-orm/node-postgres` for a direct connection. Each request opens and closes its connection, and each transaction stays on one connection. See [Cloudflare local development](https://developers.cloudflare.com/hyperdrive/configuration/local-development/) and the [Drizzle example](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-drivers-and-libraries/drizzle-orm/).
4. Verify queries, rollback and timezone conversion in the Worker before extending the business logic. Node runs migrations, seeds and most Vitest cases. HTTP smoke tests also exercise the Worker runtime.
5. `pnpm dev:web` starts React and Vite and proxies `/api` to the Worker. The panel supports settings, order lists and details, actions, chat, proposed changes and decisions. Switching restaurants clears the local conversation, proposal cards and displayed records. The README covers menu items, customers, quotes and checkout through the API.

## 3. Code boundaries and contracts

The frontend and backend share a TypeScript repository and have separate entry points. One Worker serves the API. The default databases run in separate containers with separate accounts. Existing PostgreSQL servers can also host the two databases.

| Module | Responsibility |
| --- | --- |
| `src/db/`, `drizzle/` | Define tables, constraints, indexes, connections and migrations. [Drizzle-zod](https://www.npmjs.com/package/drizzle-zod) derives read and write schemas. The tested combination included Drizzle 0.45.4, drizzle-zod 0.8.3, Zod 4 and Hono 4. |
| `src/domain/` | Evaluate hours, eligibility, prices, rejection reasons and state transitions using explicit inputs and a controllable clock. |
| `src/services/` | Use the authenticated context for restaurant-specific queries, transactions, revalidation, idempotency and concurrency checks. Confirmed proposals reuse the services for manual changes. |
| `src/index.ts`, `src/http/` | Authenticate callers, restrict input fields and map responses and errors. [Hono Zod OpenAPI](https://hono.dev/examples/zod-openapi) exports OpenAPI 3 from the routes, including operation IDs, bearer authentication, headers and error responses. |
| `src/agent/` | Adapt the model API, validate calls against a fixed tool registry, bound execution and return inspectable results. The model has no database connection, general HTTP tool or confirmation tool. |
| `contracts/`, `web/` | `pnpm generate` exports OpenAPI offline and generates TypeScript types and a fetch client with Orval. The panel shares authentication and error handling across views. |

## 4. Database design

Business entities use UUIDs, timestamps use `timestamptz` and monetary amounts use integer euro cents. Every table except `restaurants` includes `restaurant_id`. Services require a restaurant context. [Composite foreign keys](https://www.postgresql.org/docs/current/ddl-constraints.html) include the restaurant ID and reference matching primary or unique keys.

| Table | Fields and constraints |
| --- | --- |
| `restaurants` | Restaurant ID and name. The server maps each demo token to one restaurant. |
| `restaurant_settings` | One row per restaurant with the ten settings in section 8, a version and an update timestamp. The seven-day JSONB schedule is validated and replaced as a unit. |
| `menu_items` | Name, description, unit price and availability. Unavailable items retain their records. Historical orders use their own snapshots. |
| `customers` | Customer ID and display name within the restaurant. |
| `quotes` | Immutable customer, method, priced item lines in JSONB, subtotal, fee, total, fulfillment time and creation time. Item IDs are checked at quote and submission. |
| `order_submissions` | Primary key on restaurant and idempotency key. The normalized input is stored in the order creation transaction for comparison on replay. |
| `orders` | Customer, quote, submission key, method, note, subtotal, fee, total, fulfillment time, status, version and creation time. Quote and submission references are each unique within a restaurant. |
| `order_items` | One row per item per order. Stores the item reference, name at purchase, unit price, quantity and line total. |
| `order_events` | Order, version, action, previous and new status, source, operator and time. Creation starts at version 1. Events are unique per order version and returned in version order. |
| `agent_proposals` | Random ID, restaurant, operator, kind, target, expected target version, proposal version, stored operation and before/after values, expiration and status. The kind determines whether an order ID is required. |

Database checks enforce nonnegative prices, fees, minimums and preparation times, positive quantities and versions, correct line arithmetic, total equal to subtotal plus fee, and zero pickup fees. Services validate cross-line totals, JSONB structure and legal transitions. The order history index covers restaurant ID, creation time and order ID. Line and event lookups use both restaurant and order IDs.

## 5. HTTP API

The table omits the `/api` prefix. The server derives the restaurant and operator from the bearer token. Every query, join, write, version check and proposal decision uses that context. Request bodies reject extra fields. Callers cannot set prices or totals on a cart, assign an order status or select an operator.

| Method and path | Purpose and inputs |
| --- | --- |
| `GET /restaurant`, `GET /settings` | Read the restaurant or its ten settings and current settings version. |
| `PATCH /settings` | Supply `expectedVersion` and a nonempty `patch` of writable fields. Validate the complete merged configuration. |
| `GET /menu-items`, `POST /menu-items`, `PATCH /menu-items/{id}` | List, create or edit menu items. Price, name and availability edits let reviewers check quote revalidation and historical snapshots. |
| `GET /customers`, `POST /customers` | List or create customers for this restaurant. |
| `POST /quotes` | Supply `customerId`, `method` and items with `menuItemId` and `quantity`. Receive a quote ID, priced lines, fee, totals and fulfillment time. |
| `POST /orders` | Send an `Idempotency-Key` header and a body containing `quoteId` and optional `note`. Creation returns 201. A successful replay returns 200 and the same order ID. |
| `GET /orders`, `GET /orders/{id}` | Sort by creation time and ID and optionally filter by customer or status. Details include snapshots, version, available actions and event history. |
| `POST /orders/{id}/actions` | Validate `action` and `expectedVersion` against the state machine and return the updated order. |
| `POST /agent/chat` | Return a message, structured outcome, sanitized tool trace and optional proposal. Chat cannot approve a change. |
| `POST /agent/proposals/{id}/confirm`, `POST /agent/proposals/{id}/reject` | Authenticate the operator and accept only the proposal ID and `expectedVersion`. Replacement parameters are forbidden. |

Errors include `code`, `message` and optional `details`. Invalid fields return 400 and authentication failures return 401. A missing resource and a resource in another restaurant both return 404. Business rejections return 422 with reasons. Price, retry, version and proposal conflicts return 409 with distinct error codes. Details are limited to data visible to this restaurant.

## 6. Correctness policies

### Hours and pricing

- Quotes, initial submissions and assistant diagnoses share the same ordering rules. Inputs include current settings, menu, method, an optional basket for diagnosis and one clock reading. Empty baskets, duplicate items, invalid quantities, unavailable or foreign items and overflowing amounts are rejected.
- Add preparation minutes to the UTC instant. Use `Intl.DateTimeFormat` to obtain the local weekday and time in the restaurant's IANA timezone. Only the fulfillment instant must fall within opening hours. This allows an order shortly before opening and accounts for elapsed time across daylight saving transitions.
- Each day is closed or has one window that includes the start and excludes the end. An earlier closing time extends into the following day. Check both today's window and yesterday's extension, including Sunday into Monday. Closing at `24:00` is valid. Equal endpoints are invalid. Use `00:00–24:00` for all day. Invalid changes leave the configuration and version intact.
- The minimum applies to the item subtotal. A delivery fee cannot make up the difference. Pickup fees are always zero. Taxes, discounts, stock adjustments and delivery address validation are outside scope. Quotes have no expiry, confer no price guarantee and can produce at most one order.

### Checkout transaction and retries

1. Authenticate and validate the submission. Normalize the quote UUID to lowercase and store a missing note as null. Preserve a supplied note exactly. Compare those two fields on replay because the quote already fixes the customer, method and items. Keys are scoped to a restaurant.
2. Claim the key with `INSERT ... ON CONFLICT DO NOTHING RETURNING` in a PostgreSQL `READ COMMITTED` transaction. If the key exists, use a **separate statement** to see the committed submission and order under [PostgreSQL visibility rules](https://www.postgresql.org/docs/current/transaction-iso.html). Matching input returns the original ID, even after closure, item withdrawal or order completion. A mismatch returns `409 IDEMPOTENCY_CONFLICT`.
3. For a new claim, load the restaurant's quote and customer. Lock settings first, then acquire [`FOR SHARE` row locks](https://www.postgresql.org/docs/current/explicit-locking.html) on the selected menu items in ID order. Read the clock after acquiring the locks and revalidate. Menu and settings edits cannot split validation from persistence. No transaction waits for model output or operator review.
4. Reject an ineligible order with the specific reason. If eligible but the total changed, return `409 PRICE_CHANGED`, both totals and instructions to review a fresh quote. Otherwise use current line details, fee, fulfillment time and auto-accept policy.
5. Commit the order, line snapshots and creation event with the claim. A unique constraint resolves different keys competing for the same quote. The loser receives `409 QUOTE_ALREADY_USED`. Any failed transaction rolls back all writes including its claim.

### Lifecycle and optimistic concurrency

| Current status | Allowed actions and outcomes |
| --- | --- |
| New order | Enter `pending` or `accepted` according to auto-accept. |
| `pending` | `accept → accepted`, `reject → rejected`, `cancel → cancelled` |
| `accepted` | `complete → completed`, `cancel → cancelled` |
| `rejected`, `cancelled`, `completed` | Terminal. No further actions are allowed. |

Settings edits and order actions require the observed `expectedVersion`. The conditional update matches the restaurant and version and increments the version once. Order actions also match the source status and append an event in the same transaction. An invisible record returns 404. A stale write returns `409 VERSION_CONFLICT` with the current version and instructions to reload and review. A single settings version protects the full configuration, even when operators edit different fields. Pausing orders or closing the restaurant leaves existing orders manageable.

## 7. Assistant tools and operator confirmation

A small adapter uses Worker `fetch` for OpenAI function calling. Only the server reads `OPENAI_API_KEY` and `OPENAI_MODEL`. The key stays out of the browser and tool arguments. The live traces identify the tested model. Deterministic assistant tests replace the model's call sequence while retaining argument validation, tools, services and PostgreSQL.

| Tool | Capability and constraints |
| --- | --- |
| `diagnose_ordering(method, items?)` | Read settings and menu availability in one snapshot. Check switches, local fulfillment time and item availability. A supplied basket also allows a subtotal check. Without a basket the assistant can report the minimum but cannot claim a particular order fell short. |
| `get_settings()` | Read the current settings and version for inspection or a proposed change. |
| `get_order(orderId)` | Require the full ID in the current message. Return only the authorized order's ID, status, version, method, total and allowed actions. |
| `propose_settings_change(patch)` | Validate the requested fields against the version read during this turn. Return the previous and proposed values. The assignment example changes only the delivery minimum to 2,000 cents and the fee to 350 cents. |
| `propose_order_action(orderId, action)` | Require prior inspection of the same order and a valid action. Include its ID and the current and proposed statuses. |
| `request_clarification(missing)` | Ask about the missing target, method, items, action or value. End the turn. The next message must include the complete request. |
| `report()` | Show the most recent authorized read in this turn, or request clarification if there is no result. |

**Permissions.** Tools may read business data or save a pending proposal. The server controls identity and observed versions. The model cannot select a restaurant, designate an approver or call arbitrary APIs. It is instructed to clarify ambiguous targets, amounts, methods and actions. The server checks tool arguments and requires full order and item IDs in the message. Stored notes, descriptions, names and customer details are omitted from model context. The panel displays differences computed by the server so the operator can catch interpretation errors.

**Confirmation.** A turn can propose one operation. The server stores its immutable parameters, owner, restaurant, target, observed version and ten-minute expiry. The operator can confirm in the panel or through an authenticated endpoint. A chat message or forged tool call cannot confirm a proposal. A conditional update checks the restaurant, initiating operator, pending status, expiry and proposal version. The winning decision increments the proposal version. Confirmation also applies the stored operation against the observed target version in the same transaction. Expiry is rechecked after possible lock waits. A stale target rolls back the transaction and returns 409 with instructions to request a new proposal. Repeated or competing decisions cannot execute twice.

**Execution and evidence.** Each turn permits up to four serial model requests with one tool per step, repeat detection and a 30-second model deadline. A tool failure stops the turn and preserves its error code and completed steps. The server builds outcomes and receipts from validated results. The panel exposes tool names, sanitized arguments, results, errors and decision outcomes. Credentials, private customer fields and model reasoning are excluded. A lost response can still leave the operator uncertain about a write. The panel directs the operator to check the current state.

## 8. Requirements and acceptance checks

Line references point to the [assignment](backend_ai_agent_assignment_odyssey_v2.md). The IDs below identify tests and delivery checks. Phase 2 established HTTP and domain behavior. Phase 3 reused the rejection and authorization cases for the assistant. Tests compare structured outcomes, persisted rows and invariants without relying on exact assistant wording.

| Required scenario | Checks |
| --- | --- |
| Line 81. Rejection and accurate diagnosis | S01–S08, B01, A01 |
| Line 82. Menu or settings change after a quote | B02, B03, B06, S09, S10 |
| Line 83. One order on retry and a conflict for changed input | B04, B05 |
| Line 84. Cross-restaurant requests and tools | I02, B07, A04 |
| Line 85. Ambiguity, unconfirmed proposals and exact execution | A02–A05 |
| Line 86. Honest tool failure reporting | A06 |
| Lines 63–71. Concurrent Updates | C01, A05 |

### Environment, data and contracts (lines 11–19, 73–77 and 90–92)

- [x] I01. Migrate an empty database and run setup twice. Check the two token mappings, distinct settings, customers, menu items, historical orders, snapshots and event counts.
- [x] I02. Query PostgreSQL through the Worker and roll back a test write. Check that the database rejects negative amounts, invalid quantities, cross-restaurant foreign keys and duplicate events.
- [x] I03. Refuse a missing or shared test database or an invalid test database name before migration or cleanup. Verify that the development data is unchanged. Repeat in Phase 5 as part of D03.
- [x] I04. Check 16 business operations, authentication, the idempotency header, conflict responses, reproducible OpenAPI and Orval output, frontend types and the production build.

### Ten restaurant settings (lines 21–36)

The tests start with a controlled clock and an eligible basket. They vary the relevant settings, check quotes and first submissions, and inspect stored orders and history where applicable.

| ID | Field | Acceptance criterion |
| --- | --- | --- |
| S01 | `acceptingOrders` | Disabling orders blocks both methods while existing orders still accept legal actions. |
| S02 | `pickupEnabled` | Disabling pickup leaves delivery available. |
| S03 | `deliveryEnabled` | Disabling delivery leaves pickup available. |
| S04 | `timezone` | The same instant and hours can produce different decisions in two timezones. Cover the skipped and repeated hours at daylight saving transitions. |
| S05 | `weeklyHours` | Include opening time and exclude closing time. Cover closed days, all-day service, overnight windows, Sunday into Monday and the exact end of an overnight window. |
| S06 | `preparationMinutes` | Accept fulfillment exactly at opening and reject it exactly at closing. Cover zero minutes, midnight and a fresh clock reading at submission. |
| S07 | `pickupMinimumCents` | Reject a pickup subtotal one cent below the minimum and accept equality. Delivery remains unaffected. |
| S08 | `deliveryMinimumCents` | Reject a delivery subtotal one cent below the minimum even when the fee covers the difference. Accept equality and preserve pickup eligibility. |
| S09 | `deliveryFeeCents` | Apply the fee once for delivery and zero times for pickup. Check snapshots and totals. |
| S10 | `autoAccept` | Create accepted or pending orders with matching initial events. Existing order history remains unchanged. |

### Ordering and concurrency (lines 38–47, 63–71 and 81–84)

- [x] B01. Price a multi-item basket in integer cents. Reject empty carts, duplicate lines, nonpositive or fractional quantities, overflow, forged prices and unknown or unavailable items without creating orders or events.
- [x] B02. After a price or delivery fee change, show both totals and require review. Verify that a fresh quote can succeed. Recheck availability, hours, minimums and method switches on submission.
- [x] B03. After checkout, change the item name, price and delivery fee. Verify that order details retain the original lines, customer history retains the totals and the subtotal and fee reconcile.
- [x] B04. Exercise valid and invalid actions, terminal states and direct status assignment. Each successful action adds exactly one version and event. A forced event insertion failure rolls back the transaction.
- [x] B05. Repeat submissions sequentially, concurrently and after ordering is paused. Check one order, one set of lines and one creation event. A changed note or quote under the same key returns 409. Different restaurants can reuse a key. Different keys competing for one quote still produce one order.
- [x] B06. Verify the full configuration and version after invalid timezones, malformed schedules, negative values and mixed valid and invalid patches. Interleave price or settings edits with checkout to check that the result reflects a consistent state.
- [x] B07. Exercise missing and invalid tokens, foreign resources, spoofed ownership, lists and nested references. Check responses for disclosure and verify the other restaurant's data remains unchanged.
- [x] C01. Use separate connections to edit the same settings version or act on the same order version. One writer succeeds and the other receives an actionable 409. Check a single version increment, no extra events and the ability to retry after refreshing.

### Assistant and confirmation (lines 49–61 and 81–88)

- [x] A01. Script the tool sequence and check real data for paused orders, disabled delivery, closed hours, no available items, one unavailable item, a missed minimum and multiple blockers. Include a healthy restaurant and a diagnosis without a basket.
- [x] A02. Check that ambiguous requests such as “Change the minimum” and “Cancel that order” lead to clarification. Pending proposals, chat approval attempts, forged tools and instructions in stored free text must leave business data untouched.
- [x] A03. Request a €20 delivery minimum and a €3.50 fee with pickup unchanged. Compare the proposed values and full settings rows. Only those two fields, the version and the update timestamp may change.
- [x] A04. Inspect an order and propose cancellation. Check one new event after confirmation. A terminal order, expired or rejected proposal, tampering or foreign order or proposal must have no unauthorized effect. Apply the same permissions and rules as the manual API.
- [x] A05. Reject stale confirmations after a manual edit. Race two confirmations and a confirmation against a rejection. Verify that a transaction failure or expiry during a lock wait rolls back both business data and the proposal decision.
- [x] A06. Inject tool errors, provider timeouts, invalid arguments and repeated calls. Check visible failure reasons, call limits, absence of false success and exclusion of credentials and customer details from traces.

### Reproducibility and asynchronous review (lines 3–15 and 73–101)

- [x] D01. Run `pnpm test` without model credentials. Use injected clocks, Hono requests, PostgreSQL and deterministic model calls. Migrate and reseed a dedicated test database, serialize files and coordinate competing connections with database locks.
- [x] D02. Run `pnpm eval:live` with seeded fixtures and a real model. Display the proposed change and wait for explicit operator approval. Preserve [diagnosis](traces/diagnosis.json), [confirmed change](traces/confirmed-change.json) and [clarification](traces/clarification-or-failure.json) with the model ID, sanitized calls, outcomes and confirmation evidence. If credentials are unavailable, report the live check as unverified. Deterministic tests never produce these files.
- [x] D03. Reproduce setup, startup, API examples, panel checks, tests, generation and build from a clean directory. Check conflicts, restaurant switching, rejection and confirmation. Verify migrations, seeds, generated artifacts, lockfile and configuration templates and scan for sensitive information.
- [x] D04. Document the design, concurrency tradeoffs, time, limitations and unfinished work. Include two examples of human direction and coding-agent verification.

## 9. Phase 1 verification

**December 18, 2026 · About 13 minutes.** This interval included toolchain installation and repeat checks. It excludes initial planning and time awaiting review. The WSL environment used a local `./.local/pnpm` wrapper in an ignored directory. Reviewers can use the standard tools listed in the README.

- With `pnpm dev:api` running, `GET /health` queried the development database and returned 200. The test entry point rolled back a write in workerd, verified zero remaining rows and checked timezone conversion.
- Repeated `pnpm run setup` runs succeeded. The two restaurants had six items, two customers, four orders, four snapshot lines and seven events. A second pair of fresh databases produced matching business records. The development data digest was unchanged after tests.
- `pnpm typecheck` and `pnpm db:check` passed. `pnpm db:generate` found no schema differences. Both the workspace and a clean directory passed 15 tests across three files. The clean installation used the lockfile and cached dependencies offline, without the workspace's environment files.
- The local pnpm cache also contained test files. Restricting Vitest to `tests/**/*.test.ts` excluded those copies from the count.

Phase 1 was approved. The original 15 tests were retained. Local checkpoint `4415b40`.

## 10. Phase 2 verification

**December 18, 2026 · About 14 minutes.** The interval covered the preceding checkpoint, implementation, tests and documentation. A scan of 30 files before the Phase 1 commit found no credentials, local environment files, toolchain binaries or database runtime data. The database artifacts comprised the SQL migration and its Drizzle metadata.

- Hono exposed 13 business operations. The server selected the restaurant from the demo token. Quotes and submissions shared eligibility and pricing rules, with a limit of 100 distinct items per basket. The state machine, settings validation and version checks were reusable by assistant tools.
- Two connections issued requests while a third held a lock. The test verified that PostgreSQL saw both waiting writers before releasing the lock. For both settings and order edits, one request succeeded and the other received 409 with a current version and refresh instructions. Replays produced one order. Checkout waited for uncommitted menu and settings edits and rechecked the committed result.
- A forced failure on the final event insert left no submission claim, order, line or status change. An independent connection compared business tables before and after the transaction. The isolation checks also verified both restaurants' stored data after unauthorized requests.
- An early test incorrectly expected an unchanged total to guarantee eligibility. The new subtotal was 1,450 cents, below the 1,500-cent minimum. The revised case checks for 422, lowers the minimum to 1,450 and verifies that checkout uses current details while preserving the original quote.
- All 62 tests across nine files passed, including 47 new cases. The development data digest was unchanged. Nine concurrency and Worker contract cases passed three consecutive runs. Concurrent Worker requests covered checkout, order actions and settings updates. The README example succeeded against an isolated database.
- `pnpm typecheck`, `pnpm db:check` and `git diff --check` passed. Repeated `pnpm openapi` runs produced identical files matching the Worker's `/openapi.json`.

Phase 2 was approved. Local checkpoint `cb58492`.

## 11. Phase 3 verification

**December 18, 2026 · About 19 minutes.** The initial 15 minutes included Phase 2 verification, its checkpoint, implementation, tests and documentation. Follow-up checks took about two minutes each for quota handling and live evaluation.

- The previous 62 tests passed before the checkpoint. Adding 29 tests brought the first run to 91 passing cases in 13 files. The development data digest was unchanged.
- A live quota error led to four tests covering HTTP 429 codes and redaction of account details. All 95 tests passed in 24.40 seconds.
- The assistant could read, diagnose, clarify, report or save a pending proposal. The server bound target versions to authorized reads. Neither tools nor chat could approve a proposal. Stored notes, descriptions, names and customer details stayed out of model context and traces.
- Separate authenticated routes invoked `src/services/confirmation.ts`. PostgreSQL checks covered no business changes before approval, exact changes afterward, cross-restaurant denial, expiry, stale versions and rollback after a history write failed. Two confirmations, confirmation against rejection, and manual editing against confirmation each produced one winner. Two concurrent HTTP confirmations also ran in workerd.
- Type checking, Drizzle checks and Git whitespace checks passed. Regeneration preserved the contract hash. The Worker returned 200 for health and served the matching contract with the original 13 operations and three new ones.
- Once API quota was available, `gpt-4.1-mini` initially inspected settings for a delivery diagnosis. The evaluator caught the unexpected `inspected` outcome. The coding agent clarified when to diagnose and when to inspect. Type checking passed and all 95 tests passed again in 23.27 seconds.
- The next `pnpm eval:live` run identified disabled delivery and closure at the fulfillment time. The model asked whether an ambiguous minimum applied to pickup or delivery. After explicit operator approval, Olive's delivery minimum changed from €15 to €20 and its fee from €2.50 to €3.50. The settings version advanced from 1 to 2. Pickup and all other business fields stayed unchanged. The script wrote the three sanitized traces and exited with code 0.

Phase 3 was approved. Local checkpoint `bfbed8b` contains the 95 tests and the three live traces.

## 12. Phase 4 verification

**December 18, 2026 · About 17 minutes for the initial work.** This includes about ten minutes during which the operator's decision was pending and other checks ran in parallel. The backend, existing tests, API contract and Phase 3 traces remained unchanged.

- Chromium exercised the panel against Vite, the local Worker and isolated PostgreSQL. A single save changed all ten settings, including overnight hours and closed days. Each field was checked. An invalid timezone returned 400 and preserved the settings. A stale save after an external update returned 409. Reloading showed the latest values.
- Order checks covered item snapshots, copying the full ID, acceptance and an appended history event. Terminal orders had no action buttons. Switching restaurants removed the previous restaurant's data and pending cards. A foreign order returned 404 over HTTP and `NOT_FOUND` through the assistant.
- A live panel diagnosis identified disabled delivery and closure at fulfillment. Advancing the browser clock triggered the expiry message and removed confirmation controls. Browser interception simulated a connection failure. Rapid double clicks on Save and Send issued one request each.
- The browser checks compared the proposed changes from `gpt-4.1-mini` with the original values and persisted state. Two Olive proposals against the same version received no operator approval and neither executed during its lifetime. Phase 3 already contained a live example of an approved operation.
- A separate run used deterministic calls from `tests/agent/worker.ts` with real Hono routes, authentication, PostgreSQL and browser controls. Rejecting a Luna proposal returned 200 and preserved settings. Two proposals targeted version 1. The first confirmation returned 200 and a fresh read showed version 2 with the delivery fee reduced from €4 to €3.50. The second returned 409 with no further change.
- Repeating `pnpm generate` preserved the OpenAPI and Orval file hashes. Type checking, the production build and Git whitespace checks passed. Vitest passed 95 tests in 13 files in 24.36 seconds. Browser checks ran separately. The build scan found no local secrets. Read-only checks verified the panel and health endpoint after restoring the regular development Worker.

### Additional browser verification

On December 18, the coding agent ran seven additional scenarios using separate ports, isolated PostgreSQL, a live model and Chinese-language requests in the panel. The operator reviewed and authorized three specific proposals for this run. The coding agent exercised the confirmation buttons and checked the results with SQL.

1. Both restaurants received 404 when requesting the other's order.
2. Manually increasing Olive's delivery minimum from €15 to €18 left Luna's at €22.
3. Diagnosis identified disabled delivery at Luna and a fulfillment time before opening.
4. Generating Olive's proposal left the persisted minimum at €18.
5. Confirming it displayed €20 and version 3. The remaining business fields were unchanged.
6. Luna's proposal would have changed €22 to €26. A manual change to €24 came first. Confirmation returned `409 VERSION_CONFLICT`. The minimum remained €24 at version 2, and the proposal remained pending at version 1.
7. Confirming cancellation of Olive's order ending in `000041` changed its status from pending to cancelled, added one agent cancellation event, preserved the snapshots and removed further actions.

The reviewer confirmed that all seven scenarios passed and approved Phase 4. Local verification script and screenshot timestamps suggest roughly two additional minutes for this run. Local checkpoint `f2c1d2a`.

## 13. Phase 5 verification

**December 18, 2026 · About 13 minutes.** The interval included the Phase 4 checkpoint, independent review, regression tests, two clean installations and documentation.

- After reviewing the assignment, plan, README, code and tests, the coding agent created the Phase 4 checkpoint. The original 95 tests passed. Further checks reproduced decisions completing after expiry during lock waits, inconsistent diagnosis reads, invented item IDs, partial order ID matches and malformed Unicode causing a 500 or silent data changes. The fixes added five tests. Authenticated responses also disable caching.
- The first clean installation downloaded 287 packages into an empty store. The default ports were occupied, so an isolated Compose project used 56432 and 56433 with the two-URL setup path. Two pairs of empty databases underwent repeated setup. The ten development tables had identical contents across installations and remained unchanged after tests. The second installation used only the submission files and the dependency cache.
- Both complete runs passed 100 tests across 13 files without model credentials. The last run took 30.67 seconds. Separate runs passed all 20 concurrency and confirmation cases, 37 assistant cases and one Worker smoke test. These counts overlap the full suite. Type checking, migration checks, OpenAPI export, Orval generation and the frontend build passed. The generated contract and client matched the repository byte for byte.
- A local Worker and Vite served the README example, Orval retries and Chromium checks. Delayed responses from the previous restaurant did not restore its settings or proposals after a switch. A deterministic test Worker generated proposals. The regular Worker handled rejection, confirmation and stale-version conflicts. Offline replay of the Phase 3 tool calls reproduced the recorded results without making paid calls or changing the trace files.
- The final audit covered the environment templates, Git history, candidate paths, local logs and built assets. The reviewer approved Phase 5 based on the verification report. See [AUDIT.md](AUDIT.md) for individual findings.

### Time accounting

The first four phases account for approximately 65 minutes. Phase 5 brings the sum of the recorded intervals to **about 78 minutes**, including the overlapping authorization wait in Phase 4. The estimates exclude initial planning, gaps between reviews and subsequent submission preparation. Human effort was not timed separately. The records do not establish total human hours. See [ENGINEERING.md](ENGINEERING.md) for the breakdown and the distinction between human review and coding-agent work.
