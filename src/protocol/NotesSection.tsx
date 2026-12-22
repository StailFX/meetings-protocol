import type { Dispatch, SetStateAction } from 'react'
import { Button, Select, TextArea } from '@replica/ui'
import type { Run } from '../protocolApi'
import { InlineFormActions, InlineFormCard } from '../styles/form.styles'
import { CountBadge, SectionHead } from '../styles/layout.styles'
import { NoteActions, SidebarNoteCard } from '../styles/notes.styles'
import { SourceSegmentsDrawer } from './SourceSegmentsDrawer'
import type { EditingNoteState, NoteKind, ProtocolContext, SidebarNoteItem } from './types'

type NotesSectionProps = {
  run: Run
  canEdit: boolean
  busy: boolean
  sourceId: string | null
  segmentOptions: { value: string; label: string }[]
  navigate?: ProtocolContext['navigate']
  addingNote: NoteKind | null
  setAddingNote: Dispatch<SetStateAction<NoteKind | null>>
  newNoteText: string
  setNewNoteText: Dispatch<SetStateAction<string>>
  newNoteSegmentId: string
  setNewNoteSegmentId: Dispatch<SetStateAction<string>>
  editingNote: EditingNoteState | null
  setEditingNote: Dispatch<SetStateAction<EditingNoteState | null>>
  onCreateNote: (kind: NoteKind) => void
  onSaveEditedNote: () => void
  onRemoveNote: (kind: NoteKind, id: string) => void
}

export function NotesSection(props: NotesSectionProps) {
  const { run, canEdit, busy, sourceId, segmentOptions, addingNote, editingNote } = props
  const groups: ReadonlyArray<{ kind: NoteKind; heading: string; rows: readonly SidebarNoteItem[] }> = [
    { kind: 'decisions', heading: 'Решения', rows: run.decisions },
    { kind: 'questions', heading: 'Открытые вопросы', rows: run.openQuestions },
  ]

  return (
    <aside className="protocol-sidebar">
      {groups.map((group) => (
        <section key={group.heading} className="protocol-side-group">
          <SectionHead className="protocol-section-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2>{group.heading}</h2>
              <CountBadge className="protocol-count">{group.rows.length}</CountBadge>
            </div>
            {canEdit && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  props.setAddingNote((prev) => (prev === group.kind ? null : group.kind))
                  props.setNewNoteText('')
                  props.setNewNoteSegmentId('')
                }}
              >
                + Добавить
              </Button>
            )}
          </SectionHead>
          {addingNote === group.kind && canEdit && (
            <InlineFormCard
              onSubmit={(e) => {
                e.preventDefault()
                props.onCreateNote(group.kind)
              }}
            >
              <TextArea
                label={group.kind === 'decisions' ? 'Текст решения' : 'Текст вопроса'}
                required
                disabled={busy}
                minRows={2}
                maxRows={6}
                autosize
                value={props.newNoteText}
                onValueChange={props.setNewNoteText}
              />
              {run.segments.length > 0 && (
                <Select label="Реплика (необязательно)" disabled={busy} value={props.newNoteSegmentId} onChange={props.setNewNoteSegmentId} options={segmentOptions} />
              )}
              <InlineFormActions>
                <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!props.newNoteText.trim()}>Сохранить</Button>
                <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => props.setAddingNote(null)}>Отмена</Button>
              </InlineFormActions>
            </InlineFormCard>
          )}
          {!group.rows.length && <p className="protocol-empty">Нет записей.</p>}
          {group.rows.map((item, i) => {
            const itemId = item.id || `${group.kind === 'decisions' ? 'd' : 'q'}-${i}`
            const isEditing = editingNote?.kind === group.kind && editingNote.id === itemId
            const segText = item.segmentId ? run.segments.find((s) => s.id === item.segmentId)?.text : undefined
            return (
              <SidebarNoteCard className="protocol-note" key={itemId}>
                {isEditing ? (
                  <form onSubmit={(e) => { e.preventDefault(); props.onSaveEditedNote() }}>
                    <TextArea
                      label="Текст записи"
                      required
                      disabled={busy}
                      minRows={2}
                      maxRows={6}
                      autosize
                      value={editingNote.text}
                      onValueChange={(value) => props.setEditingNote((cur) => (cur ? { ...cur, text: value } : cur))}
                    />
                    <InlineFormActions style={{ marginTop: 8 }}>
                      <Button type="submit" variant="primary" size="sm" loading={busy}>Сохранить</Button>
                      <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => props.setEditingNote(null)}>Отмена</Button>
                    </InlineFormActions>
                  </form>
                ) : (
                  <>
                    <p>{item.text}</p>
                    {item.segmentId && segText && (
                      <SourceSegmentsDrawer quote={segText} segmentId={item.segmentId} meetingId={run.meetingId} highlighted={sourceId === item.segmentId} jumpLabel="К цитате ↗" navigate={props.navigate} />
                    )}
                    {canEdit && (
                      <NoteActions>
                        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => props.setEditingNote({ kind: group.kind, id: itemId, text: item.text, segmentId: item.segmentId || '' })}>Изменить</Button>
                        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => props.onRemoveNote(group.kind, itemId)}>Удалить</Button>
                      </NoteActions>
                    )}
                  </>
                )}
              </SidebarNoteCard>
            )
          })}
        </section>
      ))}
    </aside>
  )
}
