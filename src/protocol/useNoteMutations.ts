import { useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { api, createRequestId, type Run } from '../protocolApi'
import { setError, setNotice, type AppDispatch } from '../store'
import type { EditingNoteState, NoteKind, PerformTask, ProtocolContext } from './types'

type NoteMutationParams = {
  run: Run | null
  context?: ProtocolContext
  onUnauthorized?: () => void
  safeApiBaseUrl?: string
  mountedRef: MutableRefObject<boolean>
  dispatch: AppDispatch
  perform: PerformTask
  setRun: Dispatch<SetStateAction<Run | null>>
}

export function useNoteMutations(p: NoteMutationParams) {
  const [addingNote, setAddingNote] = useState<NoteKind | null>(null)
  const [newNoteText, setNewNoteText] = useState('')
  const [newNoteSegmentId, setNewNoteSegmentId] = useState('')
  const [editingNote, setEditingNote] = useState<EditingNoteState | null>(null)

  const runPath = '/runs/' + encodeURIComponent(p.run?.runId || '')

  function createNote(kind: NoteKind) {
    if (!p.run) return
    const value = newNoteText.trim()
    if (!value) {
      p.dispatch(setError(kind === 'decisions' ? 'Введите текст решения.' : 'Введите текст открытого вопроса.'))
      return
    }
    void p.perform(async (signal) => {
      const saved = await api<Run>(
        `${runPath}/${kind}`,
        {
          expectedRevision: p.run!.revision,
          requestId: createRequestId(),
          text: value,
          ...(newNoteSegmentId ? { segmentId: newNoteSegmentId } : {}),
        },
        p.onUnauthorized,
        'POST',
        { apiBaseUrl: p.safeApiBaseUrl, signal },
      )
      if (!p.mountedRef.current || signal.aborted || p.context?.signal?.aborted) return
      p.setRun(saved)
      setAddingNote(null)
      setNewNoteText('')
      setNewNoteSegmentId('')
      p.dispatch(setNotice(kind === 'decisions' ? 'Решение добавлено.' : 'Открытый вопрос добавлен.'))
      if (kind === 'questions') p.context?.onChanged?.('question')
    })
  }

  function saveEditedNote() {
    if (!p.run || !editingNote) return
    const value = editingNote.text.trim()
    if (!value) {
      p.dispatch(setError('Текст записи не может быть пустым.'))
      return
    }
    const { kind, id, segmentId } = editingNote
    void p.perform(async (signal) => {
      const saved = await api<Run>(
        `${runPath}/${kind}/${encodeURIComponent(id)}`,
        {
          expectedRevision: p.run!.revision,
          requestId: createRequestId(),
          text: value,
          segmentId,
        },
        p.onUnauthorized,
        'PATCH',
        { apiBaseUrl: p.safeApiBaseUrl, signal },
      )
      if (!p.mountedRef.current || signal.aborted || p.context?.signal?.aborted) return
      p.setRun(saved)
      setEditingNote(null)
      p.dispatch(setNotice(kind === 'decisions' ? 'Решение обновлено.' : 'Открытый вопрос обновлён.'))
      if (kind === 'questions') p.context?.onChanged?.('question')
    })
  }

  function removeNote(kind: NoteKind, id: string) {
    if (!p.run) return
    void p.perform(async (signal) => {
      const query = new URLSearchParams({
        expectedRevision: String(p.run!.revision),
        requestId: createRequestId(),
      }).toString()
      const saved = await api<Run>(
        `${runPath}/${kind}/${encodeURIComponent(id)}?${query}`,
        undefined,
        p.onUnauthorized,
        'DELETE',
        { apiBaseUrl: p.safeApiBaseUrl, signal },
      )
      if (!p.mountedRef.current || signal.aborted || p.context?.signal?.aborted) return
      p.setRun(saved)
      if (editingNote && editingNote.kind === kind && editingNote.id === id) setEditingNote(null)
      p.dispatch(setNotice(kind === 'decisions' ? 'Решение удалено.' : 'Открытый вопрос удалён.'))
      if (kind === 'questions') p.context?.onChanged?.('question')
    })
  }

  return {
    addingNote,
    setAddingNote,
    newNoteText,
    setNewNoteText,
    newNoteSegmentId,
    setNewNoteSegmentId,
    editingNote,
    setEditingNote,
    createNote,
    saveEditedNote,
    removeNote,
  }
}
