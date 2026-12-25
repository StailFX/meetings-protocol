import type { MutableRefObject } from 'react'
import { api, createRequestId, type Action, type Run } from '../protocolApi'
import { formatProtocolForClipboard } from '../model/formatters'
import type { NewActionFormValues, PerformTask, ProtocolContext } from '../model/types'
import { setError, setNotice, type AppDispatch } from '../store'
import type { ProtocolSessionState } from './useProtocolSessionState'

type ActionOpParams = {
  runPath: string
  context?: ProtocolContext
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  mountedRef: MutableRefObject<boolean>
  dispatch: AppDispatch
  perform: PerformTask
  refreshMeetings: (active?: () => boolean) => Promise<void>
  session: ProtocolSessionState
}

export function useActionOperations(p: ActionOpParams) {
  const { session } = p
  const isActive = (signal: AbortSignal) =>
    p.mountedRef.current && !signal.aborted && !p.context?.signal?.aborted

  function dismissAction(action: Action, dismissed: boolean) {
    const run = session.run
    if (!run) return
    void p.perform(async (signal) => {
      const saved = await api<Run>(
        `${p.runPath}/actions/${encodeURIComponent(action.id)}/dismiss`,
        { expectedRevision: run.revision, requestId: createRequestId(), dismissed },
        p.onUnauthorized,
        'POST',
        { apiBaseUrl: p.safeApiBaseUrl, signal },
      )
      if (!isActive(signal)) return
      session.setRun(saved)
      if (dismissed) {
        session.setChoices((ids) => ids.filter((id) => id !== action.id))
        session.setDrafts((cur) => {
          if (!cur[action.id]) return cur
          const next = { ...cur }
          delete next[action.id]
          return next
        })
      }
      p.dispatch(
        setNotice(dismissed ? 'Предложение скрыто в «Отклонённые».' : 'Поручение возвращено в протокол.'),
      )
      void p.refreshMeetings(() => isActive(signal))
    })
  }

  function addManualAction(values: NewActionFormValues, onDone: () => void) {
    const run = session.run
    if (!run) return
    const title = values.title.trim()
    if (!title) {
      p.dispatch(setError('Введите формулировку поручения.'))
      return
    }
    void p.perform(async (signal) => {
      const saved = await api<Run>(
        `${p.runPath}/actions`,
        {
          expectedRevision: run.revision,
          requestId: createRequestId(),
          title,
          assignee: values.assignee || null,
          dueDate: values.dueDate || null,
          ...(values.segmentId ? { segmentId: values.segmentId } : {}),
        },
        p.onUnauthorized,
        'POST',
        { apiBaseUrl: p.safeApiBaseUrl, signal },
      )
      if (!isActive(signal)) return
      session.setRun(saved)
      onDone()
      p.dispatch(setNotice('Поручение добавлено в протокол.'))
      void p.refreshMeetings(() => isActive(signal))
    })
  }

  async function copyProtocolSummary() {
    if (!session.run) return
    try {
      await navigator.clipboard.writeText(formatProtocolForClipboard(session.run))
      p.dispatch(setNotice('Протокол скопирован в буфер обмена.'))
    } catch {
      p.dispatch(setError('Не удалось скопировать протокол в буфер обмена.'))
    }
  }

  return { dismissAction, addManualAction, copyProtocolSummary }
}
