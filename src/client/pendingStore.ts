import { ApiError } from '@replica/ui/api'
import { createRequestId, safeStorageGet, safeStorageRemove, safeStorageSet } from './storage'
import type { PendingCommand } from './types'

export function createPendingStore(runStorageKey: string, suffix: string) {
  // A tab holds only its unacknowledged command so a reload can replay it verbatim.
  const pendingKey = 'replica.protocol.pending.v2' + suffix
  const rejectedKey = 'replica.protocol.rejected-input.v1' + suffix

  function rejectedInput(): Record<string, unknown> | null {
    const raw = safeStorageGet('session', rejectedKey)
    if (!raw) return null
    try {
      return JSON.parse(raw)
    } catch {
      safeStorageRemove('session', rejectedKey)
      return null
    }
  }

  function pendingCommand(): PendingCommand | null {
    const serialized = safeStorageGet('session', pendingKey)
    if (!serialized) return null
    try {
      const command = JSON.parse(serialized)
      if (
        typeof command?.requestId === 'string' &&
        typeof command.path === 'string' &&
        /^\/runs(?:\/[A-Za-z0-9_-]+\/(?:answer|publish))?$/.test(command.path) &&
        command.body &&
        typeof command.body === 'object' &&
        !Array.isArray(command.body)
      ) {
        return command
      }
    } catch {
      /* an interrupted or old tab may contain invalid session data */
    }
    safeStorageRemove('session', pendingKey)
    return null
  }

  function clearCommand(command: PendingCommand) {
    if (pendingCommand()?.requestId === command.requestId) safeStorageRemove('session', pendingKey)
  }

  function completeCommand<T>(command: PendingCommand, result: T): T {
    if (command.path === '/runs') {
      const runId =
        result && typeof result === 'object' && 'runId' in result && typeof (result as { runId?: unknown }).runId === 'string'
          ? (result as { runId: string }).runId
          : ''
      if (runId) safeStorageSet('local', runStorageKey, runId)
      safeStorageRemove('session', rejectedKey)
    }
    clearCommand(command)
    return result
  }

  function failCommand(command: PendingCommand, error: unknown): never {
    if (error instanceof ApiError) {
      const finalClientError = error.status >= 400 && error.status < 500 && error.status !== 425
      // The service releases its creation receipt on a provider failure, so manual start stays available.
      const providerRejected =
        command.path === '/runs' && (error.status === 429 || Boolean(error.code?.startsWith('provider_')))
      if (providerRejected) safeStorageSet('session', rejectedKey, JSON.stringify(command.body))
      if (finalClientError || providerRejected) clearCommand(command)
    }
    throw error
  }

  function prepareCommand(path: string, body: Record<string, unknown>): PendingCommand {
    const previous = pendingCommand()
    if (previous && (previous.path !== path || JSON.stringify(previous.body) !== JSON.stringify(body))) {
      throw new Error(
        'В этой вкладке остался запрос без подтверждения. Обновите страницу для восстановления результата.',
      )
    }
    const command = previous ?? { path, body, requestId: createRequestId() }
    safeStorageSet('session', pendingKey, JSON.stringify(command))
    return command
  }

  return { pendingCommand, rejectedInput, clearCommand, completeCommand, failCommand, prepareCommand }
}
