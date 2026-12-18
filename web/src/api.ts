import { createContext, useContext, useEffect, useState } from 'react'
import type { ApiError } from './generated/ordering'

export const Session = createContext<RequestInit>({})

export class RequestError extends Error {
  constructor(readonly status: number, error: ApiError) {
    const issues = error.details?.issues
    const detail = Array.isArray(issues)
      ? issues.map(i => i.path.join('.') + ' — ' + i.message).join(' ') : ''
    const version = error.details?.currentVersion
    super([error.message, detail, version ? 'Current version ' + version + '.' : ''].filter(Boolean).join(' '))
  }
}

export async function read<T>(call: Promise<{status: 200; data: T} | {status: number; data: ApiError}>) {
  const result = await call
  if (result.status !== 200) {
    const body = result.data
    if (body && typeof body === 'object' && 'message' in body && typeof body.message === 'string') {
      throw new RequestError(result.status, body as ApiError)
    }
    throw new Error('Invalid API response')
  }
  return result.data as T
}

export function explain(error: unknown) {
  return error instanceof RequestError ? error.message : 'Could not verify the response. Refresh and check the current state.'
}

// Ignore late reads after switching restaurants, selecting another order or refreshing.
export function useResource<T>(fetchData: (options: RequestInit) => Promise<T>) {
  const options = useContext(Session)
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setError('')
    setData(undefined)
    fetchData({ ...options, signal }).then(value => {
      if (!signal.aborted) setData(value)
    }).catch(e => {
      if (!signal.aborted) setError(explain(e))
    })
    return () => controller.abort()
  }, [options, fetchData, revision])
  return { data, error, refresh: () => setRevision(n => n + 1) }
}

export const money = (cents: number) => '€' + (cents / 100).toFixed(2)
export const dateTime = (time: string) => new Date(time).toLocaleString('en-GB', {
  dateStyle: 'medium', timeStyle: 'short',
})
