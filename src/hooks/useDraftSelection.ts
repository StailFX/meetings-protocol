import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import type { Action, Fields } from '../client/types'
import { computeEditedDraft, question } from '../model/participantUtils'
import type { DraftMap } from '../model/types'

export function useDraftSelection(params: {
  drafts: DraftMap
  setDrafts: Dispatch<SetStateAction<DraftMap>>
  setChoices: Dispatch<SetStateAction<string[]>>
  onSave: (action: Action) => void
  onDismiss: (action: Action, dismissed: boolean) => void
}) {
  const { drafts, setDrafts, setChoices, onSave, onDismiss } = params
  const draftsRef = useRef<DraftMap>(drafts)
  useLayoutEffect(() => {
    draftsRef.current = drafts
  })

  const change = useCallback(
    (action: Action, field: keyof Fields, value: string | null) => {
      const edited = computeEditedDraft(draftsRef.current[action.id], action, field, value)
      const snap = { ...draftsRef.current }
      if (Object.keys(edited).length) snap[action.id] = edited
      else delete snap[action.id]
      draftsRef.current = snap
      setDrafts((prev) => {
        const next = { ...prev }
        const upd = computeEditedDraft(prev[action.id], action, field, value)
        if (Object.keys(upd).length) next[action.id] = upd
        else delete next[action.id]
        return next
      })
      if (question({ ...action, ...edited })) {
        setChoices((ids) => (ids.includes(action.id) ? ids.filter((id) => id !== action.id) : ids))
      }
    },
    [setChoices, setDrafts],
  )

  const toggleRow = useCallback(
    (id: string) =>
      setChoices((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id])),
    [setChoices],
  )

  const committedSave = useRef(onSave)
  useLayoutEffect(() => {
    committedSave.current = onSave
  })
  const saveRow = useCallback((action: Action) => committedSave.current(action), [])

  const committedDismiss = useRef(onDismiss)
  useLayoutEffect(() => {
    committedDismiss.current = onDismiss
  })
  const dismissRow = useCallback((action: Action) => committedDismiss.current(action, true), [])

  return { change, toggleRow, saveRow, dismissRow }
}
