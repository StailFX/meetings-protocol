import { isBrojsHost } from '@replica/ui/runtime'
import { activeRunKey, safeStorageGet, safeStorageRemove, safeStorageSet } from '../protocolApi'
import type { ProtocolContext } from './types'

export function routeRunId(route?: string): string | null {
  const match = route?.split(/[?#]/, 1)[0]?.match(/^\/protocols\/([^/?#]+)\/?$/)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export function sourceHref(meetingId: string, segmentId: string): string {
  return `/sources/${encodeURIComponent(meetingId)}/segments/${encodeURIComponent(segmentId)}`
}

export function boardHref(context?: ProtocolContext, boardUrl?: string): string {
  if (context?.embedded) {
    return `${(context.basePath ?? '/').replace(/\/$/, '')}/board`
  }
  return (
    boardUrl ||
    (isBrojsHost(window.location)
      ? '/meetings-board'
      : new URL(window.location.protocol + '//' + window.location.hostname + ':5175/').href)
  )
}

export function startParams(route?: string, registryMode = false, runKey = activeRunKey) {
  const url = new URL(window.location.href)
  const explicit = routeRunId(route) || url.searchParams.get('runId')
  return {
    runId: explicit || (registryMode ? null : safeStorageGet('local', runKey)),
    segmentId: url.searchParams.get('segmentId'),
  }
}

export function remember(runId: string | null, embedded?: boolean, runKey = activeRunKey) {
  if (runId) safeStorageSet('local', runKey, runId)
  else safeStorageRemove('local', runKey)
  if (embedded) return
  const url = new URL(window.location.href)
  if (runId) {
    url.searchParams.set('runId', runId)
  } else {
    url.searchParams.delete('runId')
    url.searchParams.delete('segmentId')
  }
  window.history.replaceState(window.history.state, '', url)
}

export function defaultOnUnauthorized(): void {
  window.dispatchEvent(new CustomEvent('replica:unauthorized'))
}
