import { sql } from 'drizzle-orm'
import { beforeEach, expect, test } from 'vitest'
import { detail, order } from '../src/http/schemas'
import { api, basket, ids, lunaBasket, state } from './api'
import { resetTestDatabase, withTestDb } from './database'

beforeEach(resetTestDatabase)

test('B01/B05 · reject malformed Unicode before storing text or claiming a retry key', async () => {
  const { request, getQuote, submit } = api()
  const quote = await getQuote()
  const before = await state()
  const results = [
    await submit(quote.id, 'unicode', 'note\ud800'),
    await request('POST', '/customers', { name: 'name\udc00' }),
    await request('PATCH', '/menu-items/' + ids.pasta, { description: 'bad\0value' }),
  ]
  expect(results.map(r => r.status)).toEqual([400, 400, 400])
  expect(await state()).toEqual(before)
  const placed = await submit(quote.id, 'unicode', '🍝')
  expect(placed.status).toBe(201)
  expect(await submit(quote.id.toUpperCase(), 'unicode', '🍝')).toEqual({ status: 200, data: placed.data })
  expect((await state()).orders.find(o => o.id === placed.data.orderId)?.note).toBe('🍝')
})

test('B01 · malformed, unpriced, duplicate, overflowing or unavailable carts leave no quotes', async () => {
  const { request } = api()
  const before = await state()
  const item = { menuItemId: ids.pasta, quantity: 2 }
  for (const quantity of [-1, 0, 1.2, '2', null, 2 ** 31]) {
    expect((await request('POST', '/quotes', { ...basket, items: [{ ...item, quantity }] })).status).toBe(400)
  }
  for (const input of [{ ...basket, items: [] }, { ...basket, totalCents: 1 },
    { ...basket, items: [{ ...item, priceCents: 1 }] }, { ...basket, status: 'accepted' },
  ]) {
    expect((await request('POST', '/quotes', input)).status).toBe(400)
  }
  for (const [items, code] of [
    [[item, item], 'DUPLICATE_ITEM'],
    [[{ ...item, quantity: 2_000_000 }], 'AMOUNT_OVERFLOW'],
    [[{ ...item, menuItemId: ids.unavailable }], 'ITEM_UNAVAILABLE'],
    [[{ ...item, menuItemId: ids.missing }], 'NOT_FOUND'],
  ] as const) {
    expect(await request('POST', '/quotes', { ...basket, items })).toMatchObject({
      status: code === 'NOT_FOUND' ? 404 : 422, data: { code },
    })
  }
  expect(await state()).toEqual(before)
})

test.each(['price', 'fee'])('B02 · a different %s requires review and a new quote', async change => {
  const { request, getQuote, set, submit } = api()
  const old = await getQuote()
  if (change === 'price') {
    expect((await request('PATCH', '/menu-items/' + ids.pasta, { priceCents: 1350 })).status).toBe(200)
  } else {
    expect((await set({ deliveryFeeCents: 350 })).status).toBe(200)
  }
  const before = await state()
  expect(await submit(old.id)).toMatchObject({
    status: 409, data: { code: 'PRICE_CHANGED', details: { quotedTotalCents: 1800, currentTotalCents: 1900 } },
  })
  expect(await state()).toEqual(before)
  const fresh = await getQuote()
  expect(fresh.totalCents).toBe(1900)
  expect((await submit(fresh.id)).status).toBe(201)
})

test('B02 · disabling a quoted item invalidates submission without consuming its key', async () => {
  const { request, getQuote, submit } = api()
  const quote = await getQuote()
  await request('PATCH', '/menu-items/' + ids.pasta, { available: false })
  const before = await state()
  expect(await submit(quote.id)).toMatchObject({ status: 422, data: { code: 'ITEM_UNAVAILABLE' } })
  expect(await state()).toEqual(before)
})

