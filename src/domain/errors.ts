export class DomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

export function notFound(resource: string): never {
  throw new DomainError('NOT_FOUND', `${resource} not found.`)
}

export function versionConflict(currentVersion: number): never {
  throw new DomainError('VERSION_CONFLICT', 'This record changed. Refresh and review before retrying.', {
    currentVersion,
  })
}
