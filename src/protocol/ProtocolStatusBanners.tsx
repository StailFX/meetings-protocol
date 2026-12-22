import { Button } from '@replica/ui'
import type { Run } from '../protocolApi'
import { AlertBanner, NoticeBanner } from '../styles/banners.styles'
import { HeroActions, HeroAgentMeta, HeroBanner, HeroBody, HeroMeta, HeroWave } from '../styles/hero.styles'
import { formatAgentMeta } from './progressFormatters'
import type { ProtocolContext } from './types'
import { formatMeetingDate, formatTimeZone } from './zoneOptions'

type ProtocolStatusBannersProps = {
  context?: ProtocolContext
  canEdit: boolean
  restoring: boolean
  run: Run | null
  error: string
  notice: string
  planLimitError: boolean
  onCopySummary: () => void
}

export function ProtocolStatusBanners({
  context,
  canEdit,
  restoring,
  run,
  error,
  notice,
  planLimitError,
  onCopySummary,
}: ProtocolStatusBannersProps) {
  const heroSubtitleParts = run
    ? [
        formatMeetingDate(run.meetingDate),
        formatTimeZone(run.timeZone),
        run.mode === 'live' ? 'Авторазбор' : 'По репликам',
      ].filter(Boolean)
    : []
  const agentSummary = run?.mode === 'live' ? formatAgentMeta(run.agentMeta) : null

  return (
    <>
      {run && !restoring && (
        <HeroBanner className="protocol-meeting">
          <HeroBody>
            <h2>{run.meetingTitle || 'Встреча без названия'}</h2>
            <HeroMeta className="protocol-meta">{heroSubtitleParts.join(' · ')}</HeroMeta>
            {agentSummary && (
              <HeroAgentMeta className="protocol-agent-meta">{agentSummary}</HeroAgentMeta>
            )}
            <HeroActions>
              <Button type="button" variant="secondary" size="sm" onClick={onCopySummary}>
                Скопировать протокол
              </Button>
            </HeroActions>
          </HeroBody>
          <HeroWave />
        </HeroBanner>
      )}
      {!canEdit && (
        <NoticeBanner role="note">
          Только чтение. Создавать черновики, отвечать агенту и публиковать поручения могут владелец и
          ведущий.
        </NoticeBanner>
      )}
      {error && (
        <AlertBanner role="alert" className="protocol-alert">
          <span>{error}</span>
          {planLimitError && context?.navigate && (
            <Button type="button" variant="secondary" size="sm" onClick={() => context.navigate?.('/team')}>
              Настроить тариф
            </Button>
          )}
        </AlertBanner>
      )}
      {notice && (
        <NoticeBanner role="status" className="protocol-notice">
          {notice}
        </NoticeBanner>
      )}
    </>
  )
}