test('B02/B03 · unchanged total uses current line and fee snapshots at submission', async () => {
  const { request, getQuote, set, submit } = api()
  const previous = await getQuote()
  await request('PATCH', '/menu-items/' + ids.pasta, { name: 'Fresh pasta', priceCents: 1150 })
  await set({ deliveryFeeCents: 350 })
  // Even though the total is still 1800, the new item subtotal falls below the 1500 minimum.
  const before = await state()
  expect(await submit(previous.id)).toMatchObject({
    status: 422, data: { code: 'MINIMUM_NOT_MET', details: { subtotalCents: 1450, minimumCents: 1500 } },
  })
  expect(await state()).toEqual(before)
  expect((await set({ deliveryMinimumCents: 1450 }, 2)).status).toBe(200)
  const placed = await submit(previous.id)
  expect(placed.status).toBe(201)
  const { orders, quotes, items } = await state()
  expect(orders.find(o => o.id === placed.data.orderId)).toMatchObject({
    feeCents: 350, subtotalCents: 1450, totalCents: previous.totalCents,
  })
  expect(items.find(i => i.orderId === placed.data.orderId && i.menuItemId === ids.pasta))
    .toMatchObject({ name: 'Fresh pasta', unitPriceCents: 1150 })
  expect(quotes.find(q => q.id === previous.id)).toMatchObject({ feeCents: 250, items: previous.items })
})

test('B03 · customer history, snapshots and event history survive edits', async () => {
  const { request, getQuote, submit, set } = api()
  const customer = await request('POST', '/customers', { name: 'Ada' })
  const item = await request('POST', '/menu-items', { name: 'Soup', priceCents: 800 })
  expect([customer.status, item.status]).toEqual([201, 201])
  const quote = await getQuote({ ...basket, customerId: customer.data.id, items: [{ menuItemId: item.data.id, quantity: 2 }] })
  const placed = await submit(quote.id, 'history', 'No onions')
  expect(placed.status).toBe(201)
  await request('PATCH', '/menu-items/' + item.data.id, { name: 'Stew', priceCents: 500, available: false })
  await set({ deliveryFeeCents: 100 })
  const id = placed.data.orderId
  const saved = detail.parse((await request('GET', '/orders/' + id)).data)
  expect(saved).toMatchObject({
    id, note: 'No onions', subtotalCents: 1600, feeCents: 250, totalCents: 1850,
    items: [{ name: 'Soup', unitPriceCents: 800, quantity: 2, lineTotalCents: 1600 }],
    history: [{ version: 1, action: 'create', toStatus: 'pending', operatorId: 'olive-operator' }],
  })
  const history = await request('GET', '/orders?status=pending&customerId=' + customer.data.id)
  expect(order.array().parse(history.data)).toMatchObject([{ id, totalCents: 1850, status: 'pending' }])
  expect(history.data[0]).not.toHaveProperty('idempotencyKey')
})

test('B05 · replay after price change, completion and closure returns the original receipt', async () => {
  const { request, getQuote, submit, act, set } = api()
  const first = await getQuote()
  const second = await getQuote()
  const placed = await submit(first.id, 'shared', 'Note')
  expect(placed.status).toBe(201)
  const id = placed.data.orderId
  expect((await act(id, 'accept')).status).toBe(200)
  expect((await act(id, 'complete', 2)).status).toBe(200)
  await set({ acceptingOrders: false, deliveryFeeCents: 999 })
  const before = await state()
  expect(await submit(first.id, 'shared', 'Note')).toEqual({ status: 200, data: placed.data })
  for (const input of [{ quoteId: first.id, note: 'Different' }, { quoteId: second.id, note: 'Note' }]) {
    expect(await request('POST', '/orders', input, 'shared')).toMatchObject({
      status: 409, data: { code: 'IDEMPOTENCY_CONFLICT' },
    })
  }
  expect(await state()).toEqual(before)
  const otherQuote = await getQuote(lunaBasket, 'demo-luna')
  const other = await request('POST', '/orders', { quoteId: otherQuote.id }, 'shared', 'demo-luna')
  expect(other.status).toBe(201)
  expect(other.data.orderId).not.toBe(id)
})

test('B04 · a failed event insert rolls back the claim, order, line snapshots and action', async () => {
  const { act, getQuote, submit } = api()
  const quote = await getQuote()
  const before = await state()
  // Enforce a failure on the final statement, after the application has already written everything else.
  await withTestDb(async db => {
    await db.execute(sql`alter table order_events add constraint test_event_failure check (source <> 'manual') not valid`)
    try {
      for (const operation of [() => submit(quote.id), () => act(ids.pending, 'accept')]) {
        const result = await operation()
        expect(result).toMatchObject({ status: 500, data: { code: 'INTERNAL_ERROR' } })
        expect(JSON.stringify(result)).not.toContain('test_event_failure')
        expect(await state()).toEqual(before)
      }
    } finally {
      await db.execute(sql`alter table order_events drop constraint test_event_failure`)
    }
  })
  expect((await submit(quote.id)).status).toBe(201)
  expect((await act(ids.pending, 'accept')).status).toBe(200)
})
