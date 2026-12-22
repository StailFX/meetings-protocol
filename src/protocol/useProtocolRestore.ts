import { useEffect, useLayoutEffect, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react'
import { api, ApiError, type PendingCommand, type Run } from '../protocolApi'
import { apiModeToProvider, setError, setProvider, setSelectedRunId, type AppDispatch } from '../store'
import { message, remember, routeRunId, startParams } from './formatters'
import type { DraftMap, ProtocolContext } from './types'
import { todayInZone } from './zoneOptions'

type RestoreParams = {
  context?: ProtocolContext
  authenticated: boolean
  role: string | undefined
  canEdit: boolean
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  runKey: string
  registryMode: boolean
  isAiParseEnabled: boolean
  run: Run | null
  restoring: boolean
  resumeId: string | null
  attempt: number
  sourceId: string | null
  zone: string
  areaRef: RefObject<HTMLDivElement | null>
  mountedRef: MutableRefObject<boolean>
  dispatch: AppDispatch
  refreshMeetings: (active?: () => boolean) => Promise<void>
  pendingCommand: () => PendingCommand | null
  rejectedInput: () => Record<string, unknown> | null
  replay: (command: PendingCommand, signal?: AbortSignal) => Promise<Run | { run: Run }>
  setRun: Dispatch<SetStateAction<Run | null>>
  setResumeId: Dispatch<SetStateAction<string | null>>
  setRestoring: Dispatch<SetStateAction<boolean>>
  setRestoreError: Dispatch<SetStateAction<boolean>>
  setFieldErrors: Dispatch<SetStateAction<Record<string, string>>>
  setDrafts: Dispatch<SetStateAction<DraftMap>>
  setChoices: Dispatch<SetStateAction<string[]>>
  setConflict: Dispatch<SetStateAction<boolean>>
  setSourceId: Dispatch<SetStateAction<string | null>>
  setText: Dispatch<SetStateAction<string>>
  setMeetingTitle: Dispatch<SetStateAction<string>>
  setParticipants: Dispatch<SetStateAction<string[]>>
  setZone: Dispatch<SetStateAction<string>>
  setMeetingDate: Dispatch<SetStateAction<string>>
  setDateTouched: Dispatch<SetStateAction<boolean>>
}

export function useProtocolRestore(p: RestoreParams) {
  const prevRunKeyRef = useRef(p.runKey)

  useLayoutEffect(() => {
    if (prevRunKeyRef.current !== p.runKey) {
      prevRunKeyRef.current = p.runKey
      const next = startParams(p.context?.route, p.registryMode, p.runKey)
      p.setRestoring(true); p.setResumeId(next.runId); p.setRun(null)
      p.setDrafts({}); p.setChoices([]); p.setConflict(false); p.setSourceId(next.segmentId)
      p.dispatch(setSelectedRunId(next.runId))
      return
    }
    const requested = routeRunId(p.context?.route)
    if (requested && requested !== p.resumeId && requested !== p.run?.runId) {
      p.setRestoring(true); p.setResumeId(requested); p.dispatch(setSelectedRunId(requested))
    } else if (
      p.registryMode &&
      !requested &&
      p.context?.route?.split(/[?#]/, 1)[0]?.replace(/\/$/, '') === '/protocols' &&
      (p.resumeId || p.run)
    ) {
      p.setResumeId(null); p.setRun(null); p.setDrafts({}); p.setChoices([]); p.dispatch(setSelectedRunId(null))
    }
  }, [p.context?.route, p.runKey, p.registryMode])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const parentSignal = p.context?.signal
    const onParentAbort = () => controller.abort(parentSignal?.reason)
    if (parentSignal) {
      if (parentSignal.aborted) controller.abort(parentSignal.reason)
      else parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
    const isActive = () => active && p.mountedRef.current && !controller.signal.aborted
    p.setRestoring(true); p.setRestoreError(false); p.setFieldErrors({}); p.dispatch(setError(''))
    ;(async () => {
      if (!p.authenticated) {
        await api('/session', undefined, undefined, undefined, { apiBaseUrl: p.safeApiBaseUrl, signal: controller.signal })
      }
      if (!isActive()) return
      const picker = p.refreshMeetings(isActive)
      const pending = p.canEdit ? p.pendingCommand() : null
      let target = p.resumeId
      const saved = pending?.path === '/runs' ? pending.body : p.canEdit && !target ? p.rejectedInput() : null
      if (saved) {
        const hasTranscript = typeof saved.transcript === 'string' && saved.transcript.trim().length > 0
        if (typeof saved.transcript === 'string') p.setText(saved.transcript)
        if (typeof saved.meetingTitle === 'string') p.setMeetingTitle(saved.meetingTitle)
        if (Array.isArray(saved.participants)) p.setParticipants(saved.participants)
        if (typeof saved.timeZone === 'string') p.setZone(saved.timeZone)
        if (hasTranscript && typeof saved.meetingDate === 'string') {
          p.setMeetingDate(saved.meetingDate); p.setDateTouched(true)
        } else {
          p.setMeetingDate(todayInZone(typeof saved.timeZone === 'string' ? saved.timeZone : p.zone)); p.setDateTouched(false)
        }
        if (saved.mode === 'manual' || saved.mode === 'live') {
          p.dispatch(setProvider(p.isAiParseEnabled ? apiModeToProvider(saved.mode) : 'deterministic'))
        }
      }
      if (pending) {
        const result = await p.replay(pending, controller.signal)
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
            apiBaseUrl: p.safeApiBaseUrl, signal: controller.signal,
          })
        : null
      if (!restored) await picker
      if (isActive()) { p.setRun(restored); p.dispatch(setSelectedRunId(restored?.runId ?? null)) }
    })()
      .catch((err) => {
        if (!isActive()) return
        if (err instanceof ApiError && err.status === 404 && p.resumeId) {
          remember(null, p.context?.embedded, p.runKey); p.setResumeId(null); p.setRun(null); p.dispatch(setSelectedRunId(null))
        } else {
          p.setRestoreError(!(err instanceof ApiError && (err.code?.startsWith('provider_') || err.status === 429) && !p.resumeId))
          p.dispatch(setError(message(err)))
        }
      })
      .finally(() => { if (isActive()) p.setRestoring(false) })
    return () => { active = false; parentSignal?.removeEventListener('abort', onParentAbort); controller.abort() }
  }, [p.resumeId, p.attempt, p.safeApiBaseUrl, p.authenticated, p.role, p.runKey, p.context?.auth?.user?.id, p.context?.auth?.team?.id, p.context?.signal])

  useEffect(() => {
    if (!p.sourceId || !p.run || p.restoring) return
    const node = Array.from(p.areaRef.current?.querySelectorAll<HTMLElement>('[data-segment]') || []).find(
      (el) => el.dataset.segment === p.sourceId,
    )
    node?.scrollIntoView?.({ block: 'center' })
  }, [p.sourceId, p.run?.runId, p.restoring])
}
