import { memo } from 'react'
import { Button, Checkbox, DatePicker, Select, TextField } from '@replica/ui'
import type { Action, Fields, TeamAccount } from '../protocolApi'
import { ActionCard, ClarificationHint, RelatedTaskBanner } from '../styles/cards.styles'
import { taskStatusLabels } from './formatters'
import { matchName, normalizeName, question, resolveAccountBinding } from './participantUtils'
import { SourceSegmentsDrawer } from './SourceSegmentsDrawer'
import type { ProtocolContext } from './types'
import { formatMeetingDate } from './zoneOptions'

type ActionProposalCardProps = {
  action: Action
  draft?: Partial<Fields>
  people: string[]
  accounts?: TeamAccount[] | null
  selected: boolean
  disabled: boolean
  source: boolean
  conflict: boolean
  today: string
  change: (action: Action, field: keyof Fields, value: string | null) => void
  save: (action: Action) => void
  select: (id: string) => void
  dismiss?: (action: Action) => void
  navigate?: ProtocolContext['navigate']
  meetingId: string
  relatedTaskHref?: string
  publishedTaskHref?: string
}

export const ActionProposalCard = memo(function ActionProposalCard(props: ActionProposalCardProps) {
  const { action, draft, people, accounts, selected, disabled, source, conflict, today, navigate } = props
  const related = action.relatedTask
  const openRelatedTask = navigate && related ? () => navigate(`/board/tasks/${encodeURIComponent(related.id)}`) : undefined
  const openPublishedTask = navigate && action.taskId ? () => navigate(`/board/tasks/${encodeURIComponent(action.taskId!)}`) : undefined
  const fields = { ...action, ...draft }
  const published = Boolean(action.taskId)
  const { linked, needsAccount, eligibleAccounts } = resolveAccountBinding(fields, published, accounts)
  const dirty = Boolean(draft && Object.keys(draft).length)
  const missing = question(fields)
  const tone = published ? 'published' : dirty ? 'dirty' : missing ? 'clarify' : 'ready'
  const status = published
    ? 'Опубликовано'
    : dirty
      ? 'Есть несохранённые правки'
      : missing
        ? 'Требует уточнения'
        : 'Готово к публикации'
  const origin = (key: keyof Fields) =>
    !fields[key]
      ? 'Нужно уточнить'
      : draft?.[key] !== undefined || action.origins?.[key] === 'manual'
        ? 'Введено редактором'
        : 'Из реплики'

  return (
    <ActionCard aria-label={action.title} data-source={source || undefined} data-published={published || undefined}>
      <header>
        <h3>{action.title}</h3>
        <span className="protocol-state" data-ready={published || (!dirty && !missing)} data-tone={tone} role="status">
          {status}
        </span>
      </header>
      {missing && <p className="protocol-question">{missing}</p>}
      {!published && missing && action.clarificationHint && (
        <ClarificationHint className="protocol-clarification-hint">{action.clarificationHint}</ClarificationHint>
      )}
      {!published && related && (
        <RelatedTaskBanner className="protocol-related-task" role="note">
          <div>
            <p>Возможный дубль на доске: <strong>{related.title}</strong></p>
            <p className="protocol-related-meta">
              {[taskStatusLabels[related.status] || related.status, related.assignee, related.dueDate ? formatMeetingDate(related.dueDate) : null].filter(Boolean).join(' · ')}
            </p>
          </div>
          {openRelatedTask ? (
            <Button type="button" variant="ghost" onClick={openRelatedTask}>Открыть задачу ↗</Button>
          ) : props.relatedTaskHref ? (
            <Button as="a" variant="ghost" href={props.relatedTaskHref}>Открыть задачу ↗</Button>
          ) : null}
        </RelatedTaskBanner>
      )}
      {conflict && dirty && (
        <p className="protocol-conflict">
          Сейчас на сервере: {action.title} · {action.assignee || 'без исполнителя'} · {action.dueDate || 'без срока'}. Сверьте свои правки перед сохранением.
        </p>
      )}
      <fieldset aria-label="Детали поручения" className="protocol-fields" disabled={disabled || published}>
        <TextField className="protocol-title" label="Формулировка" hint={origin('title')} disabled={disabled || published} value={fields.title} onValueChange={(v) => props.change(action, 'title', v)} />
        <Select
          label="Исполнитель"
          hint={origin('assignee')}
          disabled={disabled || published}
          value={matchName(fields.assignee, people) ?? fields.assignee ?? ''}
          onChange={(v) => props.change(action, 'assignee', v || null)}
          options={[{ value: '', label: 'Выбрать участника' }, ...people.map((value) => ({ value, label: value }))]}
        />
        <DatePicker label="Срок" hint={origin('dueDate')} disabled={disabled || published} today={today} value={fields.dueDate} onChange={(v) => props.change(action, 'dueDate', v)} clearable />
        {needsAccount && (eligibleAccounts.length > 0 ? (
          <Select
            className="protocol-title"
            label="Аккаунт в команде"
            disabled={disabled || published}
            value={linked && linked.role !== 'viewer' ? linked.id : ''}
            hint={linked && linked.role !== 'viewer' ? 'Поручение получит этот участник.' : 'Без привязки исполнитель не сможет принять поручение.'}
            options={eligibleAccounts.map((m) => ({
              value: m.id,
              label: accounts?.some((other) => other.id !== m.id && normalizeName(other.name) === normalizeName(m.name)) ? `${m.name} · ${m.id.slice(-6)}` : m.name,
            }))}
            placeholder="Выберите аккаунт"
            onChange={(id) => props.change(action, 'assigneeUserId', id)}
          />
        ) : <p className="protocol-question protocol-title">Не удалось сопоставить исполнителя. Проверьте назначение на доске.</p>)}
      </fieldset>
      {(action.quote || action.segmentId) && (
        <SourceSegmentsDrawer quote={action.quote} segmentId={action.segmentId} meetingId={props.meetingId} highlighted={source} jumpLabel="Открыть в транскрипте ↗" navigate={navigate} />
      )}
      <footer>
        {published ? (
          openPublishedTask ? (
            <Button type="button" variant="secondary" size="sm" onClick={openPublishedTask}>Открыть на доске ↗</Button>
          ) : props.publishedTaskHref ? (
            <Button as="a" variant="secondary" size="sm" href={props.publishedTaskHref}>Открыть на доске ↗</Button>
          ) : null
        ) : (
          <>
            <Button type="button" variant="secondary" disabled={disabled || !dirty || !fields.title.trim()} onClick={() => props.save(action)}>Сохранить правки</Button>
            <Checkbox label="Выбрать к публикации" checked={selected} onChange={() => props.select(action.id)} disabled={disabled || Boolean(missing)} />
            {!disabled && props.dismiss && (
              <Button type="button" variant="ghost" size="sm" onClick={() => props.dismiss!(action)}>Не поручение</Button>
            )}
          </>
        )}
      </footer>
    </ActionCard>
  )
})
