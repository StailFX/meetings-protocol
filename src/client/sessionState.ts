import { isBrojsHost } from '@replica/ui/runtime'
import { sessionTokenKey } from './storage'

const defaultCrossOriginApiBaseUrl = 'https://replica.readmepls.ru/api'

let configuredBaseUrl: string | undefined
let memorySessionToken: string | null = null
export const sessionReadyBases = new Set<string>()
export const sessionInFlightByBase = new Map<string, Promise<string | null>>()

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

export function writeSessionToken(token: string | null): void {
  memorySessionToken = token
  try {
    if (token) sessionStorage.setItem(sessionTokenKey, token)
    else sessionStorage.removeItem(sessionTokenKey)
  } catch {
    /* in-memory fallback remains populated */
  }
}
