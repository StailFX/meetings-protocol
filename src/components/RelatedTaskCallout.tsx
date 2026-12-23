import { Button } from '@replica/ui'
import type { RelatedTask } from '../client/types'
import { formatMeetingDate } from '../model/dateFormatters'
import { taskStatusLabels } from '../model/formatters'
import { RelatedTaskBanner } from '../styled'

type RelatedTaskCalloutProps = {
  related: RelatedTask
  onOpenTask?: () => void
  taskHref?: string
}

export function RelatedTaskCallout({ related, onOpenTask, taskHref }: RelatedTaskCalloutProps) {
  const meta = [
    taskStatusLabels[related.status] || related.status,
    related.assignee,
    related.dueDate ? formatMeetingDate(related.dueDate) : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <RelatedTaskBanner className="protocol-related-task" role="note">
      <div>
        <p>
          Возможный дубль на доске: <strong>{related.title}</strong>
        </p>
        <p className="protocol-related-meta">{meta}</p>
      </div>
      {onOpenTask ? (
        <Button type="button" variant="ghost" onClick={onOpenTask}>
          Открыть задачу ↗
        </Button>
      ) : taskHref ? (
        <Button as="a" variant="ghost" href={taskHref}>
          Открыть задачу ↗
        </Button>
      ) : null}
    </RelatedTaskBanner>
  )
}
