import { ApiError, errorFromResponse, toApiError } from '@replica/ui/api'
import { ensureSession } from './session'
import { hasReadySession, isCrossOrigin, readSessionToken } from './sessionState'
import type { PendingCommand } from './types'

export function buildStreamError(res: Response, parsedJson: unknown): ApiError {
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

export function createStreamTimeout(signal?: AbortSignal) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const onExternalAbort = () => controller?.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) controller?.abort(signal.reason)
    else signal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
  const resetTimer = () => {
    clearTimer()
    if (!controller) return
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, 100000)
  }
  const cleanup = () => {
    signal?.removeEventListener('abort', onExternalAbort)
    clearTimer()
  }
  return { controller, isTimedOut: () => timedOut, resetTimer, clearTimer, cleanup }
}

export async function openStreamResponse(params: {
  baseUrl: string
  command: PendingCommand
  onUnauthorized?: () => void
  signal?: AbortSignal
  controller?: AbortController
  resetTimer: () => void
  isTimedOut: () => boolean
}): Promise<Response> {
  const { baseUrl, command, onUnauthorized, signal, controller, resetTimer, isTimedOut } = params
  if (!onUnauthorized && !hasReadySession(baseUrl) && !readSessionToken()) {
    await ensureSession(false, baseUrl, signal)
  }
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
  }
  const token = readSessionToken()
  if (token) headers['X-Replica-Session'] = token
  const streamUrl = `${baseUrl.replace(/\/+$/, '')}/${command.path.replace(/^\/+/, '')}/stream`
  resetTimer()
  try {
    return await fetch(streamUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...command.body, requestId: command.requestId }),
      credentials: isCrossOrigin(baseUrl) ? 'include' : 'same-origin',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    })
  } catch (err) {
    if (isTimedOut()) throw new ApiError({ kind: 'timeout', cause: err, debug: 'SSE stream timeout' })
    throw toApiError(err)
  }
}
