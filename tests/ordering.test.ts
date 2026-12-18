import { beforeEach, describe, expect, test } from 'vitest'
import { isOpen } from '../src/domain/ordering'
import type { WeeklyHours } from '../src/db/schema'
import { api, basket, ids, state } from './api'
import { resetTestDatabase } from './database'

const closed: WeeklyHours = {
  mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null,
}
const hours = { ...closed, sun: { open: '22:00', close: '02:00' } }

test.each([
  ['2025-01-12T21:59:59Z', false], ['2025-01-12T22:00:00Z', true],
  ['2025-01-13T01:59:59Z', true], ['2025-01-13T02:00:00Z', false],
  ['2025-01-13T22:30:00Z', false], ['2025-01-12T01:00:00Z', false],
] as const)('S05 · Sunday overnight window at %s', (instant, expected) => {
  expect(isOpen(hours, 'UTC', new Date(instant))).toBe(expected)
})

test('S04 · repeated local hour is eligible on both sides of the fall DST change', () => {
  const local = { ...closed, sun: { open: '01:00', close: '02:00' } }
  for (const instant of ['2025-11-02T05:30Z', '2025-11-02T06:30Z']) {
    expect(isOpen(local, 'America/New_York', new Date(instant))).toBe(true)
  }
})

describe('settings over HTTP', () => {
  beforeEach(resetTestDatabase)

  test('S01 · pausing blocks both methods and submission but allows lifecycle actions', async () => {
    const { request, set, getQuote, submit, act } = api()
    const quote = await getQuote()
    expect((await set({ acceptingOrders: false })).status).toBe(200)
    const before = await state()
    for (const method of ['delivery', 'pickup']) {
      expect(await request('POST', '/quotes', { ...basket, method }))
        .toMatchObject({ status: 422, data: { code: 'ORDERS_DISABLED' } })
    }
    expect(await submit(quote.id)).toMatchObject({ status: 422, data: { code: 'ORDERS_DISABLED' } })
    expect(await state()).toEqual(before)
    expect(await act(ids.pending, 'accept')).toMatchObject({ status: 200, data: { status: 'accepted' } })
  })

  test.each([
    ['S02', 'pickup', 'delivery', 'PICKUP_DISABLED'],
    ['S03', 'delivery', 'pickup', 'DELIVERY_DISABLED'],
  ])('%s · disabling %s preserves %s', async (_, disabled, enabled, code) => {
    const { request, getQuote, set, submit } = api()
    const input = { ...basket, method: disabled }
    const quote = await getQuote(input)
    expect((await set({ [disabled + 'Enabled']: false })).status).toBe(200)
    expect(await request('POST', '/quotes', input)).toMatchObject({ status: 422, data: { code } })
    expect(await submit(quote.id)).toMatchObject({ status: 422, data: { code } })
    expect((await submit((await getQuote({ ...basket, method: enabled })).id)).status).toBe(201)
  })

  test('S04/S06 · prep crosses the spring DST gap and local timezone determines eligibility', async () => {
    const { request, set, getQuote, submit } = api(() => new Date('2025-03-09T06:50:00Z'))
    const weeklyHours = { ...closed, sun: { open: '03:00', close: '04:00' } }
    expect((await set({ timezone: 'America/New_York', preparationMinutes: 10, weeklyHours })).status).toBe(200)
    const quote = await getQuote()
    expect(quote.fulfillmentAt).toBe('2025-03-09T07:00:00.000Z')
    expect((await set({ timezone: 'UTC' }, 2)).status).toBe(200)
    expect(await submit(quote.id)).toMatchObject({ status: 422, data: { code: 'CLOSED' } })
    expect(await request('POST', '/quotes', basket)).toMatchObject({ status: 422, data: { code: 'CLOSED' } })
  })

  test('S05/S06 · prep uses the clock again at submission, including midnight and exact close', async () => {
    let instant = '2025-01-12T23:55Z'
    const { set, getQuote, submit } = api(() => new Date(instant))
    await set({ timezone: 'UTC', weeklyHours: hours, preparationMinutes: 10 })
    const quote = await getQuote()
    expect(quote.fulfillmentAt).toBe('2025-01-13T00:05:00.000Z')
    instant = '2025-01-13T01:50Z'
    const before = await state()
    expect(await submit(quote.id)).toMatchObject({ status: 422, data: { code: 'CLOSED' } })
    expect(await state()).toEqual(before)
    expect((await set({ preparationMinutes: 0 }, 2)).status).toBe(200)
    const { data } = await submit(quote.id)
    const persisted = (await state()).orders.find(o => o.id === data.orderId)
    expect(persisted?.fulfillmentAt.toISOString()).toBe('2025-01-13T01:50:00.000Z')
  })

  test.each([
    ['S07', 'pickup', 'delivery'], ['S08', 'delivery', 'pickup'],
  ])('%s · %s threshold applies to subtotal alone', async (_, method, other) => {
    const { request, getQuote, set, submit } = api()
    const input = { ...basket, method }
    const quote = await getQuote(input)
    const field = method + 'MinimumCents'
    await set({ [field]: 1551 })
    const rejection = { status: 422, data: { code: 'MINIMUM_NOT_MET', details: { subtotalCents: 1550, minimumCents: 1551 } } }
    expect(await request('POST', '/quotes', input)).toMatchObject(rejection)
    expect(await submit(quote.id)).toMatchObject(rejection)
    expect((await getQuote({ ...basket, method: other })).subtotalCents).toBe(1550)
    await set({ [field]: 1550 }, 2)
    expect((await getQuote(input)).subtotalCents).toBe(1550)
    expect((await submit(quote.id)).status).toBe(201)
  })

  test('S09/S10 · quote uses server prices and submission uses the latest auto-accept setting', async () => {
    const { getQuote, set, submit } = api()
    const pickup = await getQuote({ ...basket, method: 'pickup' })
    const delivery = await getQuote()
    expect(pickup).toMatchObject({ subtotalCents: 1550, feeCents: 0, totalCents: 1550 })
    expect(delivery).toMatchObject({ subtotalCents: 1550, feeCents: 250, totalCents: 1800 })
    const first = await submit(pickup.id)
    await set({ autoAccept: true })
    const second = await submit(delivery.id, 'order-2')
    const { orders, history } = await state()
    for (const [result, status, feeCents] of [[first, 'pending', 0], [second, 'accepted', 250]] as const) {
      expect(result.status).toBe(201)
      const id = result.data.orderId
      expect(orders.find(o => o.id === id)).toMatchObject({ status, feeCents, version: 1 })
      expect(history.filter(e => e.orderId === id)).toMatchObject([{ action: 'create', fromStatus: null, toStatus: status }])
    }
  })

  test('B06 · invalid and mixed patches leave the entire configuration and version untouched', async () => {
    const { set } = api()
    const before = await state()
    for (const patch of [
      {}, { unknown: true }, { version: 8 }, { acceptingOrders: 'true' }, { timezone: 'Mars/Home' },
      { deliveryFeeCents: -1, pickupEnabled: false }, { pickupMinimumCents: 0.1 },
      { preparationMinutes: -1 }, { deliveryMinimumCents: 2 ** 31 }, { weeklyHours: { mon: null } },
      ...['24:01', '9:00', '10:00', '23:60'].map(close => ({
        weeklyHours: { ...closed, mon: { open: '10:00', close } },
      })),
    ]) {
      expect((await set(patch)).status, JSON.stringify(patch)).toBe(400)
    }
    expect(await state()).toEqual(before)
  })
})
