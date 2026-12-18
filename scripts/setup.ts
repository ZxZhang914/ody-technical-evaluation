import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { withDatabase } from '../src/db/client'
import { databaseUrl, testDatabaseUrl } from './env'
import { seed } from './seed'

const dev = databaseUrl()
const test = testDatabaseUrl()
const migrations = { migrationsFolder: 'drizzle' }

await withDatabase(dev, async db => {
  await migrate(db, migrations)
  await seed(db)
})
await withDatabase(test, db => migrate(db, migrations))
console.log('Development database migrated and seeded. Test database migrated.')
