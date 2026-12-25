import { SESSION_TOKEN_KEY, createRequestId } from '@replica/ui/runtime'
import type { ActiveRunScope } from './types'

export { createRequestId }

export const activeRunKey = 'replica.protocol.active.v1'
export const sessionTokenKey = SESSION_TOKEN_KEY

export function resolveActiveRunKey(auth?: ActiveRunScope): string {
  if (!auth || auth.mode === 'legacy') return activeRunKey
  const teamId = auth.team?.id?.trim() || ''
  const userId = auth.user?.id?.trim() || ''
  if (!teamId && !userId) return activeRunKey
  return `${activeRunKey}:${teamId}:${userId}`
}

export function safeStorageGet(storage: 'local' | 'session', key: string): string | null {
  try {
    const target = storage === 'local' ? globalThis.localStorage : globalThis.sessionStorage
    return target.getItem(key)
  } catch {
    return null
  }
}

export function safeStorageSet(storage: 'local' | 'session', key: string, value: string): void {
  try {
    const target = storage === 'local' ? globalThis.localStorage : globalThis.sessionStorage
    target.setItem(key, value)
  } catch {
    /* restricted storage environment */
  }
}

export function safeStorageRemove(storage: 'local' | 'session', key: string): void {
  try {
    const target = storage === 'local' ? globalThis.localStorage : globalThis.sessionStorage
    target.removeItem(key)
  } catch {
    /* restricted storage environment */
  }
}
