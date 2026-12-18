import { existsSync } from 'node:fs'

if (existsSync('.env')) process.loadEnvFile()

function parseConnection(connection: string) {
  // Avoid including the connection string in a URL parser error or allowing a database override.
  const url = URL.parse(connection)
  if (!url || !['postgresql:', 'postgres:'].includes(url.protocol) ||
      !url.hostname || url.pathname.length < 2 ||
      [...url.searchParams.keys()].some(key => key !== 'sslmode')) {
    throw new Error('Expected a PostgreSQL URL with a database path and optional sslmode.')
  }
  return url
}

export function databaseUrl(env = process.env) {
  if (env.DATABASE_URL) {
    parseConnection(env.DATABASE_URL)
    return env.DATABASE_URL
  }
  if (!env.ODY_DEV_PASSWORD) throw new Error('No development database. Run pnpm run setup.')
  return `postgresql://ody_dev:${env.ODY_DEV_PASSWORD}@127.0.0.1:55432/ody_dev`
}

export function testDatabaseUrl(env = process.env) {
  const connection = env.TEST_DATABASE_URL ?? (env.ODY_TEST_PASSWORD &&
    `postgresql://ody_test:${env.ODY_TEST_PASSWORD}@127.0.0.1:55433/ody_test`)
  if (!connection) throw new Error('Missing test database. Run pnpm run setup.')

  const test = parseConnection(connection)
  const dev = new URL(databaseUrl(env))
  if (!/^\/[a-z0-9_]+_test$/.test(test.pathname) ||
      test.pathname === decodeURIComponent(dev.pathname)) {
    throw new Error('Use a separate PostgreSQL database with a name ending in _test.')
  }
  return connection
}
