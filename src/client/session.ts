import { ApiError, createApiClient } from '@replica/ui/api'
import {
  isCrossOrigin,
  readSessionToken,
  resolveApiBaseUrl,
  sessionInFlightByBase,
  sessionReadyBases,
  writeSessionToken,
} from './sessionState'

export function createHttpClient(
  baseUrl: string,
  onUnauthorized?: () => void,
  renew = false,
  force = false,
  signal?: AbortSignal,
) {
  return createApiClient({
    baseUrl,
    credentials: isCrossOrigin(baseUrl) ? 'include' : 'same-origin',
    getSessionToken: force ? undefined : readSessionToken,
    timeoutMs: { read: 15000, write: 100000 },
    fetch: (url, options) => fetch(url, { ...options, cache: 'no-store' }),
    onUnauthorized,
    legacyAnonymousSession: renew,
    renewAnonymousSession: () => ensureSession(true, baseUrl, signal),
  })
}

export async function fetchSession(baseUrl: string, force: boolean, signal?: AbortSignal) {
  const init = signal ? { signal } : undefined
  const value = await createHttpClient(baseUrl, undefined, false, force, signal).get<{
    ok: boolean
    sessionToken?: string
  }>('/session', init)
  if (!value?.ok) throw new ApiError({ kind: 'bad_response' })
  if (value.sessionToken) writeSessionToken(value.sessionToken)
  sessionReadyBases.add(baseUrl)
  return value
}

function waitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(new ApiError({ kind: 'aborted', cause: signal.reason }))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new ApiError({ kind: 'aborted', cause: signal.reason }))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

export async function ensureSession(
  force = false,
  explicitBaseUrl?: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const baseUrl = resolveApiBaseUrl(explicitBaseUrl)
  if (!force && sessionReadyBases.has(baseUrl) && readSessionToken()) {
    return readSessionToken()
  }
  if (signal?.aborted) {
    throw new ApiError({ kind: 'aborted', cause: signal.reason })
  }
  const existing = sessionInFlightByBase.get(baseUrl)
  if (!force && existing) return waitWithSignal(existing, signal)
  if (force) writeSessionToken(null)
  const task = fetchSession(baseUrl, force)
    .then(() => readSessionToken())
    .finally(() => {
      if (sessionInFlightByBase.get(baseUrl) === task) sessionInFlightByBase.delete(baseUrl)
    })
  sessionInFlightByBase.set(baseUrl, task)
  return waitWithSignal(task, signal)
}
