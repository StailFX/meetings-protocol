import { Button, Select, TextArea } from '@replica/ui'
import type { Run } from '../client/types'
import type { NoteMutationsState } from '../hooks/useNoteMutations'
import type { NoteKind, ProtocolContext, SidebarNoteItem } from '../model/types'
import { CountBadge, InlineFormActions, InlineFormCard, SectionHead } from '../styled'
import { NoteItemCard } from './NoteItemCard'

type NotesSectionProps = {
  run: Run
  canEdit: boolean
  busy: boolean
  sourceId: string | null
  segmentOptions: { value: string; label: string }[]
  navigate?: ProtocolContext['navigate']
  notes: NoteMutationsState
}

export function NotesSection({ run, canEdit, busy, sourceId, segmentOptions, navigate, notes }: NotesSectionProps) {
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
                  notes.setAddingNote((prev) => (prev === group.kind ? null : group.kind))
                  notes.setNewNoteText('')
                  notes.setNewNoteSegmentId('')
                }}
              >
                + Добавить
              </Button>
            )}
          </SectionHead>
          {notes.addingNote === group.kind && canEdit && (
            <InlineFormCard
              onSubmit={(e) => {
                e.preventDefault()
                notes.createNote(group.kind)
              }}
            >
              <TextArea
                label={group.kind === 'decisions' ? 'Текст решения' : 'Текст вопроса'}
                required
                disabled={busy}
                minRows={2}
                maxRows={6}
                autosize
                value={notes.newNoteText}
                onValueChange={notes.setNewNoteText}
              />
              {run.segments.length > 0 && (
                <Select label="Реплика (необязательно)" disabled={busy} value={notes.newNoteSegmentId} onChange={notes.setNewNoteSegmentId} options={segmentOptions} />
              )}
              <InlineFormActions>
                <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!notes.newNoteText.trim()}>Сохранить</Button>
                <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => notes.setAddingNote(null)}>Отмена</Button>
              </InlineFormActions>
            </InlineFormCard>
          )}
          {!group.rows.length && <p className="protocol-empty">Нет записей.</p>}
          {group.rows.map((item, i) => {
            const itemId = item.id || `${group.kind === 'decisions' ? 'd' : 'q'}-${i}`
            const segText = item.segmentId ? run.segments.find((s) => s.id === item.segmentId)?.text : undefined
            return (
              <NoteItemCard
                key={itemId} kind={group.kind} itemId={itemId} item={item} meetingId={run.meetingId}
                segText={segText} highlighted={sourceId === item.segmentId} canEdit={canEdit} busy={busy}
                editingNote={notes.editingNote} setEditingNote={notes.setEditingNote}
                onSaveEditedNote={notes.saveEditedNote} onRemoveNote={notes.removeNote} navigate={navigate}
              />
            )
          })}
        </section>
      ))}
    </aside>
  )
}
