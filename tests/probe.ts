import { sql, TransactionRollbackError } from 'drizzle-orm'
import { withDatabase } from '../src/db/client'
import app from '../src/index'

// This route exists only in the test entry point.
app.get('/probe', async (c) => {
  const result = await withDatabase(c.env.HYPERDRIVE.connectionString, async db => {
    await db.execute(sql`create temporary table probe (id integer)`)
    try {
      await db.transaction(async tx => {
        await tx.execute(sql`insert into probe values (1)`)
        tx.rollback()
      })
    } catch (error) {
      if (!(error instanceof TransactionRollbackError)) throw error
    }
    return db.execute(sql`select current_database() as name, count(*)::int as remaining from probe`)
  })
  const hour = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', timeZone: 'Europe/Paris' })
  return c.json({ ...result.rows[0], runtime: navigator.userAgent, localHour: hour.format(0) })
})

export default app
