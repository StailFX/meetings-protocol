import { ApiError, toApiError } from '@replica/ui/api'
import { api } from './httpClient'
import {
  activeRunKey,
  createRequestId,
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
} from './storage'
import { executeStreamCommand } from './streamCommand'
import type { PendingCommand, ProtocolCommandsOptions, Run, RunProgressEvent } from './types'

export function protocolCommands(
  onUnauthorized?: () => void,
  userId?: string,
  options?: ProtocolCommandsOptions,
) {
  const apiBaseUrl = options?.apiBaseUrl
  const runStorageKey = options?.activeRunStorageKey || activeRunKey
  const suffix = onUnauthorized ? '.' + encodeURIComponent(userId || 'authenticated') : ''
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
      const run = result as Run
      safeStorageSet('local', runStorageKey, run.runId)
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

  async function submitCommand<T>(command: PendingCommand, signal?: AbortSignal): Promise<T> {
    try {
      const result = await api<T>(
        command.path,
        { ...command.body, requestId: command.requestId },
        onUnauthorized,
        undefined,
        { apiBaseUrl, signal },
      )
      if (signal?.aborted) {
        clearCommand(command)
        throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
      }
      return completeCommand(command, result)
    } catch (error) {
      return failCommand(command, error)
    }
  }

  function replay(command: PendingCommand, signal?: AbortSignal): Promise<Run | { run: Run }> {
    return submitCommand(command, signal)
  }

  function mutate<T>(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    return submitCommand<T>(prepareCommand(path, body), signal)
  }

  function mutateStream<T>(
    path: string,
    body: Record<string, unknown>,
    onProgress?: (event: RunProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<T> {
    return executeStreamCommand<T>({
      command: prepareCommand(path, body),
      apiBaseUrl,
      onUnauthorized,
      onProgress,
      signal,
      completeCommand,
      clearCommand,
      failCommand,
      fallbackSubmit: submitCommand,
    })
  }

  return { pendingCommand, rejectedInput, replay, mutate, mutateStream }
}
