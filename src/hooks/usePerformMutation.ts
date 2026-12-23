import type { MutableRefObject } from 'react'
import { api, ApiError, type Run } from '../protocolApi'
import { message } from '../model/formatters'
import type { PerformTask, ProtocolContext } from '../model/types'
import { clearFeedback, setBusy, setError, type AppDispatch } from '../store'
import type { ProtocolSessionState } from './useProtocolSessionState'

type PerformParams = {
  context?: ProtocolContext
  canEdit: boolean
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  runPath: string
  mountedRef: MutableRefObject<boolean>
  abortRef: MutableRefObject<AbortController | null>
  getSignal: () => AbortSignal
  dispatch: AppDispatch
  session: ProtocolSessionState
}

export function usePerformMutation(p: PerformParams): PerformTask {
  const { session } = p
  return async function perform(task) {
    const signal = p.getSignal()
    const isStale = () => !p.mountedRef.current || signal.aborted || Boolean(p.context?.signal?.aborted)
    if (!p.canEdit || session.lockedRef.current || isStale()) return
    session.lockedRef.current = true
    session.setFieldErrors({})
    session.setPlanLimitError(false)
    p.dispatch(setBusy(true))
    p.dispatch(clearFeedback())
    try {
      await task(signal)
    } catch (err) {
      if (isStale()) return
      if (err instanceof ApiError && err.status === 409 && session.run) {
        try {
          const fresh = await api<Run>(p.runPath, undefined, p.onUnauthorized, undefined, {
            apiBaseUrl: p.safeApiBaseUrl,
            signal,
          })
          if (isStale()) return
          session.setRun(fresh)
          session.setChoices((ids) =>
            ids.filter((id) => fresh.actions.some((a) => a.id === id && !a.taskId && !a.dismissed)),
          )
          session.setConflict(true)
          p.dispatch(
            setError(
              'Протокол изменился в другой вкладке. Загружена актуальная версия. Ваши правки сохранены в форме.',
            ),
          )
        } catch (refreshError) {
          if (!isStale()) p.dispatch(setError(message(refreshError)))
        }
      } else {
        if (!session.run && err instanceof ApiError && err.fields) session.setFieldErrors(err.fields)
        session.setPlanLimitError(
          err instanceof ApiError && (err.status === 402 || err.code === 'plan_limit_exceeded'),
        )
        p.dispatch(setError(message(err, !session.run)))
      }
    } finally {
      if (p.abortRef.current?.signal === signal) session.lockedRef.current = false
      if (!isStale()) {
        session.setLiveProgress(null)
        p.dispatch(setBusy(false))
      }
    }
  }
}
