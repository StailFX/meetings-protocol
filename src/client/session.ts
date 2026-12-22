import { ApiError, createApiClient } from '@replica/ui/api'
import { isBrojsHost } from '@replica/ui/runtime'
import { sessionTokenKey } from './storage'

const defaultCrossOriginApiBaseUrl = 'https://replica.readmepls.ru/api'

let configuredBaseUrl: string | undefined
let memorySessionToken: string | null = null
const sessionReadyBases = new Set<string>()
const sessionInFlightByBase = new Map<string, Promise<string | null>>()

export function setApiBaseUrl(url?: string): void {
  const normalized = url?.trim().replace(/\/+$/, '') || undefined
  if (url === undefined || normalized !== configuredBaseUrl) {
    configuredBaseUrl = normalized
    sessionReadyBases.clear()
    sessionInFlightByBase.clear()
  }
}

export function resolveApiBaseUrl(explicit?: string): string {
  const candidate = (explicit ?? configuredBaseUrl)?.trim()
  if (candidate) return candidate.replace(/\/+$/, '')
  if (typeof window !== 'undefined' && isBrojsHost(window.location.hostname)) {
    return defaultCrossOriginApiBaseUrl
  }
  return '/api'
}

export function isCrossOrigin(baseUrl: string): boolean {
  if (typeof window === 'undefined') return false
  try {
    return new URL(baseUrl, window.location.href).origin !== window.location.origin
  } catch {
    return false
  }
}

export function hasReadySession(baseUrl: string): boolean {
  return sessionReadyBases.has(baseUrl)
}

export function readSessionToken(): string | null {
  try {
    const stored = sessionStorage.getItem(sessionTokenKey)
    if (stored) {
      memorySessionToken = stored
      return stored
    }
    memorySessionToken = null
    return null
  } catch {
    return memorySessionToken
  }
}

function writeSessionToken(token: string | null): void {
  memorySessionToken = token
  try {
    if (token) sessionStorage.setItem(sessionTokenKey, token)
    else sessionStorage.removeItem(sessionTokenKey)
  } catch {
    /* in-memory fallback remains populated */
  }
}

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
