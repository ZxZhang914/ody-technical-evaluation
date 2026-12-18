import { expect, test, vi } from 'vitest'
import { unstable_dev } from 'wrangler'
import { testDatabaseUrl } from '../scripts/env'

test('I02 · workerd connects to the test database and rolls back a Drizzle write', async () => {
  const url = testDatabaseUrl()
  vi.stubEnv('CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE', url)
  vi.stubEnv('CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV', 'false')
  const worker = await unstable_dev('tests/probe.ts', {
    local: true, port: 0, logLevel: 'error',
    experimental: { disableExperimentalWarning: true, watch: false },
  })
  try {
    const health = await worker.fetch('/health')
    expect(await health.json()).toEqual({ ok: true })
    const response = await worker.fetch('/probe')
    expect(await response.json()).toEqual({
      name: new URL(url).pathname.slice(1),
      runtime: 'Cloudflare-Workers',
      remaining: 0,
      localHour: '01',
    })
  } finally {
    await worker.stop()
    vi.unstubAllEnvs()
  }
}, 30_000)
