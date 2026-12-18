import { sql } from 'drizzle-orm'
import {
  boolean, check, foreignKey, index, integer, jsonb, pgEnum, pgTable,
  primaryKey, text, timestamp, unique, uuid,
} from 'drizzle-orm/pg-core'

export const fulfillmentMethod = pgEnum('fulfillment_method', ['pickup', 'delivery'])
export const orderStatus = pgEnum('order_status', [
  'pending', 'accepted', 'completed', 'rejected', 'cancelled',
])
export const eventAction = pgEnum('event_action', ['create', 'accept', 'reject', 'cancel', 'complete'])
export const proposalStatus = pgEnum('proposal_status', ['pending', 'confirmed', 'rejected'])
export const proposalKind = pgEnum('proposal_kind', ['settings', 'order_action'])

export const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type WeeklyHours = Record<typeof weekdays[number], { open: string; close: string } | null>
export type PricedItem = {
  menuItemId: string
  name: string
  quantity: number
  unitPriceCents: number
  lineTotalCents: number
}

const id = () => uuid('id').defaultRandom().notNull()
const version = () => integer('version').default(1).notNull()
const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull()

export const restaurants = pgTable('restaurants', {
  id: id().primaryKey(),
  name: text('name').notNull(),
})

const restaurantId = () => uuid('restaurant_id').notNull().references(() => restaurants.id)

