import { useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { api, createRequestId, type Run } from '../protocolApi'
import type { EditingNoteState, NoteKind, PerformTask, ProtocolContext } from '../model/types'
import { setError, setNotice, type AppDispatch } from '../store'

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

  const submitNote = (
    path: string,
    method: 'POST' | 'PATCH' | 'DELETE',
    body: Record<string, unknown> | undefined,
    kind: NoteKind,
    notice: string,
    onApplied?: () => void,
  ) => {
    void p.perform(async (signal) => {
      const saved = await api<Run>(path, body, p.onUnauthorized, method, {
        apiBaseUrl: p.safeApiBaseUrl,
        signal,
      })
      if (!p.mountedRef.current || signal.aborted || p.context?.signal?.aborted) return
      p.setRun(saved)
      onApplied?.()
      p.dispatch(setNotice(notice))
      if (kind === 'questions') p.context?.onChanged?.('question')
    })
  }

  function createNote(kind: NoteKind) {
    if (!p.run) return
    const value = newNoteText.trim()
    if (!value) {
      p.dispatch(setError(kind === 'decisions' ? 'Введите текст решения.' : 'Введите текст открытого вопроса.'))
      return
    }
    const body = {
      expectedRevision: p.run.revision,
      requestId: createRequestId(),
      text: value,
      ...(newNoteSegmentId ? { segmentId: newNoteSegmentId } : {}),
    }
    const notice = kind === 'decisions' ? 'Решение добавлено.' : 'Открытый вопрос добавлен.'
    submitNote(`${runPath}/${kind}`, 'POST', body, kind, notice, () => {
      setAddingNote(null)
      setNewNoteText('')
      setNewNoteSegmentId('')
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
    const body = { expectedRevision: p.run.revision, requestId: createRequestId(), text: value, segmentId }
    const notice = kind === 'decisions' ? 'Решение обновлено.' : 'Открытый вопрос обновлён.'
    submitNote(`${runPath}/${kind}/${encodeURIComponent(id)}`, 'PATCH', body, kind, notice, () => setEditingNote(null))
  }

  function removeNote(kind: NoteKind, id: string) {
    if (!p.run) return
    const query = new URLSearchParams({
      expectedRevision: String(p.run.revision),
      requestId: createRequestId(),
    }).toString()
    const notice = kind === 'decisions' ? 'Решение удалено.' : 'Открытый вопрос удалён.'
    submitNote(`${runPath}/${kind}/${encodeURIComponent(id)}?${query}`, 'DELETE', undefined, kind, notice, () => {
      if (editingNote && editingNote.kind === kind && editingNote.id === id) setEditingNote(null)
    })
  }

  return {
    addingNote, setAddingNote, newNoteText, setNewNoteText, newNoteSegmentId, setNewNoteSegmentId,
    editingNote, setEditingNote, createNote, saveEditedNote, removeNote,
  }
}

export type NoteMutationsState = ReturnType<typeof useNoteMutations>
