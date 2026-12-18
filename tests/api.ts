import { expect } from 'vitest'
import type { Model } from '../src/agent/provider'
import { createApp } from '../src/index'
import { testDatabaseUrl } from '../scripts/env'
import * as schema from '../src/db/schema'
import { withTestDb } from './database'
import { quote } from '../src/http/schemas'

export const ids = {
  missing: '90000000-0000-4000-8000-000000000099',
  customer: '10000000-0000-4000-8000-000000000010',
  pasta: '10000000-0000-4000-8000-000000000020',
  water: '10000000-0000-4000-8000-000000000021',
  unavailable: '10000000-0000-4000-8000-000000000022',
  pending: '10000000-0000-4000-8000-000000000041',
  completed: '10000000-0000-4000-8000-000000000040',
  lunaCustomer: '20000000-0000-4000-8000-000000000010',
  toast: '20000000-0000-4000-8000-000000000020',
  accepted: '20000000-0000-4000-8000-000000000041',
}

export const basket = {
  customerId: ids.customer, method: 'delivery',
  items: [{ menuItemId: ids.pasta, quantity: 1 }, { menuItemId: ids.water, quantity: 1 }],
}
export const lunaBasket = {
  customerId: ids.lunaCustomer, method: 'pickup', items: [{ menuItemId: ids.toast, quantity: 1 }],
}

export function api(clock = () => new Date('2025-01-17T03:00:00Z'), model?: Model) {
  const app = createApp(clock, model)
  const env = { HYPERDRIVE: { connectionString: testDatabaseUrl() } }

  async function request(method: string, path: string, body?: unknown, key?: string, token = 'demo-olive') {
    const headers = new Headers()
    if (token) headers.set('Authorization', 'Bearer ' + token)
    if (key) headers.set('Idempotency-Key', key)
    if (body !== undefined) headers.set('Content-Type', 'application/json')
    const response = await app.request('/api' + path, { method, body: JSON.stringify(body), headers }, env)
    return { status: response.status, data: await response.json() }
  }
  async function getQuote(cart: unknown = basket, token?: string) {
    const result = await request('POST', '/quotes', cart, undefined, token)
    expect(result.status, JSON.stringify(result.data)).toBe(201)
    return quote.parse(result.data)
  }
  const set = (patch: unknown, expectedVersion = 1) => request('PATCH', '/settings', { expectedVersion, patch })
  const submit = (quoteId: string, key = 'retry-1', note?: string) =>
    request('POST', '/orders', { quoteId, note }, key)
  const act = (id: string, action: string, expectedVersion = 1) =>
    request('POST', `/orders/${id}/actions`, { action, expectedVersion })
  return { request, getQuote, set, submit, act }
}

// Observe committed state on an independent connection after HTTP responses.
export function state() {
  return withTestDb(async db => ({
    restaurants: await db.select().from(schema.restaurants).orderBy(schema.restaurants.id),
    settings: await db.select().from(schema.restaurantSettings).orderBy(schema.restaurantSettings.restaurantId),
    menu: await db.select().from(schema.menuItems).orderBy(schema.menuItems.id),
    customers: await db.select().from(schema.customers).orderBy(schema.customers.id),
    quotes: await db.select().from(schema.quotes).orderBy(schema.quotes.id),
    submissions: await db.select().from(schema.orderSubmissions)
      .orderBy(schema.orderSubmissions.restaurantId, schema.orderSubmissions.key),
    orders: await db.select().from(schema.orders).orderBy(schema.orders.id),
    items: await db.select().from(schema.orderItems).orderBy(schema.orderItems.orderId, schema.orderItems.menuItemId),
    history: await db.select().from(schema.orderEvents).orderBy(schema.orderEvents.orderId, schema.orderEvents.version),
  }))
}
