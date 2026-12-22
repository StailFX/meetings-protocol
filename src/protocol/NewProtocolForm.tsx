import { Button, ProgressBar, TextArea, TextField, type ComboboxOption } from '@replica/ui'
import { FlagNoticeBanner, ProgressBox } from '../styles/banners.styles'
import { FormPanel } from '../styles/form.styles'
import { describeRunProgress } from './progressFormatters'
import { StartMetadataFields } from './StartMetadataFields'
import type { LiveProgressState, ProtocolContext } from './types'

type NewProtocolFormProps = {
  context?: ProtocolContext
  busy: boolean
  waiting: boolean
  liveProgress: LiveProgressState
  isAiParseEnabled: boolean
  effectiveMode: 'live' | 'manual'
  meetingTitle: string
  text: string
  participants: string[]
  meetingDate: string
  zone: string
  zones: ComboboxOption[]
  fieldErrors: Record<string, string>
  missing: string
  onMeetingTitleChange: (value: string) => void
  onTextChange: (value: string) => void
  onMeetingDateChange: (value: string) => void
  onZoneChange: (value: string) => void
  onParticipantsChange: (value: string[]) => void
  onModeChange: (mode: 'live' | 'manual') => void
  onHydrateZones: () => void
  onClearFieldErrors: () => void
  onSubmit: () => void
}

export function NewProtocolForm(props: NewProtocolFormProps) {
  const { busy, waiting, liveProgress, isAiParseEnabled, effectiveMode, fieldErrors, missing } = props
  const progressDisplay = describeRunProgress(liveProgress)

  return (
    <FormPanel
      noValidate
      className="protocol-start"
      onChange={props.onClearFieldErrors}
      onSubmit={(e) => {
        e.preventDefault()
        props.onSubmit()
      }}
    >
      <div className="protocol-start-head">
        <h2>Разбор расшифровки</h2>
        <p className="protocol-lead">
          Вставьте текст встречи и укажите участников. Перед публикацией вы сможете проверить поручения.
        </p>
      </div>
      {props.context?.navigate && (
        <div className="protocol-audio">
          <Button
            type="button"
            variant="primary"
            disabled={busy}
            aria-describedby="protocol-audio-hint"
            onClick={() => props.context?.navigate?.('/meetings?source=audio')}
          >
            Загрузить аудио
          </Button>
          <span id="protocol-audio-hint">
            Добавьте запись в разделе «Встречи», чтобы получить расшифровку.
          </span>
        </div>
      )}
      <TextField
        className="protocol-meeting-title"
        label="Название встречи (необязательно)"
        error={fieldErrors.meetingTitle}
        disabled={busy}
        maxLength={200}
        value={props.meetingTitle}
        placeholder="Например, планёрка по запуску"
        onValueChange={props.onMeetingTitleChange}
      />
      <TextArea
        label="Расшифровка"
        error={fieldErrors.transcript}
        disabled={busy}
        maxLength={60000}
        autosize
        minRows={5}
        maxRows={16}
        value={props.text}
        onValueChange={props.onTextChange}
        placeholder="Анна: Отправлю клиенту обновлённую смету к пятнице.&#10;Олег: Подготовлю макет баннеров, срок уточним завтра."
      />
      <StartMetadataFields
        busy={busy}
        isAiParseEnabled={isAiParseEnabled}
        effectiveMode={effectiveMode}
        meetingDate={props.meetingDate}
        zone={props.zone}
        zones={props.zones}
        participants={props.participants}
        fieldErrors={fieldErrors}
        onMeetingDateChange={props.onMeetingDateChange}
        onZoneChange={props.onZoneChange}
        onParticipantsChange={props.onParticipantsChange}
        onModeChange={props.onModeChange}
        onHydrateZones={props.onHydrateZones}
        onClearFieldErrors={props.onClearFieldErrors}
      />
      {!isAiParseEnabled && (
        <FlagNoticeBanner className="protocol-flag-notice" role="note">
          Авторазбор отключён в настройках стенда — используется разбор по репликам.
        </FlagNoticeBanner>
      )}
      {busy && effectiveMode === 'live' && (
        <ProgressBox className="protocol-progress" aria-live="polite">
          <ProgressBar label={progressDisplay.label} value={progressDisplay.value} tone="pine" />
        </ProgressBox>
      )}
      <div className="protocol-start-actions">
        <Button type="submit" variant="primary" loading={busy} disabled={busy || Boolean(missing)} aria-describedby="protocol-start-hint">
          Создать черновик
        </Button>
        <span id="protocol-start-hint" role="status">
          {busy
            ? liveProgress
              ? ''
              : waiting
                ? 'Ждём черновик от сервиса…'
                : effectiveMode === 'live'
                  ? 'GigaChat ищет поручения…'
                  : 'Разбираем реплики…'
            : missing}
        </span>
      </div>
    </FormPanel>
  )
}
