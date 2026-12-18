import { expect, test, vi } from 'vitest'
import { unstable_dev } from 'wrangler'
import { testDatabaseUrl } from '../../scripts/env'
import { agentReply } from '../../src/http/schemas'
import { resetTestDatabase } from '../database'
import { state } from '../api'

test('A03/A05 · workerd separates chat from two competing authenticated HTTP confirmations', async () => {
  await resetTestDatabase()
  const before = await state()
  vi.stubEnv('CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE', testDatabaseUrl())
  vi.stubEnv('CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV', 'false')
  const worker = await unstable_dev('tests/agent/worker.ts', {
    local: true, port: 0, logLevel: 'error',
    experimental: { disableExperimentalWarning: true, watch: false },
  })
  try {
    const post = (path: string, body: object) => worker.fetch('/api/agent/' + path, {
      method: 'POST', headers: { authorization: 'Bearer demo-olive', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const response = await post('chat', { message: 'Set the delivery fee to €3.50' })
    expect(response.status).toBe(200)
    const { outcome, proposal } = agentReply.parse(await response.json())
    expect(outcome).toBe('needs_confirmation')
    expect(await state()).toEqual(before)
    const confirm = () => post('proposals/' + proposal!.id + '/confirm', { expectedVersion: proposal!.version })
    const decisions = await Promise.all([confirm(), confirm()])
    expect(decisions.map(r => r.status).sort()).toEqual([200, 409])
    expect((await state()).settings[0]).toMatchObject({ version: 2, deliveryFeeCents: 350 })
  } finally {
    await worker.stop()
  }
}, 30_000)
