import type { Database } from '../src/db/client'
import {
  customers, menuItems, orderEvents, orderItems, orders, orderSubmissions,
  quotes, restaurants, restaurantSettings, weekdays,
} from '../src/db/schema'
import { settingsInsertSchema } from '../src/db/validation'
import { luna, olive } from '../src/demo'

const shops = [
  {
    ...olive, name: 'Olive Kitchen', customer: 'Alex',
    timezone: 'Europe/Paris', open: '00:00', close: '24:00',
    preparationMinutes: 15, pickupMinimumCents: 500, deliveryMinimumCents: 1500,
    deliveryFeeCents: 250, deliveryEnabled: true, autoAccept: false,
    dish: 'Lemon pasta', priceCents: 1250, method: 'delivery',
    createdAt: '2025-01-16T17:00:00Z',
  },
  {
    ...luna, name: 'Luna Night Café', customer: 'Sam',
    timezone: 'America/New_York', open: '18:00', close: '02:00',
    preparationMinutes: 25, pickupMinimumCents: 800, deliveryMinimumCents: 2200,
    deliveryFeeCents: 400, deliveryEnabled: false, autoAccept: true,
    dish: 'Mushroom toast', priceCents: 950, method: 'pickup',
    createdAt: '2025-01-17T03:00:00Z',
  },
] as const

export async function seed(db: Database) {
  await db.transaction(async tx => {
    for (const shop of shops) {
      const { restaurantId, operatorId, method } = shop
      const inserted = await tx.insert(restaurants).values({ id: restaurantId, name: shop.name })
        .onConflictDoNothing().returning()
      // The whole fixture is atomic. Leave previously seeded restaurants as the operator left them.
      if (!inserted.length) continue

      const fixedId = (n: number) => restaurantId.slice(0, -3) + String(n).padStart(3, '0')
      const customerId = fixedId(10)
      const menuItemId = fixedId(20)
      const weeklyHours = Object.fromEntries(weekdays.map(day => [
        day, { open: shop.open, close: shop.close },
      ]))
      await tx.insert(restaurantSettings).values(settingsInsertSchema.parse({
        restaurantId, acceptingOrders: true, pickupEnabled: true, deliveryEnabled: shop.deliveryEnabled,
        timezone: shop.timezone, weeklyHours, preparationMinutes: shop.preparationMinutes,
        pickupMinimumCents: shop.pickupMinimumCents, deliveryMinimumCents: shop.deliveryMinimumCents,
        deliveryFeeCents: shop.deliveryFeeCents, autoAccept: shop.autoAccept,
        updatedAt: new Date('2025-01-01T00:00:00Z'),
      }))
      await tx.insert(customers).values({ restaurantId, id: customerId, name: shop.customer })
      await tx.insert(menuItems).values([
        { restaurantId, id: menuItemId, name: shop.dish, priceCents: shop.priceCents },
        { restaurantId, id: fixedId(21), name: 'Sparkling water', priceCents: 300 },
        { restaurantId, id: fixedId(22), name: 'Seasonal tart', priceCents: 600, available: false },
      ])

      // Seed one completed order with history and one actionable order per restaurant.
      for (const [index, complete] of [true, false].entries()) {
        const quoteId = fixedId(30 + index)
        const orderId = fixedId(40 + index)
        const idempotencyKey = `seed-${index}`
        const createdAt = new Date(Date.parse(shop.createdAt) + index * 3_600_000)
        const fulfillmentAt = new Date(createdAt.getTime() + shop.preparationMinutes * 60_000)
        const subtotalCents = shop.priceCents * 2
        const feeCents = method === 'delivery' ? shop.deliveryFeeCents : 0
        const details = {
          restaurantId, customerId, method, createdAt, fulfillmentAt,
          subtotalCents, feeCents, totalCents: subtotalCents + feeCents,
        }
        const item = {
          menuItemId, name: shop.dish, quantity: 2, unitPriceCents: shop.priceCents,
          lineTotalCents: subtotalCents,
        }
        const initial = shop.autoAccept ? 'accepted' : 'pending'
        const event = { restaurantId, orderId, source: 'seed', operatorId }
        const history: (typeof orderEvents.$inferInsert)[] = [
          { ...event, version: 1, action: 'create', toStatus: initial, createdAt },
        ]
        if (complete) {
          if (!shop.autoAccept) {
            history.push({
              ...event, version: 2, action: 'accept', fromStatus: 'pending', toStatus: 'accepted',
              createdAt: new Date(createdAt.getTime() + 60_000),
            })
          }
          history.push({
            ...event, version: history.length + 1, action: 'complete', fromStatus: 'accepted',
            toStatus: 'completed', createdAt: fulfillmentAt,
          })
        }
        await tx.insert(quotes).values({ ...details, id: quoteId, items: [item] })
        await tx.insert(orderSubmissions).values({
          restaurantId, key: idempotencyKey, input: { quoteId, note: null },
        })
        await tx.insert(orders).values({
          ...details, id: orderId, quoteId, idempotencyKey, version: history.length,
          status: complete ? 'completed' : initial,
        })
        await tx.insert(orderItems).values({ restaurantId, orderId, ...item })
        await tx.insert(orderEvents).values(history)
      }
    }
  })
}
