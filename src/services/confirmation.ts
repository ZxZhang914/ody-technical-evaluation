import { and, eq, gt, sql } from 'drizzle-orm'
import { operationSchema } from '../agent/proposals'
import { agentProposals as proposals } from '../db/schema'
import { DomainError, notFound } from '../domain/errors'
import { changeSettings } from './catalog'
import type { ServiceContext } from './context'
import { applyAction } from './orders'

// This entry point is exclusively for authenticated operator routes. No tool invokes it.
export function decideProposal(
  ctx: ServiceContext, id: string, expectedVersion: number, decision: 'confirmed' | 'rejected',
) {
  const owned = and(
    eq(proposals.restaurantId, ctx.actor.restaurantId),
    eq(proposals.operatorId, ctx.actor.operatorId),
    eq(proposals.id, id),
  )
  return ctx.db.transaction(async db => {
    const now = ctx.now()
    // The conditional write serializes competing decisions. A stale target or a failed
    // domain write rolls back both this transition and any order history changes.
    const [proposal] = await db.update(proposals).set({
      status: decision, version: sql`${proposals.version} + 1`,
    }).where(and(
      owned, eq(proposals.status, 'pending'), eq(proposals.version, expectedVersion), gt(proposals.expiresAt, now),
    )).returning()

    if (!proposal) {
      const [current] = await db.select().from(proposals).where(owned)
      if (!current) notFound('Proposal')
      const expired = current.status === 'pending' && current.expiresAt <= now
      throw new DomainError('PROPOSAL_CONFLICT',
        expired ? 'This proposal expired. Request a new proposal.' : 'The proposal changed. Review its current status.',
        { currentVersion: current.version, status: current.status, expired })
    }

    const receipt = { proposalId: id, status: decision, version: proposal.version }
    if (decision === 'rejected') return receipt

    const operation = operationSchema.parse(proposal.operation)
    if (proposal.kind !== operation.kind) throw new Error('Inconsistent proposal')
    const scoped = { ...ctx, db }
    try {
      const result = operation.kind === 'settings'
        ? await changeSettings(scoped, proposal.targetVersion, operation.patch)
        : await applyAction(scoped, proposal.orderId!, operation.action, proposal.targetVersion, 'agent')
      return { ...receipt, resourceVersion: result.version }
    } catch (error) {
      if (error instanceof DomainError && error.code === 'VERSION_CONFLICT') {
        throw new DomainError(error.code, 'The target changed. Review it and request a new proposal.', error.details)
      }
      throw error
    }
  })
}
