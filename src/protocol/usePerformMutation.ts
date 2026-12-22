import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { api, ApiError, type Run } from '../protocolApi'
import { clearFeedback, setBusy, setError, type AppDispatch } from '../store'
import { message } from './formatters'
import type { LiveProgressState, PerformTask, ProtocolContext } from './types'

type PerformParams = {
  context?: ProtocolContext
  canEdit: boolean
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  run: Run | null
  runPath: string
  mountedRef: MutableRefObject<boolean>
  abortRef: MutableRefObject<AbortController | null>
  lockedRef: MutableRefObject<boolean>
  getSignal: () => AbortSignal
  dispatch: AppDispatch
  setRun: Dispatch<SetStateAction<Run | null>>
  setChoices: Dispatch<SetStateAction<string[]>>
  setConflict: Dispatch<SetStateAction<boolean>>
  setFieldErrors: Dispatch<SetStateAction<Record<string, string>>>
  setPlanLimitError: Dispatch<SetStateAction<boolean>>
  setLiveProgress: Dispatch<SetStateAction<LiveProgressState>>
}

export function usePerformMutation(p: PerformParams): PerformTask {
  return async function perform(task) {
    const signal = p.getSignal()
    const isStale = () => !p.mountedRef.current || signal.aborted || Boolean(p.context?.signal?.aborted)
    if (!p.canEdit || p.lockedRef.current || isStale()) return
    p.lockedRef.current = true
    p.setFieldErrors({})
    p.setPlanLimitError(false)
    p.dispatch(setBusy(true))
    p.dispatch(clearFeedback())
    try {
      await task(signal)
    } catch (err) {
      if (isStale()) return
      if (err instanceof ApiError && err.status === 409 && p.run) {
        try {
          const fresh = await api<Run>(p.runPath, undefined, p.onUnauthorized, undefined, {
            apiBaseUrl: p.safeApiBaseUrl,
            signal,
          })
          if (isStale()) return
          p.setRun(fresh)
          p.setChoices((ids) =>
            ids.filter((id) => fresh.actions.some((a) => a.id === id && !a.taskId && !a.dismissed)),
          )
          p.setConflict(true)
          p.dispatch(
            setError(
              'Протокол изменился в другой вкладке. Загружена актуальная версия. Ваши правки сохранены в форме.',
            ),
          )
        } catch (refreshError) {
          if (!isStale()) p.dispatch(setError(message(refreshError)))
        }
      } else {
        if (!p.run && err instanceof ApiError && err.fields) p.setFieldErrors(err.fields)
        p.setPlanLimitError(
          err instanceof ApiError && (err.status === 402 || err.code === 'plan_limit_exceeded'),
        )
        p.dispatch(setError(message(err, !p.run)))
      }
    } finally {
      if (p.abortRef.current?.signal === signal) p.lockedRef.current = false
      if (!isStale()) {
        p.setLiveProgress(null)
        p.dispatch(setBusy(false))
      }
    }
  }
}
