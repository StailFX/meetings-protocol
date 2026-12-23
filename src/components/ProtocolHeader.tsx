import type { MouseEvent } from 'react'
import { Button, Select } from '@replica/ui'
import type { Run } from '../client/types'
import { formatMeetingDate } from '../model/dateFormatters'
import type { ProtocolContext, ProtocolMeetingItem } from '../model/types'
import { ActionBar } from '../styled'
import { ProtocolStatusBanners } from './ProtocolStatusBanners'

type ProtocolHeaderProps = {
  context?: ProtocolContext
  registryMode: boolean
  canEdit: boolean
  busy: boolean
  restoring: boolean
  restoreError: boolean
  resumeId: string | null
  run: Run | null
  selectedRunId: string | null
  pickerItems: readonly ProtocolMeetingItem[]
  board: string
  error: string
  notice: string
  planLimitError: boolean
  onFollowBoard: (event: MouseEvent<HTMLAnchorElement>) => void
  onNewMeeting: () => void
  onOpenMeeting: (nextId: string) => void
  onCopySummary: () => void
}

export function ProtocolHeader(props: ProtocolHeaderProps) {
  const { context, registryMode, canEdit, busy, restoring, restoreError, resumeId, run, selectedRunId, pickerItems, board } = props
  const hasActiveTarget = Boolean(run || (restoreError && resumeId))

  return (
    <>
      <header className="protocol-intro protocol-page-head">
        <div className="protocol-heading">
          <p className="protocol-eyebrow">Реплика / Разбор встречи</p>
          <h1>{registryMode && !run ? 'Протоколы' : 'Протокол встречи'}</h1>
          <p className="protocol-lead">
            {registryMode && !run
              ? 'Реестр разборов встреч: проверяйте поручения, решения и вопросы перед публикацией на доску.'
              : 'Проверьте поручения, решения и открытые вопросы по словам участников.'}
          </p>
        </div>
        <ActionBar className="protocol-nav" aria-label="Разделы">
          {!context?.embedded && (
            <Button as="a" variant="secondary" href={board} onClick={props.onFollowBoard}>
              Открыть доску
            </Button>
          )}
          {registryMode && canEdit && (
            <Button type="button" variant={run ? 'secondary' : 'primary'} disabled={busy} onClick={() => context?.navigate?.('/meetings')}>
              + Новая встреча
            </Button>
          )}
          {registryMode && hasActiveTarget && (
            <Button type="button" variant="secondary" disabled={busy} onClick={props.onNewMeeting}>
              Все протоколы
            </Button>
          )}
          {!registryMode && canEdit && hasActiveTarget && (
            <Button type="button" variant="secondary" disabled={busy} onClick={props.onNewMeeting}>
              Новая встреча
            </Button>
          )}
          {!restoring && pickerItems.length > 0 && !(registryMode && !run) && (
            <Select
              className="protocol-picker"
              label="Сохранённые встречи"
              disabled={busy}
              value={run?.runId ?? selectedRunId ?? ''}
              onChange={props.onOpenMeeting}
              options={[
                { value: '', label: registryMode ? 'Все протоколы…' : 'Новая расшифровка…' },
                ...pickerItems.map((m) => ({ value: m.runId, label: `${m.title} (${formatMeetingDate(m.meetingDate)})` })),
              ]}
            />
          )}
        </ActionBar>
      </header>
      <ProtocolStatusBanners
        context={context}
        canEdit={canEdit}
        restoring={restoring}
        run={run}
        error={props.error}
        notice={props.notice}
        planLimitError={props.planLimitError}
        onCopySummary={props.onCopySummary}
      />
    </>
  )
}
