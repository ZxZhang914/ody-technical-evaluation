import { and, eq, sql } from 'drizzle-orm'
import type { z } from 'zod'
import { customers, menuItems, restaurants, restaurantSettings } from '../db/schema'
import { itemPatch, newCustomer, newItem, settingsInsertSchema, settingsPatch } from '../db/validation'
import { notFound, versionConflict } from '../domain/errors'
import type { ServiceContext } from './context'

export async function getRestaurant({ db, actor }: ServiceContext) {
  const [row] = await db.select().from(restaurants).where(eq(restaurants.id, actor.restaurantId))
  return row ?? notFound('Restaurant')
}

export async function getSettings({ db, actor }: ServiceContext, lockForPricing = false) {
  const query = db.select().from(restaurantSettings).where(eq(restaurantSettings.restaurantId, actor.restaurantId))
  const [row] = await (lockForPricing ? query.for('share') : query)
  return row ?? notFound('Settings')
}

export function validateSettingsChange(current: typeof restaurantSettings.$inferSelect, patch: z.infer<typeof settingsPatch>) {
  const changes = settingsPatch.parse(patch)
  settingsInsertSchema.parse({ ...current, ...changes })
  return changes
}

export async function changeSettings(ctx: ServiceContext, expectedVersion: number, patch: z.infer<typeof settingsPatch>) {
  const current = await getSettings(ctx)
  if (current.version !== expectedVersion) versionConflict(current.version)
  const changes = validateSettingsChange(current, patch)
  // A single compare-and-swap also works inside a caller's transaction.
  const [updated] = await ctx.db.update(restaurantSettings).set({
    ...changes, updatedAt: ctx.now(), version: sql`${restaurantSettings.version} + 1`,
  }).where(and(
    eq(restaurantSettings.restaurantId, ctx.actor.restaurantId),
    eq(restaurantSettings.version, expectedVersion),
  )).returning()
  if (!updated) versionConflict((await getSettings(ctx)).version)
  return updated
}

export function listMenu({ db, actor }: ServiceContext) {
  return db.select().from(menuItems).where(eq(menuItems.restaurantId, actor.restaurantId)).orderBy(menuItems.id)
}

export async function addItem({ db, actor }: ServiceContext, input: z.infer<typeof newItem>) {
  const [item] = await db.insert(menuItems).values({
    ...newItem.parse(input), restaurantId: actor.restaurantId,
  }).returning()
  return item!
}

export async function editItem({ db, actor }: ServiceContext, id: string, input: z.infer<typeof itemPatch>) {
  const [item] = await db.update(menuItems).set(itemPatch.parse(input)).where(and(
    eq(menuItems.restaurantId, actor.restaurantId), eq(menuItems.id, id),
  )).returning()
  return item ?? notFound('Menu item')
}

export function listCustomers({ db, actor }: ServiceContext) {
  return db.select().from(customers).where(eq(customers.restaurantId, actor.restaurantId)).orderBy(customers.id)
}

export async function addCustomer({ db, actor }: ServiceContext, input: z.infer<typeof newCustomer>) {
  const [customer] = await db.insert(customers).values({
    ...newCustomer.parse(input), restaurantId: actor.restaurantId,
  }).returning()
  return customer!
}
