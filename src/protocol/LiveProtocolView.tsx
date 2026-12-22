import { useMemo, useRef, useState, type MouseEvent } from 'react'
import { Button, ConfirmDialog } from '@replica/ui'
import { useDispatch, useSelector } from 'react-redux'
import { protocolCommands, resolveActiveRunKey, type Run } from '../protocolApi'
import { resolveSafeApiBaseUrl } from '../brojsRuntime'
import {
  apiModeToProvider,
  clearFeedback,
  providerToApiMode,
  selectAiParseEnabled,
  selectBusy,
  selectError,
  selectNotice,
  selectProvider,
  selectRuns,
  selectSelectedRunId,
  setProvider,
  setSelectedRunId,
  type AppDispatch,
} from '../store'
import { ProtocolPage, ProtocolSurface, StartGrid } from '../styles/layout.styles'
import { ActiveProtocolWorkspace } from './ActiveProtocolWorkspace'
import { boardHref, defaultOnUnauthorized, remember, startParams } from './formatters'
import { NewProtocolForm } from './NewProtocolForm'
import { question } from './participantUtils'
import { ProtocolHeader } from './ProtocolHeader'
import { ProtocolRegistry } from './ProtocolRegistry'
import { ProtocolSkeleton } from './ProtocolSkeleton'
import { StartGuideAside } from './StartGuideAside'
import type { DraftMap, LiveProgressState, LiveProtocolProps } from './types'
import { useDraftSelection } from './useDraftSelection'
import { useNoteMutations } from './useNoteMutations'
import { useProtocolLifecycle } from './useProtocolLifecycle'
import { useProtocolMutations } from './useProtocolMutations'
import { useProtocolRestore } from './useProtocolRestore'
import { useZoneOptions } from './useZoneOptions'
import { todayInZone } from './zoneOptions'

