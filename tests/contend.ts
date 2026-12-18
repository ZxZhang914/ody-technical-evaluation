import { sql, type SQL } from 'drizzle-orm'
import { expect, vi } from 'vitest'
import { withTestDb } from './database'

// A third connection holds back the actual SQL writes. Observe distinct waiting
// backends before releasing the barrier, so this cannot pass with sequential requests.
export async function contend<T>(lock: SQL, operations: (() => Promise<T>)[]) {
  let requests: Promise<T[]> | undefined
  await withTestDb(db => db.transaction(async tx => {
    await tx.execute(lock)
    requests = Promise.all(operations.map(start => start()))
    await vi.waitFor(async () => {
      const { rows } = await tx.execute(sql`
        select count(distinct pid)::int as waiting
        from pg_locks
        where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
      `)
      expect(rows[0]?.waiting).toBe(operations.length)
    }, { timeout: 3000, interval: 15 })
  }))
  return requests!
}
