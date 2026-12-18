import { and, asc, desc, eq, lte, sql } from 'drizzle-orm'
import { orderEvents, orderItems, orders } from '../db/schema'
import { notFound, versionConflict } from '../domain/errors'
import { allowedActions, transition, type Action, type Status } from '../domain/lifecycle'
import type { ServiceContext } from './context'

function summary({ idempotencyKey: _key, ...order }: typeof orders.$inferSelect) {
  return { ...order, allowedActions: allowedActions(order.status) }
}

export async function listOrders(
  { db, actor }: ServiceContext, filters: { customerId?: string; status?: Status },
) {
  const rows = await db.select().from(orders).where(and(
    eq(orders.restaurantId, actor.restaurantId),
    filters.customerId ? eq(orders.customerId, filters.customerId) : undefined,
    filters.status && eq(orders.status, filters.status),
  )).orderBy(desc(orders.createdAt), desc(orders.id))
  return rows.map(summary)
}

async function findOrder({ db, actor }: ServiceContext, id: string) {
  const [order] = await db.select().from(orders).where(and(
    eq(orders.restaurantId, actor.restaurantId), eq(orders.id, id),
  ))
  return order ?? notFound('Order')
}

export async function getOrder(ctx: ServiceContext, id: string) {
  const { db, actor: { restaurantId } } = ctx
  const order = await findOrder(ctx, id)
  const items = await db.select().from(orderItems).where(and(
    eq(orderItems.restaurantId, restaurantId), eq(orderItems.orderId, id),
  )).orderBy(orderItems.menuItemId)
  // Events are append-only. A concurrent action must not appear ahead of this snapshot.
  const history = await db.select().from(orderEvents).where(and(
    eq(orderEvents.restaurantId, restaurantId), eq(orderEvents.orderId, id),
    lte(orderEvents.version, order.version),
  )).orderBy(asc(orderEvents.version))
  return { ...summary(order), items, history }
}

export function applyAction(
  ctx: ServiceContext, id: string, action: Action, expectedVersion: number, source: 'manual' | 'agent' = 'manual',
) {
  const { restaurantId, operatorId } = ctx.actor
  return ctx.db.transaction(async db => {
    const current = await findOrder({ ...ctx, db }, id)
    if (current.version !== expectedVersion) versionConflict(current.version)
    const status = transition(current.status, action)
    const [updated] = await db.update(orders).set({
      status, version: sql`${orders.version} + 1`,
    }).where(and(
      eq(orders.restaurantId, restaurantId), eq(orders.id, id),
      eq(orders.version, expectedVersion), eq(orders.status, current.status),
    )).returning()
    if (!updated) versionConflict((await findOrder({ ...ctx, db }, id)).version)
    await db.insert(orderEvents).values({
      restaurantId, operatorId, orderId: id, source, version: updated.version,
      action, fromStatus: current.status, toStatus: status, createdAt: ctx.now(),
    })
    return summary(updated)
  })
}
