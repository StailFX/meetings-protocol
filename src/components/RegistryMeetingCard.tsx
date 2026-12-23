import { Button } from '@replica/ui'
import { formatMeetingDate } from '../model/dateFormatters'
import type { ProtocolMeetingItem } from '../model/types'
import { InlineFormActions, RegistryCard, StatusPill } from '../styled'

export function isMeetingPublished(meeting: ProtocolMeetingItem): boolean {
  const total = meeting.actionCount ?? 0
  const published = meeting.publishedCount ?? 0
  return meeting.phase === 'published' || (total > 0 && published >= total)
}

type RegistryMeetingCardProps = {
  meeting: ProtocolMeetingItem
  onOpenMeeting: (runId: string) => void
}

export function RegistryMeetingCard({ meeting, onOpenMeeting }: RegistryMeetingCardProps) {
  const total = meeting.actionCount ?? 0
  const published = meeting.publishedCount ?? 0
  const isPublished = isMeetingPublished(meeting)

  return (
    <RegistryCard>
      <div>
        <StatusPill $tone={isPublished ? 'published' : 'review'}>
          {isPublished ? 'Опубликовано' : 'Требует проверки'}
        </StatusPill>
        <h3 style={{ marginTop: 8 }}>{meeting.title}</h3>
        <p className="protocol-lead" style={{ margin: '4px 0 0', fontSize: 13.5 }}>
          {formatMeetingDate(meeting.meetingDate)}
          {total > 0 ? ` · ${published} из ${total} на доске` : ' · без поручений'}
        </p>
      </div>
      <InlineFormActions>
        <Button type="button" variant="secondary" size="sm" onClick={() => onOpenMeeting(meeting.runId)}>
          Открыть протокол
        </Button>
      </InlineFormActions>
    </RegistryCard>
  )
}
