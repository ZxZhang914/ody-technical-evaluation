// Public demo identifiers for local use only. Never accept a restaurant ID as authority.
export const olive = {
  restaurantId: '10000000-0000-4000-8000-000000000001',
  operatorId: 'olive-operator',
}
export const luna = {
  restaurantId: '20000000-0000-4000-8000-000000000001',
  operatorId: 'luna-operator',
}

const operators = new Map([
  ['demo-olive', olive],
  ['demo-luna', luna],
])

export function demoOperator(token: string) {
  return operators.get(token)
}
