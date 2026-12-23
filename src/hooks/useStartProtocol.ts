import type { MutableRefObject } from 'react'
import type { Run, RunProgressEvent } from '../client/types'
import { remember } from '../model/navigation'
import type { PerformTask, ProtocolContext } from '../model/types'
import { setSelectedRunId, type AppDispatch } from '../store'
import type { ProtocolSessionState } from './useProtocolSessionState'

type StartProtocolParams = {
  context?: ProtocolContext
  runKey: string
  effectiveMode: 'live' | 'manual'
  mountedRef: MutableRefObject<boolean>
  dispatch: AppDispatch
  refreshMeetings: (active?: () => boolean) => Promise<void>
  perform: PerformTask
  mutate: <T>(path: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<T>
  mutateStream: <T>(
    path: string,
    body: Record<string, unknown>,
    onProgress?: (event: RunProgressEvent) => void,
    signal?: AbortSignal,
  ) => Promise<T>
  session: ProtocolSessionState
}

export function useStartProtocol(p: StartProtocolParams) {
  const { session } = p
  const isActive = (signal: AbortSignal) =>
    p.mountedRef.current && !signal.aborted && !p.context?.signal?.aborted

  return function start() {
    if (session.missing) return
    void p.perform(async (signal) => {
      const { text, participants, meetingTitle, zonesState } = session
      if (!participants.length) throw new Error('Укажите хотя бы одного участника.')
      const payload: Record<string, unknown> = {
        mode: p.effectiveMode,
        transcript: text,
        participants,
        meetingDate: zonesState.meetingDate,
        timeZone: zonesState.zone,
        ...(meetingTitle.trim() ? { meetingTitle: meetingTitle.trim() } : {}),
      }
      session.setLiveProgress(null)
      const onProgress = (event: RunProgressEvent) => {
        if (!isActive(signal)) return
        session.setLiveProgress((prev) => ({
          event,
          completed: event.stage === 'chunk_done' ? event.completed : (prev?.completed ?? 0),
        }))
      }
      const value =
        p.effectiveMode === 'live'
          ? await p.mutateStream<Run>('/runs', payload, onProgress, signal)
          : await p.mutate<Run>('/runs', payload, signal)
      if (!isActive(signal)) return
      remember(value.runId, p.context?.embedded, p.runKey)
      session.setRun(value)
      p.dispatch(setSelectedRunId(value.runId))
      session.setText('')
      session.setMeetingTitle('')
      session.setConflict(false)
      void p.refreshMeetings(() => isActive(signal))
      p.context?.onChanged?.('run')
      if (p.context?.embedded && p.context.navigate) {
        p.context.navigate('/protocols/' + encodeURIComponent(value.runId))
      }
    })
  }
}
