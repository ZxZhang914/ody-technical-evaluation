import {
  weekdays, type WeeklyHours, type PricedItem, type restaurantSettings,
  type fulfillmentMethod, type menuItems,
} from '../db/schema'
import { pgMax } from '../db/validation'
import { DomainError, notFound } from './errors'

type Settings = typeof restaurantSettings.$inferSelect
type MenuItem = typeof menuItems.$inferSelect
export type Method = typeof fulfillmentMethod.enumValues[number]
export type CartItem = Pick<PricedItem, 'menuItemId' | 'quantity'>

export function isOpen(hours: WeeklyHours, timezone: string, at: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at)
  const part = (key: string) => parts.find(p => p.type === key)!.value
  const localDay = part('weekday').toLowerCase()
  const index = weekdays.findIndex(day => day === localDay)
  const today = hours[weekdays[index]!]
  const previous = hours[weekdays[(index + 6) % 7]!]
  // Zero-padded local times sort chronologically. A window belongs to its opening day.
  const time = part('hour') + ':' + part('minute')
  if (previous && previous.open > previous.close && time < previous.close) return true
  return !!today && time >= today.open && (today.open > today.close || time < today.close)
}

export function orderingBlockers(settings: Settings, method: Method, now: Date) {
  const fulfillmentAt = new Date(now.getTime() + settings.preparationMinutes * 60_000)
  const blockers: { code: string; message: string; menuItemId?: string }[] = []
  if (!settings.acceptingOrders) blockers.push({ code: 'ORDERS_DISABLED', message: 'Ordering is paused.' })
  if (method === 'pickup' && !settings.pickupEnabled) {
    blockers.push({ code: 'PICKUP_DISABLED', message: 'Pickup is disabled.' })
  }
  if (method === 'delivery' && !settings.deliveryEnabled) {
    blockers.push({ code: 'DELIVERY_DISABLED', message: 'Delivery is disabled.' })
  }
  if (!isOpen(settings.weeklyHours, settings.timezone, fulfillmentAt)) {
    blockers.push({ code: 'CLOSED', message: 'The restaurant is closed at the ASAP fulfillment time.' })
  }
  const minimumCents = method === 'pickup' ? settings.pickupMinimumCents : settings.deliveryMinimumCents
  return { blockers, fulfillmentAt, minimumCents }
}

export function assessCart(
  settings: Settings, method: Method, menu: MenuItem[], cart: CartItem[], now: Date,
) {
  if (!cart.length) throw new DomainError('EMPTY_CART', 'Select at least one item.')
  const { blockers, fulfillmentAt, minimumCents } = orderingBlockers(settings, method, now)
  const byId = new Map(menu.map(item => [item.id, item]))
  const seen = new Set<string>()
  let subtotalCents = 0
  const items = cart.map(({ menuItemId, quantity }): PricedItem => {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > pgMax) {
      throw new DomainError('INVALID_QUANTITY', 'Quantity must be a positive integer.')
    }
    if (seen.has(menuItemId)) throw new DomainError('DUPLICATE_ITEM', 'Combine duplicate menu items.')
    seen.add(menuItemId)
    const item = byId.get(menuItemId)
    if (!item) notFound('Menu item')
    if (!item.available) {
      blockers.push({ code: 'ITEM_UNAVAILABLE', message: 'A menu item is unavailable.', menuItemId })
    }
    const lineTotalCents = item.priceCents * quantity
    subtotalCents += lineTotalCents
    return { menuItemId, name: item.name, quantity, unitPriceCents: item.priceCents, lineTotalCents }
  })
  const feeCents = method === 'delivery' ? settings.deliveryFeeCents : 0
  const totalCents = subtotalCents + feeCents
  if (!Number.isSafeInteger(totalCents) || totalCents > pgMax) {
    throw new DomainError('AMOUNT_OVERFLOW', 'The order amount is too large.')
  }
  if (subtotalCents < minimumCents) {
    blockers.push({ code: 'MINIMUM_NOT_MET', message: 'Item subtotal is below the minimum.' })
  }
  return { blockers, minimumCents, method, items, subtotalCents, feeCents, totalCents, fulfillmentAt }
}

export function priceOrder(
  settings: Settings, method: Method, menu: MenuItem[], cart: CartItem[], now: Date,
) {
  const { blockers, minimumCents, ...priced } = assessCart(settings, method, menu, cart, now)
  if (blockers[0]) {
    throw new DomainError(blockers[0].code, blockers[0].message, {
      blockers, minimumCents, subtotalCents: priced.subtotalCents,
      fulfillmentAt: priced.fulfillmentAt, timezone: settings.timezone,
    })
  }
  return priced
}
