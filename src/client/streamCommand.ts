import { ApiError, errorFromResponse, toApiError } from '@replica/ui/api'
import { parseJsonResponseSafe } from './httpClient'
import {
  ensureSession,
  hasReadySession,
  isCrossOrigin,
  readSessionToken,
  resolveApiBaseUrl,
} from './session'
import { consumeRunSseStream } from './sseStream'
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

function buildStreamError(res: Response, parsedJson: unknown): ApiError {
  const payload =
    parsedJson && typeof parsedJson === 'object'
      ? (parsedJson as { detail?: unknown; code?: unknown })
      : null
  if (res.status === 402 && typeof payload?.detail === 'string' && payload.detail.trim()) {
    return new ApiError({
      kind: 'validation',
      status: 402,
      code: typeof payload.code === 'string' ? payload.code : 'plan_limit_exceeded',
      userMessage: payload.detail.trim(),
      debug: 'HTTP 402',
    })
  }
  return errorFromResponse(res.status, parsedJson, res.headers?.get?.('retry-after'))
}

export async function executeStreamCommand<T>(deps: StreamDeps<T>): Promise<T> {
  const { command, apiBaseUrl, onUnauthorized, onProgress, signal } = deps
  const baseUrl = resolveApiBaseUrl(apiBaseUrl)
  const streamUrl = `${baseUrl.replace(/\/+$/, '')}/${command.path.replace(/^\/+/, '')}/stream`
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const onExternalAbort = () => controller?.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) controller?.abort(signal.reason)
    else signal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const resetTimer = () => {
    if (timer !== undefined) clearTimeout(timer)
    if (!controller) return
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, 100000)
  }

  try {
    if (signal?.aborted) {
      throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
    }
    if (!onUnauthorized && !hasReadySession(baseUrl) && !readSessionToken()) {
      await ensureSession(false, baseUrl, signal)
    }
    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
    }
    const token = readSessionToken()
    if (token) headers['X-Replica-Session'] = token

    resetTimer()
    let res: Response
    try {
      res = await fetch(streamUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...command.body, requestId: command.requestId }),
        credentials: isCrossOrigin(baseUrl) ? 'include' : 'same-origin',
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      })
    } catch (err) {
      if (timedOut) throw new ApiError({ kind: 'timeout', cause: err, debug: 'SSE stream timeout' })
      throw toApiError(err)
    }

    if (signal?.aborted) {
      throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
    }
    if (res.status === 404 || res.status === 405) {
      if (timer !== undefined) clearTimeout(timer)
      return await deps.fallbackSubmit(command, signal)
    }
    if (!res.ok) {
      const parsed = await parseJsonResponseSafe(res, () => timedOut)
      const err = buildStreamError(res, parsed.json)
      if (err.kind === 'unauthorized') onUnauthorized?.()
      throw err
    }

    const contentType = (res.headers?.get?.('content-type') ?? '').toLowerCase()
    const hasReader = Boolean(res.body && typeof res.body.getReader === 'function')
    if (contentType.includes('text/event-stream') && hasReader) {
      let result: T
      try {
        result = await consumeRunSseStream<T>(res, onProgress, resetTimer, onUnauthorized, signal)
      } catch (err) {
        if (timedOut) throw new ApiError({ kind: 'timeout', cause: err, debug: 'SSE stream timeout' })
        throw toApiError(err)
      }
      if (signal?.aborted) {
        deps.clearCommand(command)
        throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
      }
      return deps.completeCommand(command, result)
    }

    if (!contentType.includes('text/event-stream')) {
      const parsed = await parseJsonResponseSafe(res, () => timedOut)
      if (signal?.aborted) {
        deps.clearCommand(command)
        throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
      }
      if (!parsed.empty && !parsed.invalid && parsed.json != null) {
        return deps.completeCommand(command, parsed.json as T)
      }
    }

    if (timer !== undefined) clearTimeout(timer)
    return await deps.fallbackSubmit(command, signal)
  } catch (error) {
    return deps.failCommand(command, error)
  } finally {
    signal?.removeEventListener('abort', onExternalAbort)
    if (timer !== undefined) clearTimeout(timer)
  }
}
