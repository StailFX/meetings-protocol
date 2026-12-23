import type { MouseEvent } from 'react'
import { todayInZone } from '../model/dateFormatters'
import { remember } from '../model/navigation'
import type { ProtocolContext } from '../model/types'
import { apiModeToProvider, clearFeedback, setProvider, setSelectedRunId, type AppDispatch } from '../store'
import type { ProtocolSessionState } from './useProtocolSessionState'

type NavigationParams = {
  context?: ProtocolContext
  runKey: string
  dispatch: AppDispatch
  session: ProtocolSessionState
}

export function useProtocolNavigation({ context, runKey, dispatch, session }: NavigationParams) {
  const clearFieldErrors = () => {
    if (Object.keys(session.fieldErrors).length) session.setFieldErrors({})
  }

  const resetSelectionState = () => {
    session.setSourceId(null)
    session.setDrafts({})
    session.setChoices([])
  }

  const startNewMeeting = () => {
    session.setConfirmDiscard(false)
    remember(null, context?.embedded, runKey)
    session.setResumeId(null)
    session.setRun(null)
    dispatch(setSelectedRunId(null))
    resetSelectionState()
    session.setConflict(false)
    dispatch(clearFeedback())
    if (session.restoreError) session.setAttempt((i) => i + 1)
    if (context?.embedded && context.navigate) context.navigate('/protocols')
  }

  const newMeeting = () =>
    Object.keys(session.drafts).length ? session.setConfirmDiscard(true) : startNewMeeting()

  const openMeeting = (nextId: string) => {
    if (!nextId) {
      newMeeting()
      return
    }
    if (nextId === session.run?.runId || nextId === session.resumeId) return
    session.setRestoring(true)
    remember(nextId, context?.embedded, runKey)
    session.setResumeId(nextId)
    dispatch(setSelectedRunId(nextId))
    resetSelectionState()
    if (context?.embedded && context.navigate) {
      context.navigate('/protocols/' + encodeURIComponent(nextId))
    }
  }

  const followBoard = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!context?.navigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    context.navigate('/board')
  }

  const toggleSelectAll = () =>
    session.setChoices((ids) =>
      session.allReadySelected
        ? ids.filter((id) => !session.readyActionIds.includes(id))
        : session.readyActionIds,
    )

  const onMeetingDateChange = (value: string) => {
    session.zonesState.setMeetingDate(value)
    session.zonesState.setDateTouched(true)
  }

  const onZoneChange = (value: string) => {
    session.zonesState.setZone(value)
    if (!session.zonesState.dateTouched) session.zonesState.setMeetingDate(todayInZone(value))
  }

  const onModeChange = (mode: 'live' | 'manual') => dispatch(setProvider(apiModeToProvider(mode)))

  return {
    clearFieldErrors,
    startNewMeeting,
    newMeeting,
    openMeeting,
    followBoard,
    toggleSelectAll,
    onMeetingDateChange,
    onZoneChange,
    onModeChange,
  }
}
