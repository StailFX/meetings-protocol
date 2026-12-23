import { useEffect, useLayoutEffect, useRef } from 'react'
import { ApiError } from '@replica/ui/api'
import { message } from '../model/formatters'
import { remember, routeRunId, startParams } from '../model/navigation'
import { setError, setSelectedRunId } from '../store'
import { createLinkedAbortController } from './abortUtils'
import { executeProtocolRestore, type RestoreParams } from './restoreHelpers'

export function useProtocolRestore(p: RestoreParams) {
  const { session } = p
  const prevRunKeyRef = useRef(p.runKey)

  useLayoutEffect(() => {
    if (prevRunKeyRef.current !== p.runKey) {
      prevRunKeyRef.current = p.runKey
      const next = startParams(p.context?.route, p.registryMode, p.runKey)
      session.setRestoring(true)
      session.setResumeId(next.runId)
      session.setRun(null)
      session.setDrafts({})
      session.setChoices([])
      session.setConflict(false)
      session.setSourceId(next.segmentId)
      p.dispatch(setSelectedRunId(next.runId))
      return
    }
    const requested = routeRunId(p.context?.route)
    if (requested && requested !== session.resumeId && requested !== session.run?.runId) {
      session.setRestoring(true)
      session.setResumeId(requested)
      p.dispatch(setSelectedRunId(requested))
    } else if (
      p.registryMode &&
      !requested &&
      p.context?.route?.split(/[?#]/, 1)[0]?.replace(/\/$/, '') === '/protocols' &&
      (session.resumeId || session.run)
    ) {
      session.setResumeId(null)
      session.setRun(null)
      session.setDrafts({})
      session.setChoices([])
      p.dispatch(setSelectedRunId(null))
    }
  }, [p.context?.route, p.runKey, p.registryMode])

  useEffect(() => {
    let active = true
    const { controller, cleanup } = createLinkedAbortController(p.context?.signal)
    const isActive = () => active && p.mountedRef.current && !controller.signal.aborted
    session.setRestoring(true)
    session.setRestoreError(false)
    session.setFieldErrors({})
    p.dispatch(setError(''))
    executeProtocolRestore(p, controller.signal, isActive)
      .catch((err) => {
        if (!isActive()) return
        if (err instanceof ApiError && err.status === 404 && session.resumeId) {
          remember(null, p.context?.embedded, p.runKey)
          session.setResumeId(null)
          session.setRun(null)
          p.dispatch(setSelectedRunId(null))
        } else {
          const providerNoResume =
            err instanceof ApiError && (err.code?.startsWith('provider_') || err.status === 429) && !session.resumeId
          session.setRestoreError(!providerNoResume)
          p.dispatch(setError(message(err)))
        }
      })
      .finally(() => {
        if (isActive()) session.setRestoring(false)
      })
    return () => {
      active = false
      cleanup()
    }
  }, [session.resumeId, session.attempt, p.safeApiBaseUrl, p.authenticated, p.role, p.runKey, p.context?.auth?.user?.id, p.context?.auth?.team?.id, p.context?.signal])

  useEffect(() => {
    if (!session.sourceId || !session.run || session.restoring) return
    const node = Array.from(session.areaRef.current?.querySelectorAll<HTMLElement>('[data-segment]') || []).find(
      (el) => el.dataset.segment === session.sourceId,
    )
    node?.scrollIntoView?.({ block: 'center' })
  }, [session.sourceId, session.run?.runId, session.restoring])
}
