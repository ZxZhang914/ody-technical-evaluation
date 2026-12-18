import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { testDatabaseUrl } from '../scripts/env'
import { seed } from '../scripts/seed'
import { withDatabase, type Database } from '../src/db/client'

export function withTestDb<T>(run: (db: Database) => Promise<T>) {
  return withDatabase(testDatabaseUrl(), run)
}

export async function resetTestDatabase() {
  const expected = new URL(testDatabaseUrl()).pathname.slice(1)
  await withTestDb(async db => {
    const { rows } = await db.execute(sql`select current_database() as name`)
    if (rows[0]?.name !== expected) throw new Error('Unexpected test database')
    await migrate(db, { migrationsFolder: 'drizzle' })
    await db.execute(sql`truncate table restaurants cascade`)
    await seed(db)
  })
}
