import { expect, vi } from 'vitest'
import type { Model } from '../../src/agent/provider'
import { agentProposals } from '../../src/db/schema'
import { agentReply } from '../../src/http/schemas'
import { api, ids } from '../api'
import { withTestDb } from '../database'

type Call = Awaited<ReturnType<Model>>
export const deliveryChange = { deliveryMinimumCents: 2000, deliveryFeeCents: 350 }
export const settingsRequest = 'Set the delivery minimum to €20 and the fee to €3.50. Leave pickup unchanged.'
export const settingsCalls = [
  { name: 'get_settings', args: {} },
  { name: 'propose_settings_change', args: { patch: deliveryChange } },
]
export const cancelCalls = (orderId = ids.pending) => [
  { name: 'get_order', args: { orderId } },
  { name: 'propose_order_action', args: { orderId, action: 'cancel' } },
]

export function agent(calls: Call[], clock?: () => Date) {
  const model = vi.fn<Model>(async ({ observations }) => {
    const next = calls[observations.length]
    if (!next) throw new Error('Unexpected model call')
    return next
  })
  const { request } = api(clock, model)
  async function chat(message: string, token?: string) {
    const reply = await request('POST', '/agent/chat', { message }, undefined, token)
    expect(reply.status, JSON.stringify(reply.data)).toBe(200)
    return agentReply.parse(reply.data)
  }
  return { chat, model }
}

export function savedProposals() {
  return withTestDb(db => db.select().from(agentProposals))
}

export function decide(id: string, decision = 'confirm', expectedVersion = 1, token?: string, clock?: () => Date) {
  // Confirmation uses a new application instance, no prior chat session and no model.
  return api(clock).request('POST', `/agent/proposals/${id}/${decision}`, { expectedVersion }, undefined, token)
}
