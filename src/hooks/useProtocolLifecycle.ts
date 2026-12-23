import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { Run } from '../client/types'
import type { LiveProgressState, ProtocolContext } from '../model/types'
import { setAiParseEnabled, setBusy, setRuns, type AppDispatch } from '../store'
import { createLinkedAbortController } from './abortUtils'

type LifecycleParams = {
  context?: ProtocolContext
  authenticated: boolean
  role: string | undefined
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

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    const resetBusy = () => {
      if (!mountedRef.current) return
      p.setLiveProgress(null)
      p.dispatch(setBusy(false))
    }
    const { controller, cleanup } = createLinkedAbortController(p.context?.signal, () => {
      if (abortRef.current === controller) p.lockedRef.current = false
      resetBusy()
    })
    abortRef.current = controller
    return () => {
      cleanup()
      if (abortRef.current === controller) {
        abortRef.current = null
        p.lockedRef.current = false
      }
      resetBusy()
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
          new Promise<null>((resolve) => { timeout = setTimeout(() => resolve(null), 8000) }),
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

  return { mountedRef, abortRef, getSignal, waiting, refreshMeetings }
}
