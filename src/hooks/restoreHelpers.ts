import type { MutableRefObject } from 'react'
import { api, type PendingCommand, type Run } from '../protocolApi'
import { todayInZone } from '../model/dateFormatters'
import { remember, routeRunId } from '../model/navigation'
import type { ProtocolContext } from '../model/types'
import { apiModeToProvider, setProvider, setSelectedRunId, type AppDispatch } from '../store'
import type { ProtocolSessionState } from './useProtocolSessionState'

export type RestoreParams = {
  context?: ProtocolContext
  authenticated: boolean
  role: string | undefined
  canEdit: boolean
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  runKey: string
  registryMode: boolean
  isAiParseEnabled: boolean
  mountedRef: MutableRefObject<boolean>
  dispatch: AppDispatch
  refreshMeetings: (active?: () => boolean) => Promise<void>
  pendingCommand: () => PendingCommand | null
  rejectedInput: () => Record<string, unknown> | null
  replay: (command: PendingCommand, signal?: AbortSignal) => Promise<Run | { run: Run }>
  session: ProtocolSessionState
}

function applySavedRunInput(saved: Record<string, unknown>, p: RestoreParams) {
  const { session } = p
  const hasTranscript = typeof saved.transcript === 'string' && saved.transcript.trim().length > 0
  if (typeof saved.transcript === 'string') session.setText(saved.transcript)
  if (typeof saved.meetingTitle === 'string') session.setMeetingTitle(saved.meetingTitle)
  if (Array.isArray(saved.participants)) session.setParticipants(saved.participants)
  if (typeof saved.timeZone === 'string') session.zonesState.setZone(saved.timeZone)
  if (hasTranscript && typeof saved.meetingDate === 'string') {
    session.zonesState.setMeetingDate(saved.meetingDate)
    session.zonesState.setDateTouched(true)
  } else {
    const tz = typeof saved.timeZone === 'string' ? saved.timeZone : session.zonesState.zone
    session.zonesState.setMeetingDate(todayInZone(tz))
    session.zonesState.setDateTouched(false)
  }
  if (saved.mode === 'manual' || saved.mode === 'live') {
    p.dispatch(setProvider(p.isAiParseEnabled ? apiModeToProvider(saved.mode) : 'deterministic'))
  }
}

export async function executeProtocolRestore(
  p: RestoreParams,
  signal: AbortSignal,
  isActive: () => boolean,
) {
  const { session } = p
  if (!p.authenticated) {
    await api('/session', undefined, undefined, undefined, { apiBaseUrl: p.safeApiBaseUrl, signal })
  }
  if (!isActive()) return
  const picker = p.refreshMeetings(isActive)
  const pending = p.canEdit ? p.pendingCommand() : null
  let target = session.resumeId
  const saved = pending?.path === '/runs' ? pending.body : p.canEdit && !target ? p.rejectedInput() : null
  if (saved) applySavedRunInput(saved, p)

  if (pending) {
    const result = await p.replay(pending, signal)
    if (!isActive()) return
    const resumed = 'run' in result ? result.run : result
    target = routeRunId(p.context?.route) || new URLSearchParams(location.search).get('runId') || resumed.runId
    remember(target, p.context?.embedded, p.runKey)
    if (p.context?.embedded && p.context.navigate && target && routeRunId(p.context.route) !== target) {
      p.context.navigate('/protocols/' + encodeURIComponent(target))
    }
  }
  const restored = target
    ? await api<Run>('/runs/' + encodeURIComponent(target), undefined, p.onUnauthorized, undefined, {
        apiBaseUrl: p.safeApiBaseUrl,
        signal,
      })
    : null
  if (!restored) await picker
  if (isActive()) {
    session.setRun(restored)
    p.dispatch(setSelectedRunId(restored?.runId ?? null))
  }
}
