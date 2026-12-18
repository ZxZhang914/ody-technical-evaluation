import { and, eq, inArray } from 'drizzle-orm'
import { customers, menuItems, orderEvents, orderItems, orders, orderSubmissions, quotes } from '../db/schema'
import { DomainError, notFound } from '../domain/errors'
import { priceOrder, type CartItem, type Method } from '../domain/ordering'
import { getSettings } from './catalog'
import type { ServiceContext } from './context'

type Cart = { customerId: string; method: Method; items: CartItem[] }

// Always lock settings first, then the selected items in a stable order. The locks last
// through the snapshot writes, so a concurrent edit cannot split validation and commit.
async function currentPrice(ctx: ServiceContext, cart: Cart) {
  const { db, actor: { restaurantId } } = ctx
  const [customer] = await db.select({ id: customers.id }).from(customers).where(and(
    eq(customers.restaurantId, restaurantId), eq(customers.id, cart.customerId),
  ))
  if (!customer) notFound('Customer')
  const settings = await getSettings(ctx, true)
  const menu = await db.select().from(menuItems).where(and(
    eq(menuItems.restaurantId, restaurantId),
    inArray(menuItems.id, cart.items.map(i => i.menuItemId)),
  )).orderBy(menuItems.id).for('share')
  const createdAt = ctx.now()
  const priced = priceOrder(settings, cart.method, menu, cart.items, createdAt)
  return { priced, createdAt, autoAccept: settings.autoAccept }
}

export function createQuote(ctx: ServiceContext, cart: Cart) {
  return ctx.db.transaction(async db => {
    const { priced, createdAt } = await currentPrice({ ...ctx, db }, cart)
    const [quote] = await db.insert(quotes).values({
      restaurantId: ctx.actor.restaurantId, customerId: cart.customerId, ...priced, createdAt,
    }).returning()
    return quote!
  })
}

export function submitOrder(ctx: ServiceContext, key: string, input: { quoteId: string; note?: string }) {
  const { restaurantId, operatorId } = ctx.actor
  const { quoteId, note = null } = input
  return ctx.db.transaction(async db => {
    const [claimed] = await db.insert(orderSubmissions).values({
      restaurantId, key, input: { quoteId, note },
    }).onConflictDoNothing().returning({ key: orderSubmissions.key })

    if (!claimed) {
      // At READ COMMITTED a separate statement sees the winning transaction. Replay
      // before checking today's eligibility, even if the menu or settings changed.
      const [previous] = await db.select({ orderId: orders.id, input: orderSubmissions.input })
        .from(orderSubmissions).innerJoin(orders, and(
          eq(orders.restaurantId, orderSubmissions.restaurantId),
          eq(orders.idempotencyKey, orderSubmissions.key),
        )).where(and(eq(orderSubmissions.restaurantId, restaurantId), eq(orderSubmissions.key, key)))
      if (!previous) throw new Error('Missing order for committed submission')
      if (previous.input.quoteId !== quoteId || previous.input.note !== note) {
        throw new DomainError('IDEMPOTENCY_CONFLICT', 'This key belongs to a different submission. Use a new key.')
      }
      return { orderId: previous.orderId, replayed: true }
    }

    const [quote] = await db.select().from(quotes).where(and(
      eq(quotes.restaurantId, restaurantId), eq(quotes.id, quoteId),
    ))
    if (!quote) notFound('Quote')
    const { priced, createdAt, autoAccept } = await currentPrice({ ...ctx, db }, quote)
    if (quote.totalCents !== priced.totalCents) {
      throw new DomainError('PRICE_CHANGED', 'Request a new quote and review its total before ordering.', {
        quotedTotalCents: quote.totalCents, currentTotalCents: priced.totalCents,
      })
    }

    const { items, ...amounts } = priced
    const [order] = await db.insert(orders).values({
      restaurantId, customerId: quote.customerId, quoteId, note, idempotencyKey: key,
      ...amounts, createdAt, status: autoAccept ? 'accepted' : 'pending',
    }).onConflictDoNothing({ target: [orders.restaurantId, orders.quoteId] }).returning()
    if (!order) {
      throw new DomainError('QUOTE_ALREADY_USED', 'This quote already has an order. Request a new quote.')
    }
    const orderId = order.id
    await db.insert(orderItems).values(items.map(item => ({ ...item, restaurantId, orderId })))
    await db.insert(orderEvents).values({
      restaurantId, orderId, operatorId, source: 'manual', createdAt,
      version: order.version, action: 'create', toStatus: order.status,
    })
    return { orderId, replayed: false }
  }, { isolationLevel: 'read committed' })
}
