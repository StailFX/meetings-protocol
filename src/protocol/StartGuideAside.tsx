import { Button } from '@replica/ui'
import { PanelCard } from '../styles/form.styles'
import { CountBadge, SectionHead } from '../styles/layout.styles'
import { guideSteps } from './formatters'
import type { ProtocolMeetingItem } from './types'
import { formatMeetingDate } from './zoneOptions'

type StartGuideAsideProps = {
  restoring: boolean
  pickerCount: number
  meetings: readonly ProtocolMeetingItem[]
  busy: boolean
  onOpenMeeting: (runId: string) => void
}

export function StartGuideAside({
  restoring,
  pickerCount,
  meetings,
  busy,
  onOpenMeeting,
}: StartGuideAsideProps) {
  return (
    <aside className="protocol-guide" aria-label="Справка и недавние встречи">
      {!restoring && pickerCount > 0 && (
        <PanelCard className="protocol-guide-card">
          <SectionHead className="protocol-section-head">
            <h2>Недавние встречи</h2>
            <CountBadge className="protocol-count">{meetings.length}</CountBadge>
          </SectionHead>
          <ul className="protocol-recent-list">
            {meetings.slice(0, 5).map((m) => (
              <li key={m.runId}>
                <Button
                  type="button"
                  className="protocol-recent-item"
                  disabled={busy}
                  onClick={() => onOpenMeeting(m.runId)}
                >
                  <span className="protocol-recent-title">{m.title}</span>
                  <span className="protocol-recent-meta">
                    <span>{formatMeetingDate(m.meetingDate)}</span>
                    {typeof m.actionCount === 'number' && (
                      <span className="protocol-recent-badge">
                        {typeof m.publishedCount === 'number'
                          ? `${m.publishedCount}/${m.actionCount}`
                          : m.actionCount}
                      </span>
                    )}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </PanelCard>
      )}
      <PanelCard className="protocol-guide-card">
        <SectionHead className="protocol-section-head">
          <h2>Как это работает</h2>
          <CountBadge className="protocol-count">3 шага</CountBadge>
        </SectionHead>
        <ol className="protocol-steps">
          {guideSteps.map((step) => (
            <li key={step.num}>
              <span className="protocol-step-num" aria-hidden="true">
                {step.num}
              </span>
              <div>
                <strong>{step.title}</strong>
                <p>{step.desc}</p>
              </div>
            </li>
          ))}
        </ol>
      </PanelCard>
    </aside>
  )
}
