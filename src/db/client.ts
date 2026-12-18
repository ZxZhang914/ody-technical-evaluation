import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Client } from 'pg'

export type Database = NodePgDatabase

export async function withDatabase<T>(connectionString: string, run: (db: Database) => Promise<T>) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 5000 })
  try {
    await client.connect()
    return await run(drizzle(client))
  } finally {
    await client.end()
  }
}