export function LiveProtocolView({ boardUrl, aiParseEnabled, context }: LiveProtocolProps) {
  const authenticated = context?.auth?.mode !== 'legacy' && Boolean(context?.flags?.auth || context?.auth)
  const role = context?.auth?.role
  const canEdit = !authenticated || role === 'owner' || role === 'lead'
  const onUnauthorized = authenticated ? (context?.onUnauthorized ?? defaultOnUnauthorized) : undefined
  const safeApiBaseUrl = useMemo(() => (context?.apiBaseUrl !== undefined ? resolveSafeApiBaseUrl(context.apiBaseUrl) : undefined), [context?.apiBaseUrl])
  const runKey = resolveActiveRunKey(context?.auth)
  const scopeId = JSON.stringify([context?.auth?.team?.id, context?.auth?.user?.id])
  const commands = useMemo(() => protocolCommands(onUnauthorized, scopeId, { apiBaseUrl: safeApiBaseUrl, activeRunStorageKey: runKey }), [onUnauthorized, scopeId, safeApiBaseUrl, runKey])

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

  const [params] = useState(() => startParams(context?.route, registryMode, runKey))
  const [run, setRun] = useState<Run | null>(null)
  const [liveProgress, setLiveProgress] = useState<LiveProgressState>(null)
  const [planLimitError, setPlanLimitError] = useState(false)
  const [restoring, setRestoring] = useState(true)
  const [restoreError, setRestoreError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [resumeId, setResumeId] = useState(params.runId)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [meetingTitle, setMeetingTitle] = useState('')
  const [text, setText] = useState('')
  const [participants, setParticipants] = useState<string[]>([])
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [drafts, setDrafts] = useState<DraftMap>({})
  const [choices, setChoices] = useState<string[]>([])
  const [conflict, setConflict] = useState(false)
  const [sourceId, setSourceId] = useState(params.segmentId)
  const lockedRef = useRef(false)
  const areaRef = useRef<HTMLDivElement>(null)
  const zonesState = useZoneOptions({ canEdit, restoring, hasRun: Boolean(run) })
  const lifecycle = useProtocolLifecycle({ context, authenticated, role, canEdit, onUnauthorized, safeApiBaseUrl, runKey, propAiParseEnabled, storeAiParseEnabled, busy, run, lockedRef, dispatch, setLiveProgress })

  useProtocolRestore({ context, authenticated, role, canEdit, onUnauthorized, safeApiBaseUrl, runKey, registryMode, isAiParseEnabled, run, restoring, resumeId, attempt, sourceId, zone: zonesState.zone, areaRef, mountedRef: lifecycle.mountedRef, dispatch, refreshMeetings: lifecycle.refreshMeetings, pendingCommand: commands.pendingCommand, rejectedInput: commands.rejectedInput, replay: commands.replay, setRun, setResumeId, setRestoring, setRestoreError, setFieldErrors, setDrafts, setChoices, setConflict, setSourceId, setText, setMeetingTitle, setParticipants, setZone: zonesState.setZone, setMeetingDate: zonesState.setMeetingDate, setDateTouched: zonesState.setDateTouched })

  const activeActions = useMemo(() => (run ? run.actions.filter((a) => !a.dismissed) : []), [run])
  const dismissedActions = useMemo(() => (run ? run.actions.filter((a) => a.dismissed) : []), [run])
  const readyActionIds = useMemo(() => activeActions.filter((a) => !a.taskId && !question({ ...a, ...drafts[a.id] })).map((a) => a.id), [activeActions, drafts])
  const selected = choices.filter((id) => readyActionIds.includes(id))
  const missing = !text.trim() ? 'Вставьте расшифровку встречи.' : !participants.length ? 'Укажите хотя бы одного участника.' : ''
  const mutations = useProtocolMutations({ context, canEdit, onUnauthorized, safeApiBaseUrl, runKey, run, drafts, selected, startForm: { meetingTitle, text, participants, zone: zonesState.zone, meetingDate: zonesState.meetingDate, effectiveMode }, missing, mountedRef: lifecycle.mountedRef, abortRef: lifecycle.abortRef, lockedRef, getSignal: lifecycle.getSignal, dispatch, refreshMeetings: lifecycle.refreshMeetings, mutate: commands.mutate, mutateStream: commands.mutateStream, setRun, setDrafts, setChoices, setConflict, setFieldErrors, setPlanLimitError, setLiveProgress, setText, setMeetingTitle })
  const notes = useNoteMutations({ run, context, onUnauthorized, safeApiBaseUrl, mountedRef: lifecycle.mountedRef, dispatch, perform: mutations.perform, setRun })
  const rowHandlers = useDraftSelection({ drafts, setDrafts, setChoices, onSave: mutations.save, onDismiss: mutations.dismissAction })

  const board = boardHref(context, boardUrl)
  const clearFieldErrors = () => { if (Object.keys(fieldErrors).length) setFieldErrors({}) }
  const startNewMeeting = () => {
    setConfirmDiscard(false); remember(null, context?.embedded, runKey); setResumeId(null); setRun(null); dispatch(setSelectedRunId(null)); setSourceId(null); setDrafts({}); setChoices([]); setConflict(false); dispatch(clearFeedback())
    if (restoreError) setAttempt((i) => i + 1)
    if (context?.embedded && context.navigate) context.navigate('/protocols')
  }
  const newMeeting = () => (Object.keys(drafts).length ? setConfirmDiscard(true) : startNewMeeting())
  const openMeeting = (nextId: string) => {
    if (!nextId) { newMeeting(); return }
    if (nextId === run?.runId || nextId === resumeId) return
    setRestoring(true); remember(nextId, context?.embedded, runKey); setResumeId(nextId); dispatch(setSelectedRunId(nextId)); setSourceId(null); setDrafts({}); setChoices([])
    if (context?.embedded && context.navigate) context.navigate('/protocols/' + encodeURIComponent(nextId))
  }
  const followBoard = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!context?.navigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault(); context.navigate('/board')
  }
  const pickerItems = run && context?.services?.listMeetings && !meetings.length ? [{ id: run.meetingId, runId: run.runId, title: run.meetingTitle || 'Встреча без названия', meetingDate: run.meetingDate, phase: run.phase }] : meetings
  const showBoard = Boolean(context?.embedded && activeActions.some((a) => a.taskId))
  const showPublish = !showBoard || (canEdit && activeActions.some((a) => !a.taskId))
  const allReadySelected = readyActionIds.length > 0 && readyActionIds.every((id) => selected.includes(id))
  const activeRunToday = run ? todayInZone(run.timeZone) : todayInZone(zonesState.zone)
  const segmentOptions = useMemo(() => [{ value: '', label: 'Без привязки к реплике' }, ...(run?.segments ?? []).map((s, idx) => ({ value: s.id, label: `№${idx + 1}: ${s.text.length > 72 ? s.text.slice(0, 72) + '…' : s.text}` }))], [run?.segments])

  return (
    <ProtocolSurface as={context?.embedded ? 'section' : 'main'} $embedded={Boolean(context?.embedded)} className={`replica-protocol${context?.embedded ? ' rp-embedded' : ''}`} aria-label="Протокол встречи">
      <ConfirmDialog open={confirmDiscard} title="Открыть новую встречу?" description="Несохранённые правки будут потеряны." onClose={() => setConfirmDiscard(false)} confirmLabel="Открыть без сохранения" disabled={busy} onConfirm={startNewMeeting} />
      <ProtocolPage $embedded={Boolean(context?.embedded)} className="protocol-page" ref={areaRef}>
        <ProtocolHeader context={context} registryMode={registryMode} canEdit={canEdit} busy={busy} restoring={restoring} restoreError={restoreError} resumeId={resumeId} run={run} selectedRunId={selectedRunId} pickerItems={pickerItems} board={board} error={error} notice={notice} planLimitError={planLimitError} onFollowBoard={followBoard} onNewMeeting={newMeeting} onOpenMeeting={openMeeting} onCopySummary={() => void mutations.copyProtocolSummary()} />
        {restoring ? <ProtocolSkeleton /> : restoreError ? (
          <div className="protocol-retry-box"><Button type="button" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>Повторить загрузку</Button></div>
        ) : !run && registryMode ? (
          <ProtocolRegistry meetings={meetings} canEdit={canEdit} onOpenMeeting={openMeeting} onNavigateMeetings={context?.navigate ? () => context.navigate?.('/meetings') : undefined} />
        ) : !run ? (
          <StartGrid className="protocol-start-grid">
            {canEdit && <NewProtocolForm context={context} busy={busy} waiting={lifecycle.waiting} liveProgress={liveProgress} isAiParseEnabled={isAiParseEnabled} effectiveMode={effectiveMode} meetingTitle={meetingTitle} text={text} participants={participants} meetingDate={zonesState.meetingDate} zone={zonesState.zone} zones={zonesState.zones} fieldErrors={fieldErrors} missing={missing} onMeetingTitleChange={setMeetingTitle} onTextChange={setText} onMeetingDateChange={(v) => { zonesState.setMeetingDate(v); zonesState.setDateTouched(true) }} onZoneChange={(value) => { zonesState.setZone(value); if (!zonesState.dateTouched) zonesState.setMeetingDate(todayInZone(value)) }} onParticipantsChange={setParticipants} onModeChange={(mode) => dispatch(setProvider(apiModeToProvider(mode)))} onHydrateZones={zonesState.hydrateZones} onClearFieldErrors={clearFieldErrors} onSubmit={mutations.start} />}
            <StartGuideAside restoring={restoring} pickerCount={pickerItems.length} meetings={meetings} busy={busy} onOpenMeeting={openMeeting} />
          </StartGrid>
        ) : (
          <ActiveProtocolWorkspace run={run} context={context} canEdit={canEdit} busy={busy} board={board} sourceId={sourceId} conflict={conflict} activeRunToday={activeRunToday} activeActions={activeActions} dismissedActions={dismissedActions} readyCount={readyActionIds.length} selected={selected} allReadySelected={allReadySelected} showPublish={showPublish} showBoard={showBoard} accounts={lifecycle.roster?.key === lifecycle.rosterKey ? lifecycle.roster.accounts : undefined} drafts={drafts} segmentOptions={segmentOptions} onChange={rowHandlers.change} onSave={rowHandlers.saveRow} onToggleSelect={rowHandlers.toggleRow} onDismiss={canEdit ? rowHandlers.dismissRow : undefined} onRestore={(item) => mutations.dismissAction(item, false)} onAddManualAction={mutations.addManualAction} onToggleSelectAll={() => setChoices((ids) => (allReadySelected ? ids.filter((id) => !readyActionIds.includes(id)) : readyActionIds))} onPublish={mutations.publish} onFollowBoard={followBoard} notes={notes} />
        )}
      </ProtocolPage>
    </ProtocolSurface>
  )
}
