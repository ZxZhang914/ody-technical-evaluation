import { beforeEach, describe, expect, test } from 'vitest'
import { allowedActions, transition, type Action, type Status } from '../src/domain/lifecycle'
import { api, ids, state } from './api'
import { resetTestDatabase } from './database'

const actions: Action[] = ['accept', 'reject', 'cancel', 'complete']
test.each([
  ['pending', ['accepted', 'rejected', 'cancelled', null]],
  ['accepted', [null, null, 'cancelled', 'completed']],
  ['completed', [null, null, null, null]],
  ['cancelled', [null, null, null, null]],
  ['rejected', [null, null, null, null]],
] as const)('B04 · the full transition table from %s', (from: Status, targets) => {
  const allowed = allowedActions(from)
  for (const [index, action] of actions.entries()) {
    const target = targets[index]
    if (target) {
      expect(allowed).toContain(action)
      expect(transition(from, action)).toBe(target)
    } else {
      expect(allowed).not.toContain(action)
      expect(() => transition(from, action)).toThrow('unavailable')
    }
  }
})

describe('persisted lifecycle', () => {
  beforeEach(resetTestDatabase)

  test.each([
    ['accept', 'complete', 'completed'], ['accept', 'cancel', 'cancelled'],
    ['reject', null, 'rejected'], ['cancel', null, 'cancelled'],
  ] as const)('B04 · %s followed by %s reaches %s with matching events', async (first, second, status) => {
    const { act, request } = api()
    expect((await act(ids.pending, first)).status).toBe(200)
    if (second) expect((await act(ids.pending, second, 2)).status).toBe(200)
    const version = second ? 3 : 2
    const before = await state()
    const events = before.history.filter(e => e.orderId === ids.pending)
    expect(events.map(e => e.action)).toEqual(second ? ['create', first, second] : ['create', first])
    expect(events.at(-1)).toMatchObject({ version, toStatus: status, source: 'manual' })
    expect(before.orders.find(o => o.id === ids.pending)).toMatchObject({ version, status })
    const detail = await request('GET', '/orders/' + ids.pending)
    expect(detail.data).toMatchObject({ status, version, allowedActions: [] })
    expect(detail.data.history).toEqual(JSON.parse(JSON.stringify(events)))
    expect(await act(ids.pending, 'cancel', version)).toMatchObject({ status: 422, data: { code: 'INVALID_ACTION' } })
    expect(await state()).toEqual(before)
  })

  test('B04 · forbidden transitions, missing versions and explicit statuses leave the database unchanged', async () => {
    const { act, request } = api()
    const before = await state()
    expect((await act(ids.pending, 'complete')).status).toBe(422)
    for (const input of [
      { status: 'completed', expectedVersion: 1 }, { action: 'create', expectedVersion: 1 },
      { action: 'accept' }, { action: 'accept', expectedVersion: 1, status: 'cancelled' },
    ]) {
      expect((await request('POST', '/orders/' + ids.pending + '/actions', input)).status).toBe(400)
    }
    expect(await state()).toEqual(before)
  })
})
