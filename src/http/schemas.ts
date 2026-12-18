import { z } from '@hono/zod-openapi'
import { createSelectSchema } from 'drizzle-zod'
import {
  customers, eventAction, fulfillmentMethod, menuItems, orderEvents, orderItems,
  orders, orderStatus, quotes, restaurants, restaurantSettings,
} from '../db/schema'
import { pgMax, settingsPatch, textField, weeklyHoursSchema } from '../db/validation'

const uuid = z.uuid().toLowerCase()
const timestamp = z.iso.datetime()
const expectedVersion = z.int().positive().max(pgMax)
const action = z.enum(eventAction.enumValues).exclude(['create'])
export const params = z.object({ id: uuid })
export const settingsChange = z.strictObject({ expectedVersion, patch: settingsPatch })
export const cart = z.strictObject({
  customerId: uuid,
  method: z.enum(fulfillmentMethod.enumValues),
  items: z.array(z.strictObject({
    menuItemId: uuid, quantity: z.int().positive().max(pgMax),
  })).min(1).max(100),
})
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
