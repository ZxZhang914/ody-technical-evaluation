import { createInsertSchema } from 'drizzle-zod'
import { z } from 'zod'
import { restaurantSettings, weekdays } from './schema'

const windowSchema = z.strictObject({ open: z.string(), close: z.string() })
export const settingsInsertSchema = createInsertSchema(restaurantSettings, {
  weeklyHours: z.record(z.enum(weekdays), windowSchema.nullable()),
})
