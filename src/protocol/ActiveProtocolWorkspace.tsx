import { useState, type Dispatch, type MouseEvent, type SetStateAction } from 'react'
import { Button } from '@replica/ui'
import type { Action, Fields, Run, TeamAccount } from '../protocolApi'
import { CountBadge, ProtocolLayout, SectionHead } from '../styles/layout.styles'
import { ActionProposalCard } from './ActionProposalCard'
import { ManualActionForm } from './ManualActionForm'
import { NotesSection } from './NotesSection'
import { PublishBar } from './PublishBar'
import type { DraftMap, EditingNoteState, NewActionFormValues, NoteKind, ProtocolContext } from './types'

type ActiveProtocolWorkspaceProps = {
  run: Run
  context?: ProtocolContext
  canEdit: boolean
  busy: boolean
  board: string
  sourceId: string | null
  conflict: boolean
  activeRunToday: string
  activeActions: readonly Action[]
  dismissedActions: readonly Action[]
  readyCount: number
  selected: readonly string[]
  allReadySelected: boolean
  showPublish: boolean
  showBoard: boolean
  accounts?: TeamAccount[] | null
  drafts: DraftMap
  segmentOptions: { value: string; label: string }[]
  onChange: (action: Action, field: keyof Fields, value: string | null) => void
  onSave: (action: Action) => void
  onToggleSelect: (id: string) => void
  onDismiss?: (action: Action) => void
  onRestore: (action: Action) => void
  onAddManualAction: (values: NewActionFormValues, onDone: () => void) => void
  onToggleSelectAll: () => void
  onPublish: () => void
  onFollowBoard: (event: MouseEvent<HTMLAnchorElement>) => void
  notes: {
    addingNote: NoteKind | null
    setAddingNote: Dispatch<SetStateAction<NoteKind | null>>
    newNoteText: string
    setNewNoteText: Dispatch<SetStateAction<string>>
    newNoteSegmentId: string
    setNewNoteSegmentId: Dispatch<SetStateAction<string>>
    editingNote: EditingNoteState | null
    setEditingNote: Dispatch<SetStateAction<EditingNoteState | null>>
    createNote: (kind: NoteKind) => void
    saveEditedNote: () => void
    removeNote: (kind: NoteKind, id: string) => void
  }
}

export function ActiveProtocolWorkspace(props: ActiveProtocolWorkspaceProps) {
  const { run, canEdit, busy, board, sourceId, activeActions, dismissedActions, selected, notes } = props
  const [addingAction, setAddingAction] = useState(false)

  return (
    <ProtocolLayout className="protocol-layout">
      <section className="protocol-actions-col">
        <SectionHead className="protocol-section-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h2>Поручения</h2>
            <CountBadge className="protocol-count">{activeActions.length}</CountBadge>
          </div>
          {canEdit && (
            <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setAddingAction((v) => !v)}>
              {addingAction ? 'Скрыть форму' : '+ Добавить поручение'}
            </Button>
          )}
        </SectionHead>
        {addingAction && canEdit && (
          <ManualActionForm
            busy={busy}
            participants={run.participants}
            today={props.activeRunToday}
            segmentOptions={props.segmentOptions}
            hasSegments={run.segments.length > 0}
            onSubmit={props.onAddManualAction}
            onCancel={() => setAddingAction(false)}
          />
        )}
        {!activeActions.length && <p className="protocol-empty">Поручений не найдено.</p>}
        {activeActions.map((action) => (
          <ActionProposalCard
            key={action.id}
            action={action}
            people={run.participants}
            accounts={props.accounts}
            draft={props.drafts[action.id]}
            disabled={busy || !canEdit}
            source={Boolean(action.segmentId && sourceId === action.segmentId)}
            conflict={props.conflict}
            today={props.activeRunToday}
            selected={selected.includes(action.id)}
            change={props.onChange}
            save={props.onSave}
            select={props.onToggleSelect}
            dismiss={props.onDismiss}
            navigate={props.context?.navigate}
            meetingId={run.meetingId}
            relatedTaskHref={
              action.relatedTask ? `${board.replace(/\/$/, '')}/tasks/${encodeURIComponent(action.relatedTask.id)}` : undefined
            }
            publishedTaskHref={
              action.taskId ? `${board.replace(/\/$/, '')}/tasks/${encodeURIComponent(action.taskId)}` : undefined
            }
          />
        ))}
        <PublishBar
          showPublish={props.showPublish}
          showBoard={props.showBoard}
          canEdit={canEdit}
          busy={busy}
          readyCount={props.readyCount}
          selectedCount={selected.length}
          allReadySelected={props.allReadySelected}
          board={board}
          dismissedActions={dismissedActions}
          onToggleSelectAll={props.onToggleSelectAll}
          onPublish={props.onPublish}
          onFollowBoard={props.onFollowBoard}
          onRestoreAction={props.onRestore}
        />
      </section>
      <NotesSection
        run={run}
        canEdit={canEdit}
        busy={busy}
        sourceId={sourceId}
        segmentOptions={props.segmentOptions}
        navigate={props.context?.navigate}
        addingNote={notes.addingNote}
        setAddingNote={notes.setAddingNote}
        newNoteText={notes.newNoteText}
        setNewNoteText={notes.setNewNoteText}
        newNoteSegmentId={notes.newNoteSegmentId}
        setNewNoteSegmentId={notes.setNewNoteSegmentId}
        editingNote={notes.editingNote}
        setEditingNote={notes.setEditingNote}
        onCreateNote={notes.createNote}
        onSaveEditedNote={notes.saveEditedNote}
        onRemoveNote={notes.removeNote}
      />
    </ProtocolLayout>
  )
}
