import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi'
import { openAI, type Model } from '../agent/provider'
import { runAgent } from '../agent/run'
import { itemPatch, newCustomer, newItem } from '../db/validation'
import * as catalog from '../services/catalog'
import { createQuote, submitOrder } from '../services/checkout'
import { decideProposal } from '../services/confirmation'
import type { ServiceContext } from '../services/context'
import { applyAction, getOrder, listOrders } from '../services/orders'
import * as s from './schemas'

export type Env = {
  Bindings: { HYPERDRIVE: { connectionString: string }; OPENAI_API_KEY?: string; OPENAI_MODEL?: string }
  Variables: { service: ServiceContext }
}

const content = <T extends z.ZodType>(schema: T) => ({ 'application/json': { schema } })
const body = <T extends z.ZodType>(schema: T) => ({ content: content(schema), required: true })
const json = <T extends z.ZodType>(schema: T, description = 'Success') => ({ content: content(schema), description })
const errors = {
  400: json(s.error, 'Invalid request'), 401: json(s.error, 'Invalid bearer token'),
  404: json(s.error, 'Resource not found'), 500: json(s.error, 'Internal error'),
}
const writeErrors = {
  ...errors, 415: json(s.error, 'Expected JSON'), 422: json(s.error, 'Business rule violation'),
}
const conflict = json(s.error, 'Conflict. Review the error code and refresh before retrying.')

export function registerRoutes(app: OpenAPIHono<Env>, testModel?: Model) {
  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer' })
  const security = [{ bearerAuth: [] }]

  app.openapi(createRoute({
    method: 'get', path: '/api/restaurant', operationId: 'getRestaurant', security,
    responses: { 200: json(s.restaurant), ...errors },
  }), async c => c.json(await catalog.getRestaurant(c.var.service), 200))

  app.openapi(createRoute({
    method: 'get', path: '/api/settings', operationId: 'getSettings', security,
    responses: { 200: json(s.settings), ...errors },
  }), async c => c.json(await catalog.getSettings(c.var.service), 200))

  app.openapi(createRoute({
    method: 'patch', path: '/api/settings', operationId: 'changeSettings', security,
    request: { body: body(s.settingsChange) },
    responses: { 200: json(s.settings), ...writeErrors, 409: conflict },
  }), async c => {
    const { expectedVersion, patch } = c.req.valid('json')
    return c.json(await catalog.changeSettings(c.var.service, expectedVersion, patch), 200)
  })

  app.openapi(createRoute({
    method: 'get', path: '/api/menu-items', operationId: 'listMenu', security,
    responses: { 200: json(s.item.array()), ...errors },
  }), async c => c.json(await catalog.listMenu(c.var.service), 200))

  app.openapi(createRoute({
    method: 'post', path: '/api/menu-items', operationId: 'addItem', security,
    request: { body: body(newItem) },
    responses: { 201: json(s.item), ...writeErrors },
  }), async c => c.json(await catalog.addItem(c.var.service, c.req.valid('json')), 201))

  app.openapi(createRoute({
    method: 'patch', path: '/api/menu-items/{id}', operationId: 'editItem', security,
    request: { params: s.params, body: body(itemPatch) },
    responses: { 200: json(s.item), ...writeErrors },
  }), async c => c.json(await catalog.editItem(c.var.service, c.req.valid('param').id, c.req.valid('json')), 200))

  app.openapi(createRoute({
    method: 'get', path: '/api/customers', operationId: 'listCustomers', security,
    responses: { 200: json(s.customer.array()), ...errors },
  }), async c => c.json(await catalog.listCustomers(c.var.service), 200))

  app.openapi(createRoute({
    method: 'post', path: '/api/customers', operationId: 'addCustomer', security,
    request: { body: body(newCustomer) },
    responses: { 201: json(s.customer), ...writeErrors },
  }), async c => c.json(await catalog.addCustomer(c.var.service, c.req.valid('json')), 201))

  app.openapi(createRoute({
    method: 'post', path: '/api/quotes', operationId: 'createQuote', security,
    request: { body: body(s.cart) },
    responses: { 201: json(s.quote), ...writeErrors },
  }), async c => c.json(await createQuote(c.var.service, c.req.valid('json')), 201))

  app.openapi(createRoute({
    method: 'post', path: '/api/orders', operationId: 'submitOrder', security,
    request: { headers: s.keyHeader, body: body(s.submission) },
    responses: { 201: json(s.receipt, 'Created'), 200: json(s.receipt, 'Replayed'), ...writeErrors, 409: conflict },
  }), async c => {
    const { orderId, replayed } = await submitOrder(c.var.service, c.req.valid('header')['Idempotency-Key'], c.req.valid('json'))
    return replayed ? c.json({ orderId }, 200) : c.json({ orderId }, 201)
  })

  app.openapi(createRoute({
    method: 'get', path: '/api/orders', operationId: 'listOrders', security,
    request: { query: s.filters }, responses: { 200: json(s.order.array()), ...errors },
  }), async c => c.json(await listOrders(c.var.service, c.req.valid('query')), 200))

  app.openapi(createRoute({
    method: 'get', path: '/api/orders/{id}', operationId: 'getOrder', security,
    request: { params: s.params }, responses: { 200: json(s.detail), ...errors },
  }), async c => c.json(await getOrder(c.var.service, c.req.valid('param').id), 200))

  app.openapi(createRoute({
    method: 'post', path: '/api/orders/{id}/actions', operationId: 'applyOrderAction', security,
    request: { params: s.params, body: body(s.orderAction) },
    responses: { 200: json(s.order), ...writeErrors, 409: conflict },
  }), async c => {
    const { action, expectedVersion } = c.req.valid('json')
    return c.json(await applyAction(c.var.service, c.req.valid('param').id, action, expectedVersion), 200)
  })

  app.openapi(createRoute({
    method: 'post', path: '/api/agent/chat', operationId: 'chat', security,
    request: { body: body(s.chat) },
    responses: { 200: json(s.agentReply), ...writeErrors, 503: json(s.error, 'Model not configured') },
  }), async c => {
    const { OPENAI_API_KEY: key, OPENAI_MODEL: model } = c.env
    const provider = testModel ?? (key && model ? openAI(key, model) : undefined)
    if (!provider) {
      return c.json({ code: 'MODEL_UNCONFIGURED', message: 'Configure OPENAI_API_KEY and OPENAI_MODEL.' }, 503)
    }
    return c.json(await runAgent(c.var.service, c.req.valid('json').message, provider), 200)
  })

  for (const decision of ['confirm', 'reject'] as const) {
    app.openapi(createRoute({
      method: 'post', path: `/api/agent/proposals/{id}/${decision}`, operationId: decision + 'Proposal', security,
      request: { params: s.params, body: body(s.decision) },
      responses: { 200: json(s.decisionReceipt), ...writeErrors, 409: conflict },
    }), async c => {
      const result = await decideProposal(c.var.service, c.req.valid('param').id,
        c.req.valid('json').expectedVersion, decision === 'confirm' ? 'confirmed' : 'rejected')
      return c.json(result, 200)
    })
  }
}
