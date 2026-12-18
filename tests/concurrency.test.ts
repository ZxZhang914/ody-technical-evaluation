import { sql, type SQL } from 'drizzle-orm'
import { beforeEach, expect, test, vi } from 'vitest'
import { olive } from '../src/demo'
import { api, ids, state } from './api'
import { resetTestDatabase, withTestDb } from './database'

beforeEach(resetTestDatabase)

// A third connection holds back the actual SQL writes. Observe distinct waiting
// backends before releasing the barrier, so this cannot pass with sequential requests.
async function contend<T>(lock: SQL, operations: (() => Promise<T>)[]) {
  let requests: Promise<T[]> | undefined
  await withTestDb(db => db.transaction(async tx => {
    await tx.execute(lock)
    requests = Promise.all(operations.map(start => start()))
    await vi.waitFor(async () => {
      const { rows } = await tx.execute(sql`
        select count(distinct pid)::int as waiting
        from pg_locks
        where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
      `)
      expect(rows[0]?.waiting).toBe(operations.length)
    }, { timeout: 3000, interval: 15 })
  }))
  return requests!
}

test('C01 · two settings updates reach the same version and only one patch commits', async () => {
  const { set } = api()
  const results = await contend(sql`lock table restaurant_settings in share mode`, [
    () => set({ deliveryFeeCents: 390 }),
    () => set({ pickupMinimumCents: 600 }),
  ])
  expect(results.map(r => r.status).sort()).toEqual([200, 409])
  const winner = results.find(r => r.status === 200)!.data
  expect(results.find(r => r.status === 409)?.data).toMatchObject({
    code: 'VERSION_CONFLICT', message: expect.stringMatching(/refresh/i), details: { currentVersion: 2 },
  })
  const row = (await state()).settings.find(s => s.restaurantId === olive.restaurantId)!
  expect(row.version).toBe(2)
  expect([[390, 500], [250, 600]]).toContainEqual([row.deliveryFeeCents, row.pickupMinimumCents])
  expect(JSON.parse(JSON.stringify(row))).toEqual(winner)
  expect(await set({ acceptingOrders: false }, row.version)).toMatchObject({ status: 200, data: { version: 3 } })
})

test('C01 · conflicting lifecycle writes persist one consistent status and one new event', async () => {
  const { act } = api()
  const results = await contend(sql`lock table orders in share mode`, [
    () => act(ids.pending, 'accept'), () => act(ids.pending, 'cancel'),
  ])
  expect(results.map(r => r.status).sort()).toEqual([200, 409])
  expect(results.find(r => r.status === 409)?.data).toMatchObject({
    code: 'VERSION_CONFLICT', details: { currentVersion: 2 },
  })
  const status = results.find(r => r.status === 200)!.data.status
  const after = await state()
  expect(after.orders.find(o => o.id === ids.pending)).toMatchObject({ version: 2, status })
  expect(after.history.filter(e => e.orderId === ids.pending)).toMatchObject([
    { version: 1, toStatus: 'pending' },
    { version: 2, fromStatus: 'pending', toStatus: status, action: status === 'accepted' ? 'accept' : 'cancel' },
  ])
  expect(await act(ids.pending, 'cancel', 1)).toMatchObject({ status: 409, data: { code: 'VERSION_CONFLICT' } })
  expect(await state()).toEqual(after)
})

test.each([
  ['same key and input', 'key', 'note', 200, null],
  ['same key but different input', 'key', 'different', 409, 'IDEMPOTENCY_CONFLICT'],
  ['different keys for one quote', 'key-2', 'note', 409, 'QUOTE_ALREADY_USED'],
] as const)('B05 · concurrent submissions with %s', async (_, key, note, otherStatus, code) => {
  const { getQuote, submit } = api()
  const quote = await getQuote()
  const lock = key === 'key'
    ? sql`lock table order_submissions in share mode`
    : sql`lock table orders in share mode`
  const results = await contend(lock, [
    () => submit(quote.id, 'key', 'note'), () => submit(quote.id, key, note),
  ])
  const created = results.filter(r => r.status === 201)
  expect(created).toHaveLength(1)
  const id = created[0]!.data.orderId
  const other = results.find(r => r.status === otherStatus)
  expect(other?.data).toMatchObject(code ? { code } : { orderId: id })
  const { orders, submissions, items, history } = await state()
  const matches = orders.filter(o => o.quoteId === quote.id)
  expect(matches).toMatchObject([{ id, version: 1, status: 'pending' }])
  expect(submissions.filter(s => s.input.quoteId === quote.id)).toMatchObject([
    { key: matches[0]!.idempotencyKey, input: { note: matches[0]!.note } },
  ])
  expect(items.filter(i => i.orderId === id)).toHaveLength(2)
  expect(history.filter(e => e.orderId === id)).toMatchObject([{ version: 1, action: 'create' }])
})

test.each(['menu', 'settings'])('B06 · submission waits for an uncommitted %s edit and sees its result', async edit => {
  const { getQuote, submit } = api()
  const quote = await getQuote()
  const before = await state()
  const change = edit === 'menu'
    ? sql`update menu_items set price_cents = 1999 where id = ${ids.pasta}`
    : sql`update restaurant_settings set accepting_orders = false where restaurant_id = ${olive.restaurantId}`
  const [result] = await contend(change, [() => submit(quote.id)])
  expect(result).toMatchObject(edit === 'menu'
    ? { status: 409, data: { code: 'PRICE_CHANGED', details: { currentTotalCents: 2549 } } }
    : { status: 422, data: { code: 'ORDERS_DISABLED' } })
  const after = await state()
  expect(after.orders).toEqual(before.orders)
  expect(after.submissions).toEqual(before.submissions)
  expect(after.items).toEqual(before.items)
  expect(after.history).toEqual(before.history)
})
