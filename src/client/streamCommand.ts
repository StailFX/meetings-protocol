import { ApiError, toApiError } from '@replica/ui/api'
import { parseJsonResponseSafe } from './httpClient'
import { resolveApiBaseUrl } from './sessionState'
import { consumeRunSseStream } from './sseStream'
import { buildStreamError, createStreamTimeout, openStreamResponse } from './streamTransport'
import type { PendingCommand, RunProgressEvent } from './types'

type StreamDeps<T> = {
  command: PendingCommand
  apiBaseUrl?: string
  onUnauthorized?: () => void
  onProgress?: (event: RunProgressEvent) => void
  signal?: AbortSignal
  completeCommand: (command: PendingCommand, result: T) => T
  clearCommand: (command: PendingCommand) => void
  failCommand: (command: PendingCommand, error: unknown) => never
  fallbackSubmit: (command: PendingCommand, signal?: AbortSignal) => Promise<T>
}

export async function executeStreamCommand<T>(deps: StreamDeps<T>): Promise<T> {
  const { command, apiBaseUrl, onUnauthorized, onProgress, signal } = deps
  const baseUrl = resolveApiBaseUrl(apiBaseUrl)
  const timeout = createStreamTimeout(signal)

  try {
    if (signal?.aborted) {
      throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
    }
    const res = await openStreamResponse({
      baseUrl,
      command,
      onUnauthorized,
      signal,
      controller: timeout.controller,
      resetTimer: timeout.resetTimer,
      isTimedOut: timeout.isTimedOut,
    })

    if (signal?.aborted) {
      throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
    }
    if (res.status === 404 || res.status === 405) {
      timeout.clearTimer()
      return await deps.fallbackSubmit(command, signal)
    }
    if (!res.ok) {
      const parsed = await parseJsonResponseSafe(res, timeout.isTimedOut)
      const err = buildStreamError(res, parsed.json)
      if (err.kind === 'unauthorized') onUnauthorized?.()
      throw err
    }

    const contentType = (res.headers?.get?.('content-type') ?? '').toLowerCase()
    const hasReader = Boolean(res.body && typeof res.body.getReader === 'function')
    if (contentType.includes('text/event-stream') && hasReader) {
      let result: T
      try {
        result = await consumeRunSseStream<T>(res, onProgress, timeout.resetTimer, onUnauthorized, signal)
      } catch (err) {
        if (timeout.isTimedOut()) throw new ApiError({ kind: 'timeout', cause: err, debug: 'SSE stream timeout' })
        throw toApiError(err)
      }
      if (signal?.aborted) {
        deps.clearCommand(command)
        throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
      }
      return deps.completeCommand(command, result)
    }

    if (!contentType.includes('text/event-stream')) {
      const parsed = await parseJsonResponseSafe(res, timeout.isTimedOut)
      if (signal?.aborted) {
        deps.clearCommand(command)
        throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
      }
      if (!parsed.empty && !parsed.invalid && parsed.json != null) {
        return deps.completeCommand(command, parsed.json as T)
      }
    }

    timeout.clearTimer()
    return await deps.fallbackSubmit(command, signal)
  } catch (error) {
    return deps.failCommand(command, error)
  } finally {
    timeout.cleanup()
  }
}
