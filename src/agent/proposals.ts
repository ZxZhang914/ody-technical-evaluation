import { z } from 'zod'
import { agentProposals, orderStatus, type restaurantSettings } from '../db/schema'
import { action, settingsPatch } from '../db/validation'
import { transition, type Action, type Status } from '../domain/lifecycle'
import { validateSettingsChange } from '../services/catalog'
import type { ServiceContext } from '../services/context'

const status = z.enum(orderStatus.enumValues)
export const operationSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('settings'), before: settingsPatch, patch: settingsPatch }),
  z.strictObject({ kind: z.literal('order_action'), action, before: status, after: status }),
])
type Operation = z.infer<typeof operationSchema>

async function save(ctx: ServiceContext, targetVersion: number, orderId: string | null, operation: Operation) {
  const createdAt = ctx.now()
  const expiresAt = new Date(createdAt.getTime() + 10 * 60_000)
  const [row] = await ctx.db.insert(agentProposals).values({
    ...ctx.actor, kind: operation.kind, orderId, targetVersion, operation, createdAt, expiresAt,
  }).returning()
  if (!row) throw new Error('Proposal insert failed')
  return {
    id: row.id, restaurantId: row.restaurantId, orderId, targetVersion, operation,
    version: row.version, status: row.status, expiresAt: expiresAt.toISOString(),
  }
}

export function proposeSettings(
  ctx: ServiceContext, observed: typeof restaurantSettings.$inferSelect, input: z.infer<typeof settingsPatch>,
) {
  const patch = validateSettingsChange(observed, input)
  const keys = Object.keys(patch) as (keyof typeof patch)[]
  const before = settingsPatch.parse(Object.fromEntries(keys.map(key => [key, observed[key]])))
  return save(ctx, observed.version, null, { kind: 'settings', before, patch })
}

export function proposeOrderAction(
  ctx: ServiceContext, observed: { id: string; version: number; status: Status }, action: Action,
) {
  const before = observed.status
  return save(ctx, observed.version, observed.id, {
    kind: 'order_action', action, before, after: transition(before, action),
  })
}