export const restaurantSettings = pgTable('restaurant_settings', {
  restaurantId: restaurantId().primaryKey(),
  acceptingOrders: boolean('accepting_orders').notNull(),
  pickupEnabled: boolean('pickup_enabled').notNull(),
  deliveryEnabled: boolean('delivery_enabled').notNull(),
  timezone: text('timezone').notNull(),
  weeklyHours: jsonb('weekly_hours').$type<WeeklyHours>().notNull(),
  preparationMinutes: integer('preparation_minutes').notNull(),
  pickupMinimumCents: integer('pickup_minimum_cents').notNull(),
  deliveryMinimumCents: integer('delivery_minimum_cents').notNull(),
  deliveryFeeCents: integer('delivery_fee_cents').notNull(),
  autoAccept: boolean('auto_accept').notNull(),
  version: version(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [
  check('settings_version', sql`${t.version} > 0`),
  check('settings_nonnegative', sql`${t.preparationMinutes} >= 0 and ${t.pickupMinimumCents} >= 0
    and ${t.deliveryMinimumCents} >= 0 and ${t.deliveryFeeCents} >= 0`),
])

export const menuItems = pgTable('menu_items', {
  restaurantId: restaurantId(),
  id: id(),
  name: text('name').notNull(),
  description: text('description'),
  priceCents: integer('price_cents').notNull(),
  available: boolean('available').default(true).notNull(),
}, t => [
  primaryKey({ columns: [t.restaurantId, t.id] }),
  check('menu_price', sql`${t.priceCents} >= 0`),
])

export const customers = pgTable('customers', {
  restaurantId: restaurantId(),
  id: id(),
  name: text('name').notNull(),
}, t => [primaryKey({ columns: [t.restaurantId, t.id] })])

const pricing = () => ({
  method: fulfillmentMethod('method').notNull(),
  subtotalCents: integer('subtotal_cents').notNull(),
  feeCents: integer('fee_cents').notNull(),
  totalCents: integer('total_cents').notNull(),
  fulfillmentAt: timestamp('fulfillment_at', { withTimezone: true }).notNull(),
})

export const quotes = pgTable('quotes', {
  restaurantId: restaurantId(),
  id: id(),
  customerId: uuid('customer_id').notNull(),
  items: jsonb('items').$type<PricedItem[]>().notNull(),
  ...pricing(),
  createdAt: createdAt(),
}, t => [
  primaryKey({ columns: [t.restaurantId, t.id] }),
  foreignKey({ name: 'quote_customer_fk', columns: [t.restaurantId, t.customerId], foreignColumns: [customers.restaurantId, customers.id] }),
  check('quote_amounts', sql`${t.subtotalCents} >= 0 and ${t.feeCents} >= 0
    and ${t.totalCents} = ${t.subtotalCents} + ${t.feeCents}
    and (${t.method} = 'delivery' or ${t.feeCents} = 0)`),
])

// The unique key is claimed in the same transaction that creates the order.
export const orderSubmissions = pgTable('order_submissions', {
  restaurantId: restaurantId(),
  key: text('idempotency_key').notNull(),
  input: jsonb('input').$type<{ quoteId: string; note: string | null }>().notNull(),
}, t => [primaryKey({ columns: [t.restaurantId, t.key] })])

export const orders = pgTable('orders', {
  restaurantId: restaurantId(),
  id: id(),
  customerId: uuid('customer_id').notNull(),
  quoteId: uuid('quote_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  note: text('note'),
  ...pricing(),
  status: orderStatus('status').notNull(),
  version: version(),
  createdAt: createdAt(),
}, t => [
  primaryKey({ columns: [t.restaurantId, t.id] }),
  foreignKey({ name: 'order_customer_fk', columns: [t.restaurantId, t.customerId], foreignColumns: [customers.restaurantId, customers.id] }),
  foreignKey({ name: 'order_quote_fk', columns: [t.restaurantId, t.quoteId], foreignColumns: [quotes.restaurantId, quotes.id] }),
  foreignKey({
    name: 'order_submission_fk',
    columns: [t.restaurantId, t.idempotencyKey],
    foreignColumns: [orderSubmissions.restaurantId, orderSubmissions.key],
  }),
  unique('orders_quote').on(t.restaurantId, t.quoteId),
  unique('orders_submission').on(t.restaurantId, t.idempotencyKey),
  index('orders_history').on(t.restaurantId, t.createdAt, t.id),
  check('order_version', sql`${t.version} > 0`),
  check('order_amounts', sql`${t.subtotalCents} >= 0 and ${t.feeCents} >= 0
    and ${t.totalCents} = ${t.subtotalCents} + ${t.feeCents}
    and (${t.method} = 'delivery' or ${t.feeCents} = 0)`),
])

export const orderItems = pgTable('order_items', {
  restaurantId: restaurantId(),
  orderId: uuid('order_id').notNull(),
  menuItemId: uuid('menu_item_id').notNull(),
  name: text('name').notNull(),
  quantity: integer('quantity').notNull(),
  unitPriceCents: integer('unit_price_cents').notNull(),
  lineTotalCents: integer('line_total_cents').notNull(),
}, t => [
  primaryKey({ columns: [t.restaurantId, t.orderId, t.menuItemId] }),
  foreignKey({ name: 'line_order_fk', columns: [t.restaurantId, t.orderId], foreignColumns: [orders.restaurantId, orders.id] }),
  foreignKey({ name: 'line_menu_item_fk', columns: [t.restaurantId, t.menuItemId], foreignColumns: [menuItems.restaurantId, menuItems.id] }),
  check('order_line', sql`${t.quantity} > 0 and ${t.unitPriceCents} >= 0
    and ${t.lineTotalCents} = ${t.unitPriceCents} * ${t.quantity}`),
])

export const orderEvents = pgTable('order_events', {
  restaurantId: restaurantId(),
  orderId: uuid('order_id').notNull(),
  version: integer('version').notNull(),
  action: eventAction('action').notNull(),
  fromStatus: orderStatus('from_status'),
  toStatus: orderStatus('to_status').notNull(),
  source: text('source').notNull(),
  operatorId: text('operator_id').notNull(),
  createdAt: createdAt(),
}, t => [
  primaryKey({ columns: [t.restaurantId, t.orderId, t.version] }),
  foreignKey({ name: 'event_order_fk', columns: [t.restaurantId, t.orderId], foreignColumns: [orders.restaurantId, orders.id] }),
  check('event_version', sql`${t.version} > 0`),
])

export const agentProposals = pgTable('agent_proposals', {
  restaurantId: restaurantId(),
  id: id(),
  operatorId: text('operator_id').notNull(),
  kind: proposalKind('kind').notNull(),
  orderId: uuid('order_id'),
  targetVersion: integer('target_version').notNull(),
  operation: jsonb('operation').notNull(),
  status: proposalStatus('status').default('pending').notNull(),
  version: version(),
  createdAt: createdAt(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, t => [
  primaryKey({ columns: [t.restaurantId, t.id] }),
  foreignKey({ name: 'proposal_order_fk', columns: [t.restaurantId, t.orderId], foreignColumns: [orders.restaurantId, orders.id] }),
  check('proposal_versions', sql`${t.version} > 0 and ${t.targetVersion} > 0`),
  check('proposal_target', sql`(${t.kind} = 'order_action') = (${t.orderId} is not null)`),
])
