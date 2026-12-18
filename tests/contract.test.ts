import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { unstable_dev } from 'wrangler'
import { testDatabaseUrl } from '../scripts/env'
import app, { apiSpec } from '../src/index'
import { detail, quote, receipt } from '../src/http/schemas'
import { basket, state } from './api'
import { resetTestDatabase } from './database'

const published = JSON.parse(readFileSync('contracts/openapi.json', 'utf8'))

test('I04 · published OpenAPI matches the Hono routes and covers authorization, retry and conflict', () => {
  const spec = app.getOpenAPIDocument(apiSpec)
  expect(JSON.parse(JSON.stringify(spec))).toEqual(published)
  expect(spec.components?.securitySchemes?.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' })
  const operations = Object.values(spec.paths).flatMap(path => [path?.get, path?.post, path?.patch].filter(Boolean))
  expect(operations).toHaveLength(16)
  expect(new Set(operations.map(op => op!.operationId)).size).toBe(16)
  expect(operations.filter(op => !['chat', 'confirmProposal', 'rejectProposal'].includes(op!.operationId!))).toHaveLength(13)
  expect(spec.paths['/api/agent/proposals/{id}/confirm']?.post?.responses[409]).toBeDefined()
  expect(spec.paths['/api/agent/proposals/{id}/reject']?.post?.responses[409]).toBeDefined()
  for (const op of operations) {
    expect(op!.security).toEqual([{ bearerAuth: [] }])
    expect(op!.responses[401]).toBeDefined()
  }
  expect(spec.paths['/api/orders']?.post?.parameters).toMatchObject([
    { in: 'header', name: 'Idempotency-Key', required: true },
  ])
  expect(spec.paths['/api/orders']?.post?.responses[409]).toBeDefined()
  expect(spec.paths['/api/settings']?.patch?.responses[409]).toBeDefined()
  expect(spec.paths['/api/orders/{id}/actions']?.post?.responses[409]).toBeDefined()
})

test('Worker · real HTTP quote, order, replay, action, version conflict and history on isolated PostgreSQL', async () => {
  await resetTestDatabase()
  vi.stubEnv('CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE', testDatabaseUrl())
  vi.stubEnv('CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV', 'false')
  const worker = await unstable_dev('src/index.ts', {
    local: true, port: 0, logLevel: 'error',
    experimental: { disableExperimentalWarning: true, watch: false },
  })
  try {
    const post = (path: string, data: unknown, key?: string) => worker.fetch('/api' + path, {
      method: 'POST',
      headers: {
        authorization: 'Bearer demo-olive', 'content-type': 'application/json',
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body: JSON.stringify(data),
    })
    expect((await worker.fetch('/api/settings')).status).toBe(401)
    const settings = await worker.fetch('/api/settings', { headers: { Authorization: 'Bearer demo-olive' } })
    expect(settings.status).toBe(200)
    expect(settings.headers.get('cache-control')).toContain('no-store')
    expect(await (await worker.fetch('/openapi.json')).json()).toEqual(published)
    const quoted = await post('/quotes', basket)
    expect(quoted.status).toBe(201)
    const quoteId = quote.parse(await quoted.json()).id
    const place = () => post('/orders', { quoteId }, 'worker-retry')
    const receipts = await Promise.all([place(), place()])
    expect(receipts.map(r => r.status).sort()).toEqual([200, 201])
    const { orderId } = receipt.parse(await receipts[0].json())
    expect(await receipts[1].json()).toEqual({ orderId })
    const action = { action: 'accept', expectedVersion: 1 }
    const path = '/orders/' + orderId
    const accept = () => post(path + '/actions', action)
    const actions = await Promise.all([accept(), accept()])
    expect(actions.map(r => r.status).sort()).toEqual([200, 409])
    const update = (deliveryFeeCents: number) => worker.fetch('/api/settings', {
      method: 'PATCH',
      headers: { authorization: 'Bearer demo-olive', 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: 1, patch: { deliveryFeeCents } }),
    })
    const changes = await Promise.all([update(300), update(400)])
    expect(changes.map(r => r.status).sort()).toEqual([200, 409])
    const saved = await worker.fetch('/api' + path, { headers: { Authorization: 'Bearer demo-olive' } })
    expect(detail.parse(await saved.json())).toMatchObject({
      id: orderId, version: 2, status: 'accepted', totalCents: 1800,
      history: [{ action: 'create' }, { action: 'accept' }],
    })
    const committed = await state()
    expect(committed.settings[0]?.version).toBe(2)
    expect(committed.orders.filter(o => o.quoteId === quoteId)).toHaveLength(1)
    expect(committed.history.filter(e => e.orderId === orderId)).toHaveLength(2)
  } finally {
    await worker.stop()
  }
}, 30_000)
