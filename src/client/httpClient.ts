import { ApiError, toApiError } from '@replica/ui/api'
import { createHttpClient, ensureSession, fetchSession } from './session'
import { hasReadySession, readSessionToken, resolveApiBaseUrl } from './sessionState'
import type { ApiRequestOptions } from './types'

export async function api<T>(
  path: string,
  body?: object,
  onUnauthorized?: () => void,
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  options?: ApiRequestOptions,
): Promise<T> {
  const baseUrl = resolveApiBaseUrl(options?.apiBaseUrl)
  const signal = options?.signal
  if (!onUnauthorized) {
    if (path === '/session') return (await fetchSession(baseUrl, false, signal)) as T
    if (!hasReadySession(baseUrl) && !readSessionToken()) {
      await ensureSession(false, baseUrl, signal)
    }
  }
  const effectiveMethod = method ?? (body ? 'POST' : 'GET')
  const http = createHttpClient(
    baseUrl,
    onUnauthorized,
    !onUnauthorized && effectiveMethod === 'GET',
    false,
    signal,
  )
  const init = signal ? { signal } : undefined
  const value =
    effectiveMethod === 'PATCH'
      ? await http.patch<T>(path, body, init)
      : effectiveMethod === 'DELETE'
        ? await http.delete<T>(path, init)
        : effectiveMethod === 'POST'
          ? await http.post<T>(path, body, init)
          : await http.get<T>(path, init)
  if (value == null) throw new ApiError({ kind: 'bad_response' })
  return value
}

export async function parseJsonResponseSafe(
  res: Response,
  isTimedOut?: () => boolean,
): Promise<{ empty: boolean; json?: unknown; invalid?: boolean }> {
  if (typeof res.text !== 'function') return { empty: true }
  let text: string
  try {
    text = await res.text()
  } catch (err) {
    if (isTimedOut?.()) throw new ApiError({ kind: 'timeout', cause: err, debug: 'response body timeout' })
    if (err instanceof ApiError) throw err
    const mapped = toApiError(err)
    if (mapped.kind === 'timeout' || mapped.kind === 'aborted' || mapped.kind === 'network') {
      throw mapped
    }
    throw new ApiError({
      kind: res.ok ? 'bad_response' : 'server',
      status: res.status,
      cause: err,
      debug: `response body read failed (HTTP ${res.status})`,
    })
  }
  if (!text) return { empty: true }
  try {
    return { empty: false, json: JSON.parse(text) }
  } catch {
    return { empty: false, invalid: true }
  }
}
