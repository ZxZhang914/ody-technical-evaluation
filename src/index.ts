import { OpenAPIHono, z } from '@hono/zod-openapi'
import { sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { Model } from './agent/provider'
import { withDatabase } from './db/client'
import { demoOperator } from './demo'
import { DomainError } from './domain/errors'
import { registerRoutes, type Env } from './http/routes'

export const apiSpec = { openapi: '3.0.3', info: { title: 'Odyssey ordering', version: '1.0.0' } }
const conflicts = new Set(['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'PRICE_CHANGED', 'QUOTE_ALREADY_USED', 'PROPOSAL_CONFLICT'])

export function createApp(now: () => Date = () => new Date(), testModel?: Model) {
  const app = new OpenAPIHono<Env>({
    defaultHook(result) {
      if (!result.success) throw result.error
    },
  })

  app.onError((error, c) => {
    if (error instanceof DomainError) {
      const { code, message, details } = error
      const status = code === 'NOT_FOUND' ? 404 : conflicts.has(code) ? 409 : 422
      return c.json({ code, message, details }, status)
    }
    if (error instanceof z.ZodError) {
      const issues = error.issues.map(({ path, message }) => ({ path, message }))
      return c.json({ code: 'INVALID_REQUEST', message: 'Check the request fields.', details: { issues } }, 400)
    }
    if (error instanceof HTTPException) {
      return c.json({ code: 'INVALID_REQUEST', message: error.message }, error.status)
    }
    return c.json({ code: 'INTERNAL_ERROR', message: 'Unable to complete the operation.' }, 500)
  })

  app.get('/health', async c => {
    try {
      await withDatabase(c.env.HYPERDRIVE.connectionString, db => db.execute(sql`select 1`))
      return c.json({ ok: true })
    } catch {
      return c.json({ ok: false }, 503)
    }
  })

  app.use('/api/*', async (c, next) => {
    // The panel uses the same URLs for different operators and restaurants.
    c.header('Cache-Control', 'private, no-store')
    const token = /^Bearer ([^\s]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1]
    const actor = token && demoOperator(token)
    if (!actor) {
      c.header('WWW-Authenticate', 'Bearer')
      return c.json({ code: 'UNAUTHORIZED', message: 'A valid bearer token is required.' }, 401)
    }
    if (!(c.req.method === 'GET' && c.req.path === '/api/orders') && Object.keys(c.req.query()).length) {
      return c.json({ code: 'INVALID_REQUEST', message: 'Unexpected query parameters.' }, 400)
    }
    await withDatabase(c.env.HYPERDRIVE.connectionString, async db => {
      c.set('service', { db, actor, now })
      await next()
    })
  })

  registerRoutes(app, testModel)
  app.doc('/openapi.json', apiSpec)
  return app
}

export default createApp()
