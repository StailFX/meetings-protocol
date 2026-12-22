import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { api, createRequestId, type Action, type Run } from '../protocolApi'
import { setError, setNotice, type AppDispatch } from '../store'
import { formatProtocolForClipboard } from './formatters'
import type { DraftMap, NewActionFormValues, PerformTask, ProtocolContext } from './types'

type ActionOpParams = {
  run: Run | null
  runPath: string
  context?: ProtocolContext
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  mountedRef: MutableRefObject<boolean>
  dispatch: AppDispatch
  perform: PerformTask
  refreshMeetings: (active?: () => boolean) => Promise<void>
  setRun: Dispatch<SetStateAction<Run | null>>
  setDrafts: Dispatch<SetStateAction<DraftMap>>
  setChoices: Dispatch<SetStateAction<string[]>>
}

export function useActionOperations(p: ActionOpParams) {
  const isActive = (signal: AbortSignal) =>
    p.mountedRef.current && !signal.aborted && !p.context?.signal?.aborted

  function dismissAction(action: Action, dismissed: boolean) {
    if (!p.run) return
    void p.perform(async (signal) => {
      const saved = await api<Run>(
        `${p.runPath}/actions/${encodeURIComponent(action.id)}/dismiss`,
        { expectedRevision: p.run!.revision, requestId: createRequestId(), dismissed },
        p.onUnauthorized,
        'POST',
        { apiBaseUrl: p.safeApiBaseUrl, signal },
      )
      if (!isActive(signal)) return
      p.setRun(saved)
      if (dismissed) {
        p.setChoices((ids) => ids.filter((id) => id !== action.id))
        p.setDrafts((cur) => {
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
    if (!p.run) return
    const title = values.title.trim()
    if (!title) {
      p.dispatch(setError('Введите формулировку поручения.'))
      return
    }
    void p.perform(async (signal) => {
      const saved = await api<Run>(
        `${p.runPath}/actions`,
        {
          expectedRevision: p.run!.revision,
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
      p.setRun(saved)
      onDone()
      p.dispatch(setNotice('Поручение добавлено в протокол.'))
      void p.refreshMeetings(() => isActive(signal))
    })
  }

  async function copyProtocolSummary() {
    if (!p.run) return
    try {
      await navigator.clipboard.writeText(formatProtocolForClipboard(p.run))
      p.dispatch(setNotice('Протокол скопирован в буфер обмена.'))
    } catch {
      p.dispatch(setError('Не удалось скопировать протокол в буфер обмена.'))
    }
  }

  return { dismissAction, addManualAction, copyProtocolSummary }
}
