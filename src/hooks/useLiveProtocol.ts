import { useMemo } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { resolveSafeApiBaseUrl } from '../brojsRuntime'
import { protocolCommands, resolveActiveRunKey } from '../protocolApi'
import { boardHref, defaultOnUnauthorized } from '../model/navigation'
import type { LiveProtocolProps } from '../model/types'
import {
  providerToApiMode,
  selectAiParseEnabled,
  selectBusy,
  selectError,
  selectNotice,
  selectProvider,
  selectRuns,
  selectSelectedRunId,
  type AppDispatch,
} from '../store'
import { useDraftSelection } from './useDraftSelection'
import { useNoteMutations } from './useNoteMutations'
import { useProtocolLifecycle } from './useProtocolLifecycle'
import { useProtocolMutations } from './useProtocolMutations'
import { useProtocolNavigation } from './useProtocolNavigation'
import { useProtocolRestore } from './useProtocolRestore'
import { useProtocolSessionState } from './useProtocolSessionState'
import { useTeamRoster } from './useTeamRoster'

export function useLiveProtocol({ boardUrl, aiParseEnabled, context }: LiveProtocolProps) {
  const authenticated = context?.auth?.mode !== 'legacy' && Boolean(context?.flags?.auth || context?.auth)
  const role = context?.auth?.role
  const canEdit = !authenticated || role === 'owner' || role === 'lead'
  const onUnauthorized = authenticated ? (context?.onUnauthorized ?? defaultOnUnauthorized) : undefined
  const safeApiBaseUrl = useMemo(
    () => (context?.apiBaseUrl !== undefined ? resolveSafeApiBaseUrl(context.apiBaseUrl) : undefined),
    [context?.apiBaseUrl],
  )
  const runKey = resolveActiveRunKey(context?.auth)
  const scopeId = JSON.stringify([context?.auth?.team?.id, context?.auth?.user?.id])
  const commands = useMemo(
    () => protocolCommands(onUnauthorized, scopeId, { apiBaseUrl: safeApiBaseUrl, activeRunStorageKey: runKey }),
    [onUnauthorized, scopeId, safeApiBaseUrl, runKey],
  )

  const dispatch = useDispatch<AppDispatch>()
  const meetings = useSelector(selectRuns)
  const selectedRunId = useSelector(selectSelectedRunId)
  const provider = useSelector(selectProvider)
  const busy = useSelector(selectBusy)
  const error = useSelector(selectError)
  const notice = useSelector(selectNotice)
  const storeAiParseEnabled = useSelector(selectAiParseEnabled)
  const propAiParseEnabled = aiParseEnabled ?? context?.flags?.aiParse
  const isAiParseEnabled = propAiParseEnabled ?? storeAiParseEnabled
  const effectiveMode: 'live' | 'manual' = isAiParseEnabled ? providerToApiMode(provider) : 'manual'
  const registryMode = Boolean(context?.embedded && context?.registryOnly)

  const session = useProtocolSessionState({ route: context?.route, registryMode, runKey, canEdit })
  const lifecycle = useProtocolLifecycle({
    context, authenticated, role, runKey, propAiParseEnabled, storeAiParseEnabled,
    busy, run: session.run, lockedRef: session.lockedRef, dispatch, setLiveProgress: session.setLiveProgress,
  })
  const accounts = useTeamRoster({ context, authenticated, canEdit, onUnauthorized, safeApiBaseUrl, run: session.run })
  useProtocolRestore({
    context, authenticated, role, canEdit, onUnauthorized, safeApiBaseUrl, runKey, registryMode,
    isAiParseEnabled, mountedRef: lifecycle.mountedRef, dispatch, refreshMeetings: lifecycle.refreshMeetings,
    pendingCommand: commands.pendingCommand, rejectedInput: commands.rejectedInput, replay: commands.replay, session,
  })
  const mutations = useProtocolMutations({
    context, canEdit, onUnauthorized, safeApiBaseUrl, runKey, effectiveMode,
    mountedRef: lifecycle.mountedRef, abortRef: lifecycle.abortRef, getSignal: lifecycle.getSignal,
    dispatch, refreshMeetings: lifecycle.refreshMeetings, mutate: commands.mutate,
    mutateStream: commands.mutateStream, session,
  })
  const notes = useNoteMutations({
    run: session.run, context, onUnauthorized, safeApiBaseUrl,
    mountedRef: lifecycle.mountedRef, dispatch, perform: mutations.perform, setRun: session.setRun,
  })
  const rowHandlers = useDraftSelection({
    drafts: session.drafts, setDrafts: session.setDrafts, setChoices: session.setChoices,
    onSave: mutations.save, onDismiss: mutations.dismissAction,
  })
  const nav = useProtocolNavigation({ context, runKey, dispatch, session })

  const board = boardHref(context, boardUrl)
  const pickerItems = session.run && context?.services?.listMeetings && !meetings.length
    ? [{ id: session.run.meetingId, runId: session.run.runId, title: session.run.meetingTitle || 'Встреча без названия', meetingDate: session.run.meetingDate, phase: session.run.phase }]
    : meetings
  const showBoard = Boolean(context?.embedded && session.activeActions.some((a) => a.taskId))
  const showPublish = !showBoard || (canEdit && session.activeActions.some((a) => !a.taskId))

  return {
    canEdit, busy, error, notice, meetings, selectedRunId, isAiParseEnabled, effectiveMode, registryMode,
    session, waiting: lifecycle.waiting, accounts, mutations, notes, rowHandlers, board, pickerItems,
    showBoard, showPublish, ...nav,
  }
}
