import { useMemo, useRef, useState } from 'react'
import type { Run } from '../client/types'
import { todayInZone } from '../model/dateFormatters'
import { startParams } from '../model/navigation'
import { question } from '../model/participantUtils'
import type { DraftMap, LiveProgressState } from '../model/types'
import { useZoneOptions } from './useZoneOptions'

export function useProtocolSessionState(params: {
  route?: string
  registryMode: boolean
  runKey: string
  canEdit: boolean
}) {
  const [initial] = useState(() => startParams(params.route, params.registryMode, params.runKey))
  const [run, setRun] = useState<Run | null>(null)
  const [liveProgress, setLiveProgress] = useState<LiveProgressState>(null)
  const [planLimitError, setPlanLimitError] = useState(false)
  const [restoring, setRestoring] = useState(true)
  const [restoreError, setRestoreError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [resumeId, setResumeId] = useState(initial.runId)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [meetingTitle, setMeetingTitle] = useState('')
  const [text, setText] = useState('')
  const [participants, setParticipants] = useState<string[]>([])
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [drafts, setDrafts] = useState<DraftMap>({})
  const [choices, setChoices] = useState<string[]>([])
  const [conflict, setConflict] = useState(false)
  const [sourceId, setSourceId] = useState(initial.segmentId)
  const lockedRef = useRef(false)
  const areaRef = useRef<HTMLDivElement>(null)
  const zonesState = useZoneOptions({ canEdit: params.canEdit, restoring, hasRun: Boolean(run) })

  const activeActions = useMemo(() => (run ? run.actions.filter((a) => !a.dismissed) : []), [run])
  const dismissedActions = useMemo(() => (run ? run.actions.filter((a) => a.dismissed) : []), [run])
  const readyActionIds = useMemo(
    () => activeActions.filter((a) => !a.taskId && !question({ ...a, ...drafts[a.id] })).map((a) => a.id),
    [activeActions, drafts],
  )
  const selected = choices.filter((id) => readyActionIds.includes(id))
  const missing = !text.trim()
    ? 'Вставьте расшифровку встречи.'
    : !participants.length
      ? 'Укажите хотя бы одного участника.'
      : ''
  const allReadySelected = readyActionIds.length > 0 && readyActionIds.every((id) => selected.includes(id))
  const activeRunToday = run ? todayInZone(run.timeZone) : todayInZone(zonesState.zone)
  const segmentOptions = useMemo(
    () => [
      { value: '', label: 'Без привязки к реплике' },
      ...(run?.segments ?? []).map((s, idx) => ({
        value: s.id,
        label: `№${idx + 1}: ${s.text.length > 72 ? s.text.slice(0, 72) + '…' : s.text}`,
      })),
    ],
    [run?.segments],
  )

  return {
    run, setRun, liveProgress, setLiveProgress, planLimitError, setPlanLimitError,
    restoring, setRestoring, restoreError, setRestoreError, attempt, setAttempt,
    resumeId, setResumeId, fieldErrors, setFieldErrors, meetingTitle, setMeetingTitle,
    text, setText, participants, setParticipants, confirmDiscard, setConfirmDiscard,
    drafts, setDrafts, choices, setChoices, conflict, setConflict, sourceId, setSourceId,
    lockedRef, areaRef, zonesState, activeActions, dismissedActions, readyActionIds,
    selected, missing, allReadySelected, activeRunToday, segmentOptions,
  }
}

export type ProtocolSessionState = ReturnType<typeof useProtocolSessionState>
