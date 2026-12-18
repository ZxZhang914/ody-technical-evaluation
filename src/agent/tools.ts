import { z } from 'zod'
import { action, cart, settingsPatch, uuid } from '../db/validation'
import { assessCart, orderingBlockers, type CartItem, type Method } from '../domain/ordering'
import { getSettings, listMenu } from '../services/catalog'
import type { ServiceContext } from '../services/context'
import { getOrder } from '../services/orders'
import { proposeOrderAction, proposeSettings } from './proposals'

const questions = {
  method: 'Do you mean pickup or delivery?',
  items: 'Which menu item IDs and quantities should I check?',
  order: 'Which order ID should I inspect or change?',
  action: 'Which order action do you want?',
  setting: 'Which setting should change, and what should the new value be?',
  amount: 'What exact amount should I use?',
  request: 'What would you like to inspect or change? Please include the target and desired result.',
}

// Only these shapes are available to the model. Every call is parsed again on the server.
export const tools = {
  diagnose_ordering: {
    description: 'Explain why customers cannot place orders right now. Checks settings, hours and menu for delivery or pickup. Only include items if the user provided IDs and quantities.',
    schema: cart.omit({ customerId: true }).partial({ items: true }),
  },
  get_settings: { description: 'Read current restaurant settings.', schema: z.strictObject({}) },
  get_order: {
    description: 'Inspect an order identified by the operator.',
    schema: z.strictObject({ orderId: uuid }),
  },
  propose_settings_change: {
    description: 'After get_settings, propose only explicitly requested fields. All monetary fields are integer cents.',
    schema: z.strictObject({ patch: settingsPatch }),
  },
  propose_order_action: {
    description: 'After get_order, propose one allowed action for the same order.',
    schema: z.strictObject({ orderId: uuid, action }),
  },
  request_clarification: {
    description: 'Ask the operator to clarify missing or ambiguous information.',
    schema: z.strictObject({ missing: z.enum(Object.keys(questions) as (keyof typeof questions)[]) }),
  },
  report: {
    description: 'Show the last read result to the operator without proposing a change.',
    schema: z.strictObject({}),
  },
}

export type ToolName = keyof typeof tools
export type ToolCall = {
  [K in ToolName]: { name: K; args: z.infer<typeof tools[K]['schema']> }
}[ToolName]
export type Observation = ToolCall & { result: Record<string, unknown> }

async function diagnose(ctx: ServiceContext, method: Method, items?: CartItem[]) {
  // Both reads must describe one committed state, even if an operator edits the menu mid-call.
  const { settings, menu, now } = await ctx.db.transaction(async db => {
    const scoped = { ...ctx, db }
    const settings = await getSettings(scoped)
    const now = ctx.now()
    return { settings, now, menu: await listMenu(scoped) }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  const assessment = items
    ? assessCart(settings, method, menu, items, now)
    : orderingBlockers(settings, method, now)
  const { blockers, minimumCents, fulfillmentAt } = assessment
  const availableItemCount = menu.filter(item => item.available).length
  if (availableItemCount === 0) {
    blockers.push({ code: 'NO_AVAILABLE_ITEMS', message: 'There are no available menu items.' })
  }
  const result = {
    method, blockers, minimumCents, availableItemCount, timezone: settings.timezone,
    fulfillmentAt: fulfillmentAt.toISOString(),
    ...('subtotalCents' in assessment ? { subtotalCents: assessment.subtotalCents } : {}),
  }
  const explanation = blockers.length
    ? blockers.map(reason => reason.message).join(' ')
    : 'No blocker found for the supplied information.'
  const localTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: settings.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit',
  }).format(fulfillmentAt)
  return {
    outcome: 'diagnosed' as const, result,
    message: `ASAP ${method} would be ${localTime} (${settings.timezone}). ${explanation} ` +
      `The minimum subtotal is €${(minimumCents / 100).toFixed(2)}. Available items total ${availableItemCount}.`,
  }
}

function clarify(missing: keyof typeof questions) {
  return { outcome: 'needs_clarification' as const, message: questions[missing], result: { missing } }
}

// Observations belong to one authenticated turn. The model never supplies a version,
// actor, prior state, confirmation flag or the text shown as an execution outcome.
export function toolSession(ctx: ServiceContext, message: string) {
  // Only complete identifiers from this turn can ground a tool's target.
  const mentioned = new Set(message.toLowerCase().match(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/g))
  let settings: Awaited<ReturnType<typeof getSettings>> | undefined
  let order: Awaited<ReturnType<typeof getOrder>> | undefined
  let report: string | undefined
  return async ({ name, args }: ToolCall) => {
    switch (name) {
      case 'request_clarification':
        return clarify(args.missing)
      case 'diagnose_ordering': {
        if (args.items?.some(item => !mentioned.has(item.menuItemId))) return clarify('items')
        return diagnose(ctx, args.method, args.items)
      }
      case 'get_settings': {
        settings = await getSettings(ctx)
        const { restaurantId: _restaurant, updatedAt: _updated, ...result } = settings
        report = `Current settings (version ${settings.version}) are in the tool result.`
        return { outcome: 'read' as const, result }
      }
      case 'get_order': {
        const { orderId } = args
        if (!mentioned.has(orderId)) return clarify('order')
        order = await getOrder(ctx, orderId)
        const { id, status, version, method, totalCents, allowedActions } = order
        // Project only operational fields. No notes, names, descriptions or customer data.
        const result = { id, status, version, method, totalCents, allowedActions }
        report = `Order ${id} is ${status}. ` + (allowedActions.length
          ? `You can ${allowedActions.join(' or ')} this order.` : 'No actions are available.')
        return { outcome: 'read' as const, result }
      }
      case 'report':
        return report ? { outcome: 'inspected' as const, result: {}, message: report } : clarify('request')
      case 'propose_settings_change': {
        if (!settings) return clarify('setting')
        const proposal = await proposeSettings(ctx, settings, args.patch)
        return pending(proposal)
      }
      case 'propose_order_action': {
        const { orderId, action } = args
        if (!order || order.id !== orderId) return clarify('order')
        const proposal = await proposeOrderAction(ctx, order, action)
        return pending(proposal)
      }
    }
  }
}

function displaySetting(field: string, value: unknown) {
  if (field.endsWith('Cents') && typeof value === 'number') return '€' + (value / 100).toFixed(2)
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function pending(proposal: Awaited<ReturnType<typeof proposeSettings>>) {
  const op = proposal.operation
  const change = op.kind === 'settings'
    ? (Object.keys(op.patch) as (keyof typeof op.patch)[]).map(key => {
        const label = key.replace(/Cents$/, '').replace(/[A-Z]/g, letter => ' ' + letter.toLowerCase())
        return `change ${label} from ${displaySetting(key, op.before[key])} to ${displaySetting(key, op.patch[key])}`
      }).join(' and ')
    : `${op.action} order ${proposal.orderId} (${op.before} → ${op.after})`
  return {
    outcome: 'needs_confirmation' as const, proposal,
    result: { proposalId: proposal.id, status: proposal.status, targetVersion: proposal.targetVersion },
    message: `Please review the proposal to ${change}. Confirm separately to apply it.`,
  }
}
