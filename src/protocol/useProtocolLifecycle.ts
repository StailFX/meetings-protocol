import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { listTeamAccounts, type Run } from '../protocolApi'
import { setAiParseEnabled, setBusy, setRuns, type AppDispatch } from '../store'
import type { LiveProgressState, ProtocolContext, RosterState } from './types'

type LifecycleParams = {
  context?: ProtocolContext
  authenticated: boolean
  role: string | undefined
  canEdit: boolean
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  runKey: string
  propAiParseEnabled?: boolean
  storeAiParseEnabled: boolean
  busy: boolean
  run: Run | null
  lockedRef: MutableRefObject<boolean>
  dispatch: AppDispatch
  setLiveProgress: Dispatch<SetStateAction<LiveProgressState>>
}

export function useProtocolLifecycle(p: LifecycleParams) {
  const mountedRef = useRef(true)
  const abortRef = useRef<AbortController | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [roster, setRoster] = useState<RosterState>()

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    abortRef.current = controller
    const parentSignal = p.context?.signal
    const onParentAbort = () => {
      controller.abort(parentSignal?.reason)
      if (abortRef.current === controller) p.lockedRef.current = false
      if (mountedRef.current) {
        p.setLiveProgress(null)
        p.dispatch(setBusy(false))
      }
    }
    if (parentSignal) {
      if (parentSignal.aborted) onParentAbort()
      else parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
    return () => {
      parentSignal?.removeEventListener('abort', onParentAbort)
      controller.abort()
      if (abortRef.current === controller) {
        abortRef.current = null
        p.lockedRef.current = false
      }
      if (mountedRef.current) {
        p.setLiveProgress(null)
        p.dispatch(setBusy(false))
      }
    }
  }, [p.context?.signal, p.runKey, p.authenticated, p.role])

  const getSignal = useCallback(() => {
    if (!abortRef.current) {
      const controller = new AbortController()
      if (p.context?.signal?.aborted) controller.abort(p.context.signal.reason)
      abortRef.current = controller
    }
    return abortRef.current.signal
  }, [p.context?.signal])

  const rosterKey =
    p.authenticated && p.canEdit && p.context?.auth?.user?.id && p.run?.actions.some((a) => !a.taskId)
      ? JSON.stringify([p.safeApiBaseUrl, p.context.auth.team?.id, p.context.auth.user.id, p.run.runId])
      : ''

  useEffect(() => {
    if (!rosterKey || !p.onUnauthorized) return
    let stale = false
    const controller = new AbortController()
    const parentSignal = p.context?.signal
    const onParentAbort = () => controller.abort(parentSignal?.reason)
    if (parentSignal) {
      if (parentSignal.aborted) controller.abort(parentSignal.reason)
      else parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
    listTeamAccounts(p.onUnauthorized, { apiBaseUrl: p.safeApiBaseUrl, signal: controller.signal }).then(
      (accounts) => {
        if (!stale && !controller.signal.aborted) setRoster({ key: rosterKey, accounts })
      },
      () => {
        if (!stale && !controller.signal.aborted) setRoster({ key: rosterKey, accounts: null })
      },
    )
    return () => {
      stale = true
      parentSignal?.removeEventListener('abort', onParentAbort)
      controller.abort()
    }
  }, [rosterKey, p.onUnauthorized, p.safeApiBaseUrl, p.context?.signal])

  useEffect(() => {
    if (!p.busy || p.run) {
      setWaiting(false)
      return
    }
    const timer = window.setTimeout(() => setWaiting(true), 5000)
    return () => window.clearTimeout(timer)
  }, [p.busy, p.run])

  useEffect(() => {
    if (typeof p.propAiParseEnabled === 'boolean' && p.propAiParseEnabled !== p.storeAiParseEnabled) {
      p.dispatch(setAiParseEnabled(p.propAiParseEnabled))
    }
  }, [p.dispatch, p.propAiParseEnabled, p.storeAiParseEnabled])

  const refreshMeetings = useCallback(
    async (active: () => boolean = () => true) => {
      if (!p.context?.services?.listMeetings) return
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        const list = await Promise.race([
          p.context.services.listMeetings(),
          new Promise<null>((resolve) => {
            timeout = setTimeout(() => resolve(null), 8000)
          }),
        ])
        if (list && active()) p.dispatch(setRuns(list))
      } catch {
        // The form and direct run links still work without the picker.
      } finally {
        clearTimeout(timeout)
      }
    },
    [p.context?.services, p.dispatch],
  )

  return { mountedRef, abortRef, getSignal, waiting, roster, rosterKey, refreshMeetings }
}
