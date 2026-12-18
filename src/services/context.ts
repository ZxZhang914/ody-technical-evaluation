import type { Database } from '../db/client'

export type ServiceContext = {
  db: Database
  actor: { restaurantId: string; operatorId: string }
  now: () => Date
}
