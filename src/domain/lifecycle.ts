import type { eventAction, orderStatus } from '../db/schema'
import { DomainError } from './errors'

export type Status = typeof orderStatus.enumValues[number]
export type Action = Exclude<typeof eventAction.enumValues[number], 'create'>

const transitions: Record<Status, Partial<Record<Action, Status>>> = {
  pending: { accept: 'accepted', reject: 'rejected', cancel: 'cancelled' },
  accepted: { complete: 'completed', cancel: 'cancelled' },
  completed: {},
  cancelled: {},
  rejected: {},
}

export function allowedActions(status: Status) {
  return Object.keys(transitions[status]) as Action[]
}

export function transition(status: Status, action: Action): Status {
  const next = transitions[status][action]
  if (!next || !Object.hasOwn(transitions[status], action)) {
    throw new DomainError('INVALID_ACTION', 'This action is unavailable for the current order status.', {
      status, allowedActions: allowedActions(status),
    })
  }
  return next
}
