import { z } from '@hono/zod-openapi'
import { createSelectSchema } from 'drizzle-zod'
import { operationSchema } from '../agent/proposals'
import {
  agentProposals, customers, menuItems, orderEvents, orderItems,
  orders, orderStatus, quotes, restaurants, restaurantSettings,
} from '../db/schema'
import { action, expectedVersion, settingsPatch, textField, uuid, weeklyHoursSchema } from '../db/validation'
export { cart } from '../db/validation'

const timestamp = z.iso.datetime()
export const params = z.object({ id: uuid })
export const settingsChange = z.strictObject({ expectedVersion, patch: settingsPatch })
export const submission = z.strictObject({ quoteId: uuid, note: textField.optional() })
export const keyHeader = z.object({ 'Idempotency-Key': z.string().regex(/^[!-~]{1,128}$/) })
export const filters = z.strictObject({
  customerId: uuid.optional(), status: z.enum(orderStatus.enumValues).optional(),
})
export const orderAction = z.strictObject({ expectedVersion, action })

export const restaurant = createSelectSchema(restaurants).openapi('Restaurant')
export const settings = createSelectSchema(restaurantSettings, {
  weeklyHours: weeklyHoursSchema, updatedAt: timestamp,
}).openapi('Settings')
export const item = createSelectSchema(menuItems).openapi('MenuItem')
export const customer = createSelectSchema(customers).openapi('Customer')
const orderItem = createSelectSchema(orderItems)
const times = { fulfillmentAt: timestamp, createdAt: timestamp }
export const quote = createSelectSchema(quotes, {
  ...times,
  items: orderItem.omit({ restaurantId: true, orderId: true }).array(),
}).openapi('Quote')
export const receipt = z.object({ orderId: uuid }).openapi('OrderReceipt')
export const order = createSelectSchema(orders, times).omit({ idempotencyKey: true })
  .extend({ allowedActions: action.array() }).openapi('Order')
export const detail = order.extend({
  items: orderItem.array(),
  history: createSelectSchema(orderEvents, { createdAt: timestamp }).array(),
}).openapi('OrderDetail')
export const error = z.object({
  code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()).optional(),
}).openapi('ApiError')

export const chat = z.strictObject({ message: textField.trim().min(1) })
export const decision = z.strictObject({ expectedVersion })
const proposal = createSelectSchema(agentProposals, { operation: operationSchema, expiresAt: timestamp })
  .omit({ kind: true, operatorId: true, createdAt: true }).openapi('Proposal')
const toolTrace = z.object({
  name: z.string(), args: z.record(z.string(), z.unknown()).optional(),
  result: z.record(z.string(), z.unknown()).optional(), error: error.optional(),
}).openapi('ToolTrace')
export const agentReply = z.object({
  outcome: z.enum(['diagnosed', 'inspected', 'needs_confirmation', 'needs_clarification', 'failed']),
  code: z.string().optional(), message: z.string(), proposal: proposal.optional(), trace: toolTrace.array(),
}).openapi('AgentReply')
export const decisionReceipt = z.object({
  proposalId: uuid, status: z.enum(['confirmed', 'rejected']), version: expectedVersion,
  resourceVersion: expectedVersion.optional(),
}).openapi('DecisionReceipt')
