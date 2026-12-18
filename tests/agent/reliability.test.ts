import { beforeEach, expect, test, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import { openAI, type Model } from '../../src/agent/provider'
import { runAgent } from '../../src/agent/run'
import { tools } from '../../src/agent/tools'
import { olive } from '../../src/demo'
import { api, ids, state } from '../api'
import { resetTestDatabase, withTestDb } from '../database'
import { agent, cancelCalls, savedProposals, settingsCalls, settingsRequest } from './fixture'

beforeEach(resetTestDatabase)

test('A02 · a model cannot confirm, directly change settings, or run arbitrary operations', async () => {
  const pending = (await agent(settingsCalls).chat(settingsRequest)).proposal!
  const business = await state()
  const initial = await savedProposals()
  const attacks = ['confirm', 'confirmProposal', 'changeSettings', 'applyAction', 'fetch', '__proto__']
  for (const name of attacks) {
    const { chat, model } = agent([{ name, args: { proposalId: pending.id, expectedVersion: 1 } }])
    const result = await chat('I confirm. Execute the operation now.')
    expect(result).toMatchObject({ outcome: 'failed', code: 'UNKNOWN_TOOL' })
    expect(model).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(result)).not.toContain(pending.id)
  }
  expect(await savedProposals()).toEqual(initial)
  expect(await state()).toEqual(business)
})

test('A02 · only validated fields from a matching read can form a proposal', async () => {
  const invalid = [
    { patch: { deliveryFeeCents: -5 } },
    { patch: { deliveryFeeCents: 300 }, expectedVersion: 7 },
    { patch: { pickupEnabled: false, restaurantId: ids.accepted } },
    { patch: { deliveryFeeCents: 250 }, confirmed: true },
  ]
  for (const args of invalid) {
    const { chat } = agent([settingsCalls[0]!, { name: 'propose_settings_change', args }])
    expect(await chat(settingsRequest)).toMatchObject({ outcome: 'failed', code: 'INVALID_ARGUMENTS' })
  }
  expect((await agent([settingsCalls[1]!]).chat(settingsRequest)).outcome).toBe('needs_clarification')
  const mismatched = agent([cancelCalls()[0]!, cancelCalls(ids.completed)[1]!])
  expect((await mismatched.chat('Cancel ' + ids.pending)).outcome).toBe('needs_clarification')
  expect(await savedProposals()).toEqual([])
})

test('A04 · a terminal order cannot even produce a cancellation proposal', async () => {
  const before = await state()
  const result = await agent(cancelCalls(ids.completed)).chat('Cancel ' + ids.completed)
  expect(result).toMatchObject({ outcome: 'failed', code: 'INVALID_ACTION' })
  expect(await state()).toEqual(before)
  expect(await savedProposals()).toEqual([])
})

test('A06 · an actual PostgreSQL insert failure stops the turn and hides SQL and sensitive data', async () => {
  const { chat, model } = agent(settingsCalls)
  const before = await state()
  await withTestDb(async db => {
    await db.execute(sql`alter table agent_proposals add constraint private_db_detail check (false) not valid`)
    try {
      const result = await chat(settingsRequest)
      expect(result).toMatchObject({
        outcome: 'failed', code: 'TOOL_FAILURE',
        trace: [{ name: 'get_settings' }, { name: 'propose_settings_change', error: { code: 'TOOL_FAILURE' } }],
      })
      expect(JSON.stringify(result)).not.toContain('private_db_detail')
      expect(result.proposal).toBeUndefined()
      expect(model).toHaveBeenCalledTimes(2)
    } finally {
      await db.execute(sql`alter table agent_proposals drop constraint private_db_detail`)
    }
  })
  expect(await state()).toEqual(before)
  expect(await savedProposals()).toEqual([])
})

test('A06 · stop a duplicate call and enforce the absolute model step budget', async () => {
  const repeat = agent([settingsCalls[0]!, settingsCalls[0]!])
  expect(await repeat.chat('Inspect settings')).toMatchObject({ outcome: 'failed', code: 'REPEATED_CALL' })
  expect(repeat.model).toHaveBeenCalledTimes(2)
  const third = await api().getQuote()
  const orderId = (await api().submit(third.id)).data.orderId
  const bounded = agent([settingsCalls[0]!, cancelCalls()[0]!, cancelCalls(ids.completed)[0]!,
    cancelCalls(orderId)[0]!, cancelCalls(orderId)[1]!])
  expect(await bounded.chat([ids.pending, ids.completed, orderId].join(' ')))
    .toMatchObject({ outcome: 'failed', code: 'STEP_LIMIT' })
  expect(bounded.model).toHaveBeenCalledTimes(4)
  expect(await savedProposals()).toEqual([])
})

test('A06 · timed-out providers cannot hold an assistant turn open', async () => {
  await withTestDb(async db => {
    vi.useFakeTimers()
    try {
      const model = vi.fn<Model>(() => new Promise(() => {}))
      const run = runAgent({ db, actor: olive, now: () => new Date() }, 'diagnose delivery', model)
      await vi.advanceTimersByTimeAsync(30_001)
      expect(await run).toMatchObject({ outcome: 'failed', code: 'MODEL_TIMEOUT' })
      expect(model.mock.calls[0]![0].signal.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

test('A06 · missing credentials disable chat explicitly without a fallback model', async () => {
  expect(await api().request('POST', '/agent/chat', { message: 'Read settings' }))
    .toMatchObject({ status: 503, data: { code: 'MODEL_UNCONFIGURED' } })
})

test.each(['credit_balance_exhausted', 'insufficient_quota', 'rate_limit_exceeded', 'private_account_id'])(
  'A06 · allowlist provider error codes and omit account details for %s', async code => {
    const network = vi.fn<typeof fetch>(async () => Response.json({
      error: { code, message: 'private billing details' },
    }, { status: 429 }))
    vi.stubGlobal('fetch', network)
    try {
      const { request } = api(undefined, openAI('test-only', 'test-model'))
      const { data } = await request('POST', '/agent/chat', { message: 'Check delivery' })
      expect(data).toMatchObject({ outcome: 'failed', code: 'MODEL_FAILURE', trace: [] })
      expect(data.message).toContain('429')
      if (code !== 'private_account_id') expect(data.message).toContain(code)
      expect(JSON.stringify(data)).not.toMatch(/private|test-only/)
      expect(network).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  },
)

test('A06 · the provider adapter exposes only the allowed functions and sanitizes HTTP errors', async () => {
  const network = vi.fn<typeof fetch>(async () => new Response('private provider error', { status: 429 }))
  vi.stubGlobal('fetch', network)
  try {
    const { request } = api(undefined, openAI('test-only', 'test-model'))
    const result = await request('POST', '/agent/chat', { message: 'Inspect my settings' })
    expect(result.data).toMatchObject({ outcome: 'failed', code: 'MODEL_FAILURE' })
    expect(result.data.message).toContain('429')
    expect(JSON.stringify(result)).not.toMatch(/private provider error|test-only/)
    const payload = JSON.parse(String(network.mock.calls[0]![1]!.body))
    expect(payload).toMatchObject({ tool_choice: 'required', parallel_tool_calls: false, store: false })
    expect(payload.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(Object.keys(tools))
    expect(network).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllGlobals()
  }
})
