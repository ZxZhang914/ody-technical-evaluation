import { OpenAPIHono } from '@hono/zod-openapi'
import { sql } from 'drizzle-orm'
import { withDatabase } from './db/client'

type Bindings = { HYPERDRIVE: { connectionString: string } }

const app = new OpenAPIHono<{ Bindings: Bindings }>()

app.get('/health', async (c) => {
  try {
    await withDatabase(c.env.HYPERDRIVE.connectionString, db => db.execute(sql`select 1`))
    return c.json({ ok: true })
  } catch {
    return c.json({ ok: false }, 503)
  }
})

export default app
