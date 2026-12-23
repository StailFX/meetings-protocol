import { useEffect, useState } from 'react'
import { listTeamAccounts, type Run } from '../protocolApi'
import type { ProtocolContext, RosterState } from '../model/types'
import { createLinkedAbortController } from './abortUtils'

type TeamRosterParams = {
  context?: ProtocolContext
  authenticated: boolean
  canEdit: boolean
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  run: Run | null
}

export function useTeamRoster(p: TeamRosterParams) {
  const [roster, setRoster] = useState<RosterState>()

  const rosterKey =
    p.authenticated && p.canEdit && p.context?.auth?.user?.id && p.run?.actions.some((a) => !a.taskId)
      ? JSON.stringify([p.safeApiBaseUrl, p.context.auth.team?.id, p.context.auth.user.id, p.run.runId])
      : ''

  useEffect(() => {
    if (!rosterKey || !p.onUnauthorized) return
    let stale = false
    const { controller, cleanup } = createLinkedAbortController(p.context?.signal)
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
      cleanup()
    }
  }, [rosterKey, p.onUnauthorized, p.safeApiBaseUrl, p.context?.signal])

  return roster?.key === rosterKey ? roster.accounts : undefined
}
