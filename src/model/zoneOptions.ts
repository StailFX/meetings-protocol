import {
  formatUtcOffset,
  getTimeZoneOptions,
  timeZoneOffsetMinutes,
  type ComboboxOption,
} from '@replica/ui'

export const zoneOptionsCache = new Map<string, ComboboxOption[]>()

export function formatQuickZoneOption(zone: string, meetingDate: string): ComboboxOption {
  const offset = timeZoneOffsetMinutes(zone, new Date(meetingDate + 'T12:00:00Z'))
  const off = formatUtcOffset(offset)
  const display = zone === 'Europe/Moscow' ? 'Москва' : zone.replace(/_/g, ' ')
  return {
    value: zone,
    label: `${display} (${off})`,
    keywords: [off, off.replace('−', '-'), zone.split('/').pop() ?? zone],
  }
}

export function loadCachedZoneOptions(meetingDate: string): ComboboxOption[] {
  const cached = zoneOptionsCache.get(meetingDate)
  if (cached) return cached
  const options = getTimeZoneOptions(new Date(meetingDate + 'T12:00:00Z')).map((option) =>
    option.value === 'Europe/Moscow'
      ? { ...option, label: option.label.replace('Europe/Moscow', 'Москва') }
      : option,
  )
  zoneOptionsCache.set(meetingDate, options)
  return options
}
