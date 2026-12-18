import { createInsertSchema } from 'drizzle-zod'
import { z } from 'zod'
import { customers, eventAction, fulfillmentMethod, menuItems, restaurantSettings } from './schema'

export const pgMax = 2_147_483_647
export const uuid = z.uuid().toLowerCase()
export const expectedVersion = z.int().positive().max(pgMax)
export const action = z.enum(eventAction.enumValues).exclude(['create'])
export const cart = z.strictObject({
  customerId: uuid,
  method: z.enum(fulfillmentMethod.enumValues),
  items: z.array(z.strictObject({
    menuItemId: uuid, quantity: z.int().positive().max(pgMax),
  })).min(1).max(100),
})
const nonnegative = z.int().min(0).max(pgMax)
const windowSchema = z.strictObject({
  open: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  close: z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/),
}).refine(w => w.open !== w.close, 'Use null for a closed day or 00:00 to 24:00 for all day').nullable()

export const weeklyHoursSchema = z.strictObject({
  mon: windowSchema, tue: windowSchema, wed: windowSchema, thu: windowSchema,
  fri: windowSchema, sat: windowSchema, sun: windowSchema,
})

const timeZone = z.string().min(1).refine(zone => {
  if (/^[+-]/.test(zone)) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
}, 'Use a valid IANA timezone')

export const settingsInsertSchema = createInsertSchema(restaurantSettings, {
  weeklyHours: weeklyHoursSchema,
  timezone: timeZone,
  preparationMinutes: nonnegative,
  pickupMinimumCents: nonnegative,
  deliveryMinimumCents: nonnegative,
  deliveryFeeCents: nonnegative,
})

const writableSettings = settingsInsertSchema.omit({ restaurantId: true, version: true, updatedAt: true })
export const settingsPatch = writableSettings.partial().strict()
  .refine(patch => Object.keys(patch).length > 0, 'Specify at least one setting')

// PostgreSQL text and JSONB cannot represent NUL or unpaired UTF-16 surrogates.
// Unicode mode treats a valid surrogate pair as one code point.
export const textField = z.string().max(2000).refine(value => !/[\u0000\uD800-\uDFFF]/u.test(value), 'Invalid text')
const name = textField.trim().min(1).max(200)
export const newCustomer = createInsertSchema(customers, { name }).pick({ name: true }).strict()
export const newItem = createInsertSchema(menuItems, {
  name, priceCents: nonnegative, description: textField.nullable().optional(),
}).omit({ id: true, restaurantId: true }).strict()
export const itemPatch = newItem.partial().refine(patch => Object.keys(patch).length > 0, 'Specify a change')
