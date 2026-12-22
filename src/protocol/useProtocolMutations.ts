import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { Action, Fields, Run, RunProgressEvent } from '../protocolApi'
import { setNotice, setSelectedRunId, type AppDispatch } from '../store'
import { remember } from './formatters'
import type { DraftMap, LiveProgressState, PerformTask, ProtocolContext, StartFormDraft } from './types'
import { useActionOperations } from './useActionOperations'
import { usePerformMutation } from './usePerformMutation'

type MutationParams = {
  context?: ProtocolContext
  canEdit: boolean
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  runKey: string
  run: Run | null
  drafts: DraftMap
  selected: string[]
  startForm: StartFormDraft
  missing: string
  mountedRef: MutableRefObject<boolean>
  abortRef: MutableRefObject<AbortController | null>
  lockedRef: MutableRefObject<boolean>
  getSignal: () => AbortSignal
  dispatch: AppDispatch
  refreshMeetings: (active?: () => boolean) => Promise<void>
  mutate: <T>(path: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<T>
  mutateStream: <T>(
    path: string,
    body: Record<string, unknown>,
    onProgress?: (event: RunProgressEvent) => void,
    signal?: AbortSignal,
  ) => Promise<T>
  setRun: Dispatch<SetStateAction<Run | null>>
  setDrafts: Dispatch<SetStateAction<DraftMap>>
  setChoices: Dispatch<SetStateAction<string[]>>
  setConflict: Dispatch<SetStateAction<boolean>>
  setFieldErrors: Dispatch<SetStateAction<Record<string, string>>>
  setPlanLimitError: Dispatch<SetStateAction<boolean>>
  setLiveProgress: Dispatch<SetStateAction<LiveProgressState>>
  setText: Dispatch<SetStateAction<string>>
  setMeetingTitle: Dispatch<SetStateAction<string>>
}

function buildAnswerPayload(expectedRevision: number, action: Action, draft?: Partial<Fields>) {
  const { title, assignee, assigneeUserId, dueDate } = { ...action, ...draft }
  return { expectedRevision, actionId: action.id, title, assignee, ...(assigneeUserId ? { assigneeUserId } : {}), dueDate }
}

export function useProtocolMutations(p: MutationParams) {
  const runPath = '/runs/' + encodeURIComponent(p.run?.runId || '')
  const perform: PerformTask = usePerformMutation({ ...p, runPath })
  const ops = useActionOperations({ ...p, runPath, perform })
  const isActive = (signal: AbortSignal) =>
    p.mountedRef.current && !signal.aborted && !p.context?.signal?.aborted

  function start() {
    if (p.missing) return
    void perform(async (signal) => {
      const { effectiveMode, text, participants, meetingDate, zone, meetingTitle } = p.startForm
      if (!participants.length) throw new Error('Укажите хотя бы одного участника.')
      const payload: Record<string, unknown> = {
        mode: effectiveMode,
        transcript: text,
        participants,
        meetingDate,
        timeZone: zone,
        ...(meetingTitle.trim() ? { meetingTitle: meetingTitle.trim() } : {}),
      }
      p.setLiveProgress(null)
      const onProgress = (event: RunProgressEvent) => {
        if (!isActive(signal)) return
        p.setLiveProgress((prev) => ({ event, completed: event.stage === 'chunk_done' ? event.completed : (prev?.completed ?? 0) }))
      }
      const value =
        effectiveMode === 'live'
          ? await p.mutateStream<Run>('/runs', payload, onProgress, signal)
          : await p.mutate<Run>('/runs', payload, signal)
      if (!isActive(signal)) return
      remember(value.runId, p.context?.embedded, p.runKey)
      p.setRun(value); p.dispatch(setSelectedRunId(value.runId))
      p.setText(''); p.setMeetingTitle(''); p.setConflict(false)
      void p.refreshMeetings(() => isActive(signal))
      p.context?.onChanged?.('run')
      if (p.context?.embedded && p.context.navigate) p.context.navigate('/protocols/' + encodeURIComponent(value.runId))
    })
  }

  function save(action: Action) {
    if (!p.run) return
    void perform(async (signal) => {
      const saved = await p.mutate<Run>(
        runPath + '/answer',
        buildAnswerPayload(p.run!.revision, action, p.drafts[action.id]),
        signal,
      )
      if (!isActive(signal)) return
      p.setRun(saved)
      p.setDrafts((cur) => { const next = { ...cur }; delete next[action.id]; return next })
      p.dispatch(setNotice('Правки сохранены.'))
    })
  }

  function publish() {
    if (!p.run || !p.selected.length) return
    void perform(async (signal) => {
      let currentRun = p.run!
      for (const id of p.selected) {
        const dirtyDraft = p.drafts[id]
        if (!dirtyDraft || !Object.keys(dirtyDraft).length) continue
        const action = currentRun.actions.find((a) => a.id === id)
        if (!action || action.taskId || action.dismissed) continue
        currentRun = await p.mutate<Run>(
          runPath + '/answer',
          buildAnswerPayload(currentRun.revision, action, dirtyDraft),
          signal,
        )
        if (!isActive(signal)) return
        p.setRun(currentRun)
        p.setDrafts((cur) => { const next = { ...cur }; delete next[id]; return next })
      }
      const result = await p.mutate<{ run: Run; taskIds: string[] }>(
        runPath + '/publish',
        { expectedRevision: currentRun.revision, proposalIds: p.selected },
        signal,
      )
      if (!isActive(signal)) return
      p.setRun(result.run)
      p.setChoices([])
      p.dispatch(setNotice('Выбранные поручения опубликованы.'))
      void p.refreshMeetings(() => isActive(signal))
      p.context?.onChanged?.('task')
    })
  }

  return { perform, start, save, publish, ...ops }
}
