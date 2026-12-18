# Odyssey ordering

Phase 1 provides a local Cloudflare Worker, PostgreSQL migrations, demo data and integration tests. The only application route at this stage is `GET /health`. See [PLAN.md](PLAN.md) for the remaining work.

## Run locally

Use Node 24, pnpm 10 and Docker with Compose v2. The tested Node and pnpm versions are in `.node-version` and `package.json`. No Cloudflare account or model key is needed.

```sh
pnpm install --frozen-lockfile
pnpm run setup
pnpm dev:api
```

In another terminal, run `curl -fsS http://127.0.0.1:8787/health`. A successful database query returns `{"ok":true}`. Wrangler runs the Worker locally and connects directly to PostgreSQL via its local Hyperdrive binding. The binding ID is a local placeholder.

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
```

**The integration suite resets the test database's restaurant tables and dependent rows.** It checks the configured database name and the live connection before resetting fixtures. Tests use real PostgreSQL. `pnpm smoke:worker` runs just the local Workers runtime check, including a rolled-back write on the test database.

Persisted models live in [src/db/schema.ts](src/db/schema.ts). After a schema change, use `pnpm db:generate --name change_name`, review the generated SQL and metadata, then rerun setup.

## Demo data

The public local demo identifiers in [src/demo.ts](src/demo.ts) map to different restaurants. They are unsuitable for a public deployment.

| Demo bearer | Restaurant | Seeded behavior |
| --- | --- | --- |
| `demo-olive` | Olive Kitchen | Open all day in Paris, pickup and delivery, manual acceptance |
| `demo-luna` | Luna Night Café | 18:00–02:00 in New York, pickup only, automatic acceptance |

Each restaurant has a customer, two available dishes or drinks, one unavailable dessert, a completed order and an active order with snapshot lines and status history.
