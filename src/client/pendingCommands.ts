import { toApiError } from '@replica/ui/api'
import { api } from './httpClient'
import { createPendingStore } from './pendingStore'
import { activeRunKey } from './storage'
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
  const store = createPendingStore(runStorageKey, suffix)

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
        store.clearCommand(command)
        throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
      }
      return store.completeCommand(command, result)
    } catch (error) {
      return store.failCommand(command, error)
    }
  }

  function replay(command: PendingCommand, signal?: AbortSignal): Promise<Run | { run: Run }> {
    return submitCommand(command, signal)
  }

  function mutate<T>(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    return submitCommand<T>(store.prepareCommand(path, body), signal)
  }

  function mutateStream<T>(
    path: string,
    body: Record<string, unknown>,
    onProgress?: (event: RunProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<T> {
    return executeStreamCommand<T>({
      command: store.prepareCommand(path, body),
      apiBaseUrl,
      onUnauthorized,
      onProgress,
      signal,
      completeCommand: store.completeCommand,
      clearCommand: store.clearCommand,
      failCommand: store.failCommand,
      fallbackSubmit: submitCommand,
    })
  }

  return {
    pendingCommand: store.pendingCommand,
    rejectedInput: store.rejectedInput,
    replay,
    mutate,
    mutateStream,
  }
}
