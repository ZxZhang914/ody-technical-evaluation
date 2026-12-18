import { eq, TransactionRollbackError } from 'drizzle-orm'
import { beforeAll, expect, test } from 'vitest'
import { seed } from '../scripts/seed'
import { demoOperator, luna, olive } from '../src/demo'
import {
  agentProposals, customers, menuItems, orderEvents, orderItems, orders,
  orderSubmissions, quotes, restaurants, restaurantSettings,
} from '../src/db/schema'
import { resetTestDatabase, withTestDb } from './database'

beforeAll(resetTestDatabase)

test('I01 · bearer mapping resolves exactly one seeded restaurant per token', async () => {
  expect(demoOperator('demo-olive')).toEqual(olive)
  expect(demoOperator('demo-luna')).toEqual(luna)
  expect(demoOperator(olive.restaurantId)).toBeUndefined()
  expect(demoOperator('')).toBeUndefined()
  await withTestDb(async db => {
    const shops = await db.select().from(restaurants).orderBy(restaurants.id)
    expect(shops.map(shop => shop.id)).toEqual([olive.restaurantId, luna.restaurantId])
    const settings = await db.select().from(restaurantSettings).orderBy(restaurantSettings.restaurantId)
    expect(settings).toMatchObject([
      { deliveryEnabled: true, autoAccept: false, weeklyHours: { sun: { open: '00:00', close: '24:00' } } },
      { deliveryEnabled: false, autoAccept: true, weeklyHours: { sun: { open: '18:00', close: '02:00' } } },
    ])
  })
})

test('I01 · repeated seed keeps coherent totals, snapshots and event history', async () => {
  await withTestDb(async db => {
    await seed(db)
    expect(await db.$count(customers)).toBe(2)
    expect(await db.$count(menuItems)).toBe(6)
    expect(await db.$count(menuItems, eq(menuItems.available, false))).toBe(2)
    expect(await db.$count(quotes)).toBe(4)
    expect(await db.$count(orderSubmissions)).toBe(4)
    const allOrders = await db.select().from(orders).orderBy(orders.id)
    const items = await db.select().from(orderItems)
    const events = await db.select().from(orderEvents).orderBy(orderEvents.version)
    expect(allOrders.map(o => [o.status, o.totalCents])).toEqual([
      ['completed', 2750], ['pending', 2750], ['completed', 1900], ['accepted', 1900],
    ])
    expect(items).toHaveLength(4)
    expect(events).toHaveLength(7)
    for (const order of allOrders) {
      const lines = items.filter(i => i.restaurantId === order.restaurantId && i.orderId === order.id)
      expect(lines.reduce((sum, i) => sum + i.lineTotalCents, 0)).toBe(order.subtotalCents)
      expect(order.subtotalCents + order.feeCents).toBe(order.totalCents)
      const log = events.filter(e => e.restaurantId === order.restaurantId && e.orderId === order.id)
      expect(log).toHaveLength(order.version)
      expect(log.at(-1)?.toStatus).toBe(order.status)
      for (const [i, entry] of log.entries()) {
        expect(entry.version).toBe(i + 1)
        expect(entry.fromStatus).toBe(log[i - 1]?.toStatus ?? null)
      }
    }
  })
})

test('I01 · repeat setup preserves manual changes', async () => {
  await withTestDb(async db => {
    await expect(db.transaction(async tx => {
      const store = eq(restaurantSettings.restaurantId, olive.restaurantId)
      await tx.update(restaurantSettings).set({ deliveryFeeCents: 999, version: 2 }).where(store)
      await seed(tx)
      const [saved] = await tx.select().from(restaurantSettings).where(store)
      expect(saved).toMatchObject({ deliveryFeeCents: 999, version: 2 })
      tx.rollback()
    })).rejects.toBeInstanceOf(TransactionRollbackError)
  })
})

test('I02 · reject invalid money, quantities and versions at the database boundary', async () => {
  await withTestDb(async db => {
    const checkViolation = { cause: { code: '23514' } }
    await expect(db.update(menuItems).set({ priceCents: -1 })).rejects.toMatchObject(checkViolation)
    await expect(db.update(orderItems).set({ quantity: 0, lineTotalCents: 0 })).rejects.toMatchObject(checkViolation)
    await expect(db.update(orders).set({ totalCents: 1 })).rejects.toMatchObject(checkViolation)
    await expect(db.update(orders).set({ version: 0 })).rejects.toMatchObject(checkViolation)
    await expect(db.update(restaurantSettings).set({ preparationMinutes: -1 })).rejects.toMatchObject(checkViolation)
  })
})

test('I02 · composite foreign keys reject references to another restaurant', async () => {
  await withTestDb(async db => {
    const [other] = await db.select().from(orders).where(eq(orders.restaurantId, luna.restaurantId))
    if (!other) throw new Error('Missing Luna order')
    await expect(db.update(orders).set({ customerId: other.customerId })
      .where(eq(orders.restaurantId, olive.restaurantId)))
      .rejects.toMatchObject({ cause: { code: '23503', constraint: 'order_customer_fk' } })
    await expect(db.insert(agentProposals).values({
      ...olive, kind: 'order_action', orderId: other.id, targetVersion: other.version,
      operation: { action: 'cancel' }, expiresAt: new Date('2025-01-20T00:00:00Z'),
    })).rejects.toMatchObject({ cause: { code: '23503', constraint: 'proposal_order_fk' } })
    expect(await db.$count(agentProposals)).toBe(0)
  })
})

test('I02 · an event version and a submission key may each occur only once in their scope', async () => {
  await withTestDb(async db => {
    const [event] = await db.select().from(orderEvents).limit(1)
    const [submission] = await db.select().from(orderSubmissions).limit(1)
    if (!event || !submission) throw new Error('Missing seed data')
    const duplicateKey = { cause: { code: '23505' } }
    await expect(db.insert(orderEvents).values(event)).rejects.toMatchObject(duplicateKey)
    await expect(db.insert(orderSubmissions).values(submission)).rejects.toMatchObject(duplicateKey)
    expect(await db.$count(orderEvents)).toBe(7)
  })
})
