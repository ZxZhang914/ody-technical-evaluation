import { beforeEach, expect, test } from 'vitest'
import { api, basket, ids, lunaBasket, state } from './api'
import { resetTestDatabase } from './database'
import { luna, olive } from '../src/demo'
import { customer, item, order, restaurant, settings } from '../src/http/schemas'

beforeEach(resetTestDatabase)

test('B07 · every ordering route authenticates before validation, reads or writes', async () => {
  const { request } = api()
  const original = await state()
  const routes = [
    ['GET', '/restaurant'], ['GET', '/settings'], ['PATCH', '/settings'],
    ['GET', '/customers'], ['POST', '/customers'], ['GET', '/menu-items'],
    ['POST', '/menu-items'], ['PATCH', '/menu-items/' + ids.pasta],
    ['POST', '/quotes'], ['POST', '/orders'], ['GET', '/orders'],
    ['GET', '/orders/' + ids.pending], ['POST', '/orders/' + ids.pending + '/actions'],
  ] as const
  for (const [method, path] of routes) {
    for (const credential of ['', 'invalid']) {
      expect(await request(method, path, undefined, undefined, credential), method + ' ' + path)
        .toMatchObject({ status: 401, data: { code: 'UNAUTHORIZED' } })
    }
  }
  expect(await state()).toEqual(original)
})

test('B07 · restaurant, settings, menu, customer and order lists are scoped to the bearer', async () => {
  const { request } = api()
  for (const [token, actor] of [['demo-olive', olive], ['demo-luna', luna]] as const) {
    const get = async (path: string) => (await request('GET', path, undefined, undefined, token)).data
    expect(restaurant.parse(await get('/restaurant')).id).toBe(actor.restaurantId)
    expect(settings.parse(await get('/settings')).restaurantId).toBe(actor.restaurantId)
    const menu = item.array().parse(await get('/menu-items'))
    const customers = customer.array().parse(await get('/customers'))
    const orders = order.array().parse(await get('/orders'))
    expect([menu.length, customers.length, orders.length]).toEqual([3, 1, 2])
    for (const row of [...menu, ...customers, ...orders]) expect(row.restaurantId).toBe(actor.restaurantId)
    expect(orders[0]!.createdAt > orders[1]!.createdAt).toBe(true)
  }
  expect(await request('GET', '/orders?customerId=' + ids.lunaCustomer)).toEqual({ status: 200, data: [] })
})

test('B07 · foreign resources, including nested IDs and quote references, are indistinguishable from missing resources', async () => {
  const { request, getQuote, submit, act } = api()
  const foreign = await getQuote(lunaBasket, 'demo-luna')
  const before = await state()
  for (const id of [ids.accepted, ids.missing]) {
    expect(await request('GET', '/orders/' + id)).toEqual({
      status: 404, data: { code: 'NOT_FOUND', message: 'Order not found.' },
    })
  }
  const results = [
    await act(ids.accepted, 'cancel'),
    await request('PATCH', '/menu-items/' + ids.toast, { priceCents: 1 }),
    await request('POST', '/quotes', { ...basket, customerId: ids.lunaCustomer }),
    await request('POST', '/quotes', { ...basket, items: [...basket.items, ...lunaBasket.items] }),
    await submit(foreign.id),
  ]
  for (const result of results) {
    expect(result).toMatchObject({ status: 404, data: { code: 'NOT_FOUND' } })
    expect(JSON.stringify(result)).not.toContain(luna.restaurantId)
  }
  expect(await state()).toEqual(before)
})

test('B07 · spoofed ownership, prices, status and operator fields cause no writes', async () => {
  const { request, getQuote, set } = api()
  const quote = await getQuote()
  const before = await state()
  const restaurantId = luna.restaurantId
  const invalid = [
    await request('GET', '/restaurant?restaurantId=' + restaurantId),
    await request('GET', '/orders?restaurantId=' + restaurantId),
    await request('POST', '/customers', { restaurantId, name: 'Spoof' }),
    await request('POST', '/menu-items', { restaurantId, name: 'Spoof', priceCents: 10 }),
    await request('PATCH', '/menu-items/' + ids.water, { restaurantId }),
    await set({ restaurantId, deliveryFeeCents: 999 }),
    await request('POST', '/quotes', { ...basket, restaurantId }),
    await request('POST', '/orders', { quoteId: quote.id }),
    await request('POST', '/orders', { quoteId: quote.id, totalCents: 0 }, 'fake'),
    await request('POST', '/orders', { quoteId: quote.id, status: 'accepted' }, 'fake'),
    await request('POST', '/orders/' + ids.pending + '/actions', {
      action: 'cancel', expectedVersion: 1, operatorId: luna.operatorId,
    }),
  ]
  for (const result of invalid) expect(result.status).toBe(400)
  expect(await state()).toEqual(before)
})
