import type { MutableRefObject } from 'react'
import type { Action, Fields, Run, RunProgressEvent } from '../client/types'
import type { PerformTask, ProtocolContext } from '../model/types'
import { setNotice, type AppDispatch } from '../store'
import { useActionOperations } from './useActionOperations'
import { usePerformMutation } from './usePerformMutation'
import type { ProtocolSessionState } from './useProtocolSessionState'
import { useStartProtocol } from './useStartProtocol'

type MutationParams = {
  context?: ProtocolContext
  canEdit: boolean
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  runKey: string
  effectiveMode: 'live' | 'manual'
  mountedRef: MutableRefObject<boolean>
  abortRef: MutableRefObject<AbortController | null>
  getSignal: () => AbortSignal
  dispatch: AppDispatch
  refreshMeetings: (active?: () => boolean) => Promise<void>
  mutate: <T>(path: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<T>
  mutateStream: <T>(path: string, body: Record<string, unknown>, onProgress?: (event: RunProgressEvent) => void, signal?: AbortSignal) => Promise<T>
  session: ProtocolSessionState
}

function buildAnswerPayload(expectedRevision: number, action: Action, draft?: Partial<Fields>) {
  const { title, assignee, assigneeUserId, dueDate } = { ...action, ...draft }
  return { expectedRevision, actionId: action.id, title, assignee, ...(assigneeUserId ? { assigneeUserId } : {}), dueDate }
}

export function useProtocolMutations(p: MutationParams) {
  const { session } = p
  const runPath = '/runs/' + encodeURIComponent(session.run?.runId || '')
  const perform: PerformTask = usePerformMutation({ ...p, runPath })
  const ops = useActionOperations({ ...p, runPath, perform })
  const start = useStartProtocol({ ...p, perform })
  const isActive = (signal: AbortSignal) =>
    p.mountedRef.current && !signal.aborted && !p.context?.signal?.aborted

  async function saveDraft(expectedRevision: number, action: Action, draft: Partial<Fields> | undefined, signal: AbortSignal) {
    const saved = await p.mutate<Run>(runPath + '/answer', buildAnswerPayload(expectedRevision, action, draft), signal)
    if (!isActive(signal)) return null
    session.setRun(saved)
    session.setDrafts((cur) => {
      const next = { ...cur }
      delete next[action.id]
      return next
    })
    return saved
  }

  function save(action: Action) {
    const run = session.run
    if (!run) return
    void perform(async (signal) => {
      const saved = await saveDraft(run.revision, action, session.drafts[action.id], signal)
      if (saved) p.dispatch(setNotice('Правки сохранены.'))
    })
  }

  function publish() {
    const initialRun = session.run
    if (!initialRun || !session.selected.length) return
    void perform(async (signal) => {
      let currentRun = initialRun
      for (const id of session.selected) {
        const dirtyDraft = session.drafts[id]
        if (!dirtyDraft || !Object.keys(dirtyDraft).length) continue
        const action = currentRun.actions.find((a) => a.id === id)
        if (!action || action.taskId || action.dismissed) continue
        const saved = await saveDraft(currentRun.revision, action, dirtyDraft, signal)
        if (!saved) return
        currentRun = saved
      }
      const result = await p.mutate<{ run: Run; taskIds: string[] }>(
        runPath + '/publish',
        { expectedRevision: currentRun.revision, proposalIds: session.selected },
        signal,
      )
      if (!isActive(signal)) return
      session.setRun(result.run)
      session.setChoices([])
      p.dispatch(setNotice('Выбранные поручения опубликованы.'))
      void p.refreshMeetings(() => isActive(signal))
      p.context?.onChanged?.('task')
    })
  }

  return { perform, start, save, publish, ...ops }
}
