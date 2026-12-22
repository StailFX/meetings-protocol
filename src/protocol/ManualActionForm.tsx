import { useState } from 'react'
import { Button, DatePicker, Select, TextField } from '@replica/ui'
import { InlineFormActions, InlineFormCard } from '../styles/form.styles'
import type { NewActionFormValues } from './types'

type ManualActionFormProps = {
  busy: boolean
  participants: readonly string[]
  today: string
  segmentOptions: { value: string; label: string }[]
  hasSegments: boolean
  onSubmit: (values: NewActionFormValues, onDone: () => void) => void
  onCancel: () => void
}

export function ManualActionForm({
  busy,
  participants,
  today,
  segmentOptions,
  hasSegments,
  onSubmit,
  onCancel,
}: ManualActionFormProps) {
  const [title, setTitle] = useState('')
  const [assignee, setAssignee] = useState('')
  const [dueDate, setDueDate] = useState<string | null>(null)
  const [segmentId, setSegmentId] = useState('')

  const handleReset = () => {
    setTitle('')
    setAssignee('')
    setDueDate(null)
    setSegmentId('')
    onCancel()
  }

  return (
    <InlineFormCard
      aria-label="Новое поручение"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit({ title, assignee, dueDate, segmentId }, handleReset)
      }}
    >
      <TextField
        label="Формулировка поручения"
        required
        disabled={busy}
        value={title}
        placeholder="Например, согласовать смету с клиентом"
        onValueChange={setTitle}
      />
      <div className="protocol-fields">
        <Select
          label="Исполнитель"
          disabled={busy}
          value={assignee}
          onChange={setAssignee}
          options={[
            { value: '', label: 'Выбрать участника' },
            ...participants.map((p) => ({ value: p, label: p })),
          ]}
        />
        <DatePicker
          label="Срок"
          disabled={busy}
          today={today}
          value={dueDate}
          onChange={setDueDate}
          clearable
        />
      </div>
      {hasSegments && (
        <Select
          label="Привязка к реплике (необязательно)"
          disabled={busy}
          value={segmentId}
          onChange={setSegmentId}
          options={segmentOptions}
        />
      )}
      <InlineFormActions>
        <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!title.trim()}>
          Добавить
        </Button>
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={onCancel}>
          Отмена
        </Button>
      </InlineFormActions>
    </InlineFormCard>
  )
}
