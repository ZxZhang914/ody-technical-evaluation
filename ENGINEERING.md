# Engineering notes

Odyssey runs locally with two seeded restaurants. The [README](README.md) gives setup and verification commands. The [audit](AUDIT.md) maps the assignment to implementation and test evidence.

## Decisions and tradeoffs

One TypeScript Worker serves the API and the assistant. Drizzle defines the tables, drizzle-zod derives the basic field types, and strict input schemas limit what a caller can write. Hono exports OpenAPI for Orval. Regenerating and comparing the client catches interface drift, while domain and database tests check rules the contract cannot express.

Each authenticated API request uses one PostgreSQL connection. This keeps transactions on the same session and makes lock behavior observable. Chat holds a connection during model calls, but no transaction spans a model call or human review. A busy deployment would need limits on concurrent connections and long-running requests.

All prices are integer euro cents. The minimum applies to the item subtotal. Eligibility uses the instant after preparation, converted to the restaurant's local weekday and time. A window includes its start and excludes its end. After midnight, the previous day's overnight window can still be open. Adding elapsed minutes before conversion avoids inventing a local time in the spring DST gap.

## Restaurant isolation

The [bearer mapping](src/demo.ts) supplies both restaurant and operator. Every service scopes its reads and writes, including nested line, event, retry and proposal lookups. Composite foreign keys reject mismatched restaurant references. The panel remounts its workspace on a token switch, cancels stale reads and receives private, non-cacheable API responses. Switching does not undo a request already sent.

The database trusts the application for read isolation. There is no row-level security. The public demo tokens let a reviewer act as either operator, so this setup belongs on loopback.

## Checkout and idempotency

Inside a [read-committed transaction](src/services/checkout.ts), an insert claims the idempotency key for one restaurant. A competing insert waits for the winner. If the claim already exists, the next SQL statement can see the committed input and receipt. The service compares the normalized quote UUID and exact note, with an omitted note stored as null. An identical retry returns the original ID even after closing. Changed input returns a conflict.

For a new claim, the service verifies the quote and customer. It locks the settings row first, then the selected menu items in ID order. With the shared locks in place, it reads the clock and recalculates the order. Ineligibility stops checkout. A changed total requires a fresh quote and review. With an unchanged total, the order captures the current item names, prices, fee and fulfillment time. The original quote is immutable.

The claim, order, line snapshots and creation event commit together. A per-restaurant unique quote constraint resolves competing keys. Any failure releases the new claim. The cost is contention with menu and settings writers, plus storage for successful retries and unused quotes.

## Concurrent Updates

Settings and orders each carry an integer version. A write must match the authenticated restaurant and observed version. Order actions must also match the observed status and pass the state machine. The successful write increments the version and an order action appends its event in the same transaction. History reads stop at the order version already read. A losing writer receives HTTP 409 with the current version and a refresh instruction.

One version covers all settings, so edits to different fields can conflict. Operators review the whole configuration before retrying. Menu edits have no version check, but checkout locks and revalidates menu rows. [Contention tests](tests/contend.ts) observe waiting PostgreSQL connections before releasing a lock.

## Tool and confirmation boundaries

The model can diagnose ordering, read settings or one order, propose a settings patch or order action, ask a question, or report a read. Narrow tools keep SQL, credentials, arbitrary network requests and approval out of the model's reach. Diagnosis uses a read-only repeatable-read transaction so settings and availability describe one snapshot. The server requires full order and basket item IDs in the current message. It sends only the operational fields needed for the task and omits stored free text from model context.

The server takes the target version from a read in the current turn. It validates the patch or transition and saves the exact operation, old values, owner and ten-minute deadline. A [separate decision](src/services/confirmation.ts) checks ownership, pending status, proposal version and expiry. Confirmation uses the same service as a manual edit within the decision transaction. A stale target, failed history insert or expiry during a lock wait rolls everything back. A stale proposal can remain pending but cannot overwrite the newer target.

The server renders the reply from validated results. A failure ends the turn. The loop permits four serial model calls, detects repeats and sets a 30-second model deadline. Language interpretation can still be wrong. Review the target, amounts and action before confirming. There is no automatic recovery if a decision commits and its HTTP response is lost.

## How I directed and verified coding-agent output

I split the work into five phases with acceptance criteria and approved each phase only after reviewing its verification report. A coding agent wrote the code, chose the specific test techniques and ran the checks. The OpenAI model inside the application is a separate component that selects tools at runtime.

I set the main boundaries before implementation:

- **Concurrent Updates as the challenge.** Agent proposals wait for human review, so another operator can change the target in the meantime. I wanted the selected challenge to protect that path. One version check covers manual settings edits, order actions and proposal confirmations alike.
- **Proposals separate from execution.** The model may only read data or save a pending proposal. Confirmation goes through a separate authenticated route that calls the same service as a manual edit. I checked that the model's seven tools contain no confirm or reject operation, so it cannot approve its own action.
- **Verification constraints.** Ordinary tests had to pass against an isolated database without model credentials. Phase 5 changes were limited to targeted fixes with regression tests.

### 1. Check a stale proposal against a later edit

For an additional Phase 4 run, I designed seven browser scenarios with a live model and Chinese-language requests. One targeted the case the version check exists for. The assistant proposed raising Luna's delivery minimum from €22 to €26. As I specified, the coding agent first set the minimum to €24 through the settings form, acting as a second operator, and then tried to confirm the older proposal. The confirmation had to fail without touching the newer value. I authorized the three proposals in the run. The coding agent drove the panel and queried PostgreSQL, and I checked each response and query result against the expected state. The server returned `409 VERSION_CONFLICT`. The database kept €24 at version 2, and the proposal stayed pending at version 1. I approved Phase 4 after all seven scenarios passed. The [phase log](PLAN.md#additional-browser-verification) records the run, and [A05](tests/agent/confirmation.test.ts) covers stale targets automatically.

### 2. Audit the suite after it passed

At the end of Phase 4, all 95 tests passed. I did not treat that as done. I asked for an independent review focused on stale proposals, transaction boundaries and concurrent confirmations, where a check at request entry can miss an interleaving. The review found that gap: expiry was checked when a decision started, not after it waited for a lock. The coding agent held a PostgreSQL lock, verified that a decision was blocked and advanced the injected clock to expiry. Both confirmation and rejection returned 200 in separate runs, so a decision could commit after its proposal expired. I kept the fix narrow: [deadline checks](src/services/confirmation.ts) after each potential wait, plus [regression cases](tests/agent/confirmation.test.ts). Both decisions now return 409. Independent database reads verify that the proposal, order and history remain unchanged. The same review found four smaller input and snapshot issues, listed in the [phase log](PLAN.md#13-phase-5-verification). The suite now has 100 tests.

## Development time

I spent **about 5 hours** in total on planning, directing the coding agent, reviewing each phase and manual testing. The coding agent's recorded execution time, including automated checks, was about 78 minutes across the five phases. The [phase log](PLAN.md#time-accounting) breaks that down by phase. The original plan estimated 6–8.5 hours.

## Limitations and unfinished work

The three retained live examples cover diagnosis, clarification and a settings change. Order cancellation has deterministic database coverage and a recorded Phase 4 browser check. The trace files contain application observations without provider attestation. The panel has no durable chat history or proposal inbox. Quotes, retry keys and proposals have no cleanup job. Automatic rejection and uncertain-outcome recovery were the two unselected challenges. No production deployment, payment handling or scheduled fulfillment is included.
