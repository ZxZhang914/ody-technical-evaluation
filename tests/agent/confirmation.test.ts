import { sql } from 'drizzle-orm'
import { beforeEach, expect, test } from 'vitest'
import { agentProposals } from '../../src/db/schema'
import { olive } from '../../src/demo'
import { api, ids, state } from '../api'
import { contend } from '../contend'
import { resetTestDatabase, withTestDb } from '../database'
import { agent, cancelCalls, decide, deliveryChange, savedProposals, settingsCalls, settingsRequest } from './fixture'

beforeEach(resetTestDatabase)

async function proposeSettings() {
  const response = await agent(settingsCalls).chat(settingsRequest)
  expect(response.outcome).toBe('needs_confirmation')
  return response.proposal!
}

async function proposeCancellation() {
  const response = await agent(cancelCalls()).chat('Cancel order ' + ids.pending)
  expect(response.outcome).toBe('needs_confirmation')
  return response.proposal!
}

test('A02/A03 · the stored proposal alone determines the exact settings change', async () => {
  const before = await state()
  const proposal = await proposeSettings()
  const operation = {
    kind: 'settings', before: { deliveryMinimumCents: 1500, deliveryFeeCents: 250 }, patch: deliveryChange,
  }
  expect(proposal).toMatchObject({
    restaurantId: olive.restaurantId, orderId: null, version: 1, targetVersion: 1, status: 'pending', operation,
  })
  expect(await savedProposals()).toMatchObject([{
    ...olive, id: proposal.id, operation, status: 'pending', version: 1, targetVersion: 1,
  }])
  expect(await state()).toEqual(before)
  const decision = await decide(proposal.id)
  expect(decision).toEqual({ status: 200, data: {
    proposalId: proposal.id, status: 'confirmed', version: 2, resourceVersion: 2,
  } })
  const after = await state()
  expect(after).toEqual({
    ...before, settings: [
      { ...before.settings[0], ...deliveryChange, version: 2, updatedAt: new Date('2025-01-17T03:00:00Z') },
      before.settings[1],
    ],
  })
  expect(await savedProposals()).toMatchObject([{ operation, status: 'confirmed', version: 2 }])
  expect(await decide(proposal.id)).toMatchObject({ status: 409, data: { code: 'PROPOSAL_CONFLICT' } })
  expect(await decide(proposal.id, 'confirm', 2)).toMatchObject({ status: 409 })
  expect(await state()).toEqual(after)
})

test('A04 · cancellation uses the inspected version and writes exactly one attributed event', async () => {
  await api().act(ids.pending, 'accept')
  const before = await state()
  const proposal = await proposeCancellation()
  expect(proposal).toMatchObject({
    targetVersion: 2, version: 1, orderId: ids.pending,
    operation: { kind: 'order_action', before: 'accepted', after: 'cancelled', action: 'cancel' },
  })
  expect(await state()).toEqual(before)
  expect(await decide(proposal.id)).toMatchObject({ status: 200, data: { resourceVersion: 3 } })
  const after = await state()
  expect(after.orders.find(o => o.id === ids.pending)).toMatchObject({ version: 3, status: 'cancelled' })
  expect(after.history).toHaveLength(before.history.length + 1)
  expect(after.history.find(e => e.orderId === ids.pending && e.version === 3)).toMatchObject({
    ...olive, source: 'agent', action: 'cancel', fromStatus: 'accepted', toStatus: 'cancelled',
  })
  expect((await decide(proposal.id)).status).toBe(409)
  expect(await state()).toEqual(after)
})

test('A04 · bearer, operator, restaurant and strict request body protect both decisions', async () => {
  const proposal = await proposeCancellation()
  const before = await state()
  const initial = await savedProposals()
  const { request } = api()
  expect((await request('POST', '/agent/chat', { message: 'read settings' }, undefined, '')).status).toBe(401)
  for (const decision of ['confirm', 'reject']) {
    const path = '/agent/proposals/' + proposal.id + '/' + decision
    expect((await decide(proposal.id, decision, 1, '')).status).toBe(401)
    expect((await decide(proposal.id, decision, 1, 'demo-luna')).status).toBe(404)
    expect((await decide(proposal.id, decision, 2)).status).toBe(409)
    for (const invalid of [{}, { expectedVersion: 1, action: 'accept' }, { expectedVersion: 1, patch: { autoAccept: true } }]) {
      expect((await request('POST', path, invalid)).status).toBe(400)
    }
  }
  expect(await savedProposals()).toEqual(initial)
  await withTestDb(db => db.update(agentProposals).set({ operatorId: 'another-operator' }))
  expect((await decide(proposal.id)).status).toBe(404)
  expect(await state()).toEqual(before)
})

test('A04 · rejected and expired proposals cannot be executed', async () => {
  const first = await proposeSettings()
  const second = await proposeCancellation()
  const before = await state()
  expect(await decide(first.id, 'reject')).toMatchObject({ status: 200, data: { status: 'rejected' } })
  expect((await decide(first.id)).status).toBe(409)
  const expired = await decide(second.id, 'confirm', 1, undefined, () => new Date(second.expiresAt))
  expect(expired).toMatchObject({ status: 409, data: { details: { expired: true } } })
  expect(await state()).toEqual(before)
})

