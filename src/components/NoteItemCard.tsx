import type { Dispatch, SetStateAction } from 'react'
import { Button, TextArea } from '@replica/ui'
import type { EditingNoteState, NoteKind, ProtocolContext, SidebarNoteItem } from '../model/types'
import { InlineFormActions, NoteActions, SidebarNoteCard } from '../styled'
import { SourceSegmentsDrawer } from './SourceSegmentsDrawer'

type NoteItemCardProps = {
  kind: NoteKind
  itemId: string
  item: SidebarNoteItem
  meetingId: string
  segText?: string
  highlighted: boolean
  canEdit: boolean
  busy: boolean
  editingNote: EditingNoteState | null
  setEditingNote: Dispatch<SetStateAction<EditingNoteState | null>>
  onSaveEditedNote: () => void
  onRemoveNote: (kind: NoteKind, id: string) => void
  navigate?: ProtocolContext['navigate']
}

export function NoteItemCard(props: NoteItemCardProps) {
  const { kind, itemId, item, meetingId, segText, highlighted, canEdit, busy, editingNote } = props
  const isEditing = editingNote?.kind === kind && editingNote.id === itemId

  return (
    <SidebarNoteCard className="protocol-note">
      {isEditing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            props.onSaveEditedNote()
          }}
        >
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
            <Button type="submit" variant="primary" size="sm" loading={busy}>
              Сохранить
            </Button>
            <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => props.setEditingNote(null)}>
              Отмена
            </Button>
          </InlineFormActions>
        </form>
      ) : (
        <>
          <p>{item.text}</p>
          {item.segmentId && segText && (
            <SourceSegmentsDrawer
              quote={segText}
              segmentId={item.segmentId}
              meetingId={meetingId}
              highlighted={highlighted}
              jumpLabel="К цитате ↗"
              navigate={props.navigate}
            />
          )}
          {canEdit && (
            <NoteActions>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => props.setEditingNote({ kind, id: itemId, text: item.text, segmentId: item.segmentId || '' })}
              >
                Изменить
              </Button>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => props.onRemoveNote(kind, itemId)}>
                Удалить
              </Button>
            </NoteActions>
          )}
        </>
      )}
    </SidebarNoteCard>
  )
}
