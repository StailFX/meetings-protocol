import { Combobox, DatePicker, Select, TagInput, type ComboboxOption } from '@replica/ui'
import { todayInZone } from '../model/dateFormatters'
import { parseParticipantTags } from '../model/participantUtils'

type StartMetadataFieldsProps = {
  busy: boolean
  isAiParseEnabled: boolean
  effectiveMode: 'live' | 'manual'
  meetingDate: string
  zone: string
  zones: ComboboxOption[]
  participants: string[]
  fieldErrors: Record<string, string>
  onMeetingDateChange: (value: string) => void
  onZoneChange: (value: string) => void
  onParticipantsChange: (value: string[]) => void
  onModeChange: (mode: 'live' | 'manual') => void
  onHydrateZones: () => void
  onClearFieldErrors: () => void
}

export function StartMetadataFields(props: StartMetadataFieldsProps) {
  const { busy, isAiParseEnabled, effectiveMode, fieldErrors } = props

  return (
    <div
      className="protocol-fields"
      onFocusCapture={props.onHydrateZones}
      onPointerDownCapture={props.onHydrateZones}
    >
      <DatePicker
        label="Дата встречи"
        error={fieldErrors.meetingDate}
        disabled={busy}
        today={todayInZone(props.zone)}
        value={props.meetingDate}
        clearable={false}
        onChange={(v) => {
          if (v) props.onMeetingDateChange(v)
          props.onClearFieldErrors()
        }}
      />
      <Combobox
        label="Часовой пояс"
        error={fieldErrors.timeZone}
        disabled={busy}
        options={props.zones}
        value={props.zone}
        onChange={(value) => {
          props.onZoneChange(value)
          props.onClearFieldErrors()
        }}
      />
      <TagInput
        label="Участники"
        error={fieldErrors.participants}
        disabled={busy}
        value={props.participants}
        onChange={(tags) => {
          props.onParticipantsChange(parseParticipantTags(tags))
          props.onClearFieldErrors()
        }}
        placeholder="Анна, Олег"
        hint="После имени нажмите Enter или запятую."
      />
      <Select
        label="Способ разбора"
        hint={
          effectiveMode === 'live'
            ? 'GigaChat получит расшифровку и найдёт поручения, решения и вопросы.'
            : 'По одной карточке на реплику. Исполнителей и сроки вы укажете сами.'
        }
        error={fieldErrors.mode}
        disabled={busy}
        value={effectiveMode}
        options={[
          ...(isAiParseEnabled ? [{ value: 'live' as const, label: 'Авторазбор' }] : []),
          { value: 'manual' as const, label: 'По репликам' },
        ]}
        onChange={(mode) => {
          props.onModeChange(mode)
          props.onClearFieldErrors()
        }}
      />
    </div>
  )
}
