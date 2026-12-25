import { memo } from 'react'
import { Button, Checkbox } from '@replica/ui'
import type { Action, Fields, TeamAccount } from '../client/types'
import { question } from '../model/participantUtils'
import type { ProtocolContext } from '../model/types'
import { ActionCard, ClarificationHint } from '../styled'
import { ActionProposalFields } from './ActionProposalFields'
import { RelatedTaskCallout } from './RelatedTaskCallout'
import { SourceSegmentsDrawer } from './SourceSegmentsDrawer'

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
  const { action, draft, people, accounts, selected, disabled, source, conflict, today, navigate, dismiss } = props
  const related = action.relatedTask
  const openRelatedTask =
    navigate && related ? () => navigate(`/board/tasks/${encodeURIComponent(related.id)}`) : undefined
  const publishedTaskId = action.taskId
  const openPublishedTask =
    navigate && publishedTaskId ? () => navigate(`/board/tasks/${encodeURIComponent(publishedTaskId)}`) : undefined
  const fields = { ...action, ...draft }
  const published = Boolean(action.taskId)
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
        <RelatedTaskCallout related={related} onOpenTask={openRelatedTask} taskHref={props.relatedTaskHref} />
      )}
      {conflict && dirty && (
        <p className="protocol-conflict">
          Сейчас на сервере: {action.title} · {action.assignee || 'без исполнителя'} · {action.dueDate || 'без срока'}. Сверьте свои правки перед сохранением.
        </p>
      )}
      <ActionProposalFields
        action={action} draft={draft} fields={fields} people={people} accounts={accounts}
        disabled={disabled} published={published} today={today} change={props.change}
      />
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
            {!disabled && dismiss && (
              <Button type="button" variant="ghost" size="sm" onClick={() => dismiss(action)}>Не поручение</Button>
            )}
          </>
        )}
      </footer>
    </ActionCard>
  )
})