test.each(['confirm', 'reject'])('A05 · expiry during a blocked %s rolls back the decision', async decision => {
  const proposal = await proposeCancellation()
  const before = await state()
  const pending = await savedProposals()
  let now = new Date(Date.parse(proposal.expiresAt) - 1000)
  // Wait on the target write for confirmation, or on the proposal claim for rejection.
  const lock = decision === 'confirm'
    ? sql`lock table orders in share mode`
    : sql`lock table agent_proposals in share mode`
  const [response] = await contend(lock, [
    () => decide(proposal.id, decision, 1, undefined, () => now),
  ], () => { now = new Date(proposal.expiresAt) })
  expect(response).toMatchObject({
    status: 409, data: { code: 'PROPOSAL_CONFLICT', details: { expired: true, status: 'pending', currentVersion: 1 } },
  })
  expect(await savedProposals()).toEqual(pending)
  expect(await state()).toEqual(before)
})

test.each(['settings', 'order'])('A05 · stale %s confirmation rolls back the proposal claim', async target => {
  const isOrder = target === 'order'
  const proposal = await (isOrder ? proposeCancellation() : proposeSettings())
  const manual = isOrder ? await api().act(ids.pending, 'accept') : await api().set({ pickupEnabled: false })
  expect(manual.status).toBe(200)
  const before = await state()
  const pending = await savedProposals()
  expect(await decide(proposal.id)).toMatchObject({
    status: 409, data: { code: 'VERSION_CONFLICT', details: { currentVersion: 2 } },
  })
  expect(await savedProposals()).toEqual(pending)
  expect(await state()).toEqual(before)
})

test('A05 · a manual edit between inspection and proposal cannot rebase the observed version', async () => {
  const { request } = api(undefined, async ({ observations }) => {
    if (observations.length) await api().set({ deliveryFeeCents: 700 })
    return settingsCalls[observations.length]!
  })
  const response = await request('POST', '/agent/chat', { message: settingsRequest })
  expect(response.data.proposal).toMatchObject({ targetVersion: 1, operation: { before: { deliveryFeeCents: 250 } } })
  const before = await state()
  expect(before.settings[0]?.deliveryFeeCents).toBe(700)
  expect((await decide(response.data.proposal.id)).status).toBe(409)
  expect(await state()).toEqual(before)
})

test('A05 · a manual settings edit and a confirmation cannot both commit against version 1', async () => {
  const proposal = await proposeSettings()
  const results = await contend(sql`lock table restaurant_settings in share mode`, [
    () => decide(proposal.id), () => api().set({ pickupEnabled: false }),
  ])
  expect(results.map(r => r.status).sort()).toEqual([200, 409])
  expect(results.find(r => r.status === 409)?.data).toMatchObject({
    code: 'VERSION_CONFLICT', details: { currentVersion: 2 },
  })
  const approved = results[0]!.status === 200
  const [stored] = await savedProposals()
  expect(stored).toMatchObject(approved ? { status: 'confirmed', version: 2 } : { status: 'pending', version: 1 })
  expect((await state()).settings[0]).toMatchObject({
    version: 2, pickupEnabled: approved,
    ...(approved ? deliveryChange : { deliveryMinimumCents: 1500, deliveryFeeCents: 250 }),
  })
})

test.each(['confirm', 'reject'])('A05 · real database contention between confirm and %s', async second => {
  const proposal = await proposeCancellation()
  const before = await state()
  const results = await contend(sql`lock table agent_proposals in share mode`, [
    () => decide(proposal.id), () => decide(proposal.id, second),
  ])
  expect(results.map(r => r.status).sort()).toEqual([200, 409])
  expect(results.find(r => r.status === 409)?.data.code).toBe('PROPOSAL_CONFLICT')
  const status = results.find(r => r.status === 200)?.data.status
  if (second === 'confirm') expect(status).toBe('confirmed')
  expect(await savedProposals()).toMatchObject([{ status, version: 2 }])
  const after = await state()
  if (status === 'rejected') expect(after).toEqual(before)
  else {
    expect(after.history).toHaveLength(before.history.length + 1)
    expect(after.orders.find(o => o.id === ids.pending)).toMatchObject({ version: 2, status: 'cancelled' })
  }
})

test('A05 · a failed history write rolls back confirmation and the order action together', async () => {
  const proposal = await proposeCancellation()
  const before = await state()
  const pending = await savedProposals()
  await withTestDb(async db => {
    await db.execute(sql`alter table order_events add constraint agent_event_failure check (source <> 'agent') not valid`)
    try {
      expect((await decide(proposal.id)).status).toBe(500)
      expect(await state()).toEqual(before)
      expect(await savedProposals()).toEqual(pending)
    } finally {
      await db.execute(sql`alter table order_events drop constraint agent_event_failure`)
    }
  })
  expect((await decide(proposal.id)).status).toBe(200)
})
