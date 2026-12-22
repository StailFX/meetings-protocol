import {
  formatUtcOffset,
  getTimeZoneOptions,
  timeZoneOffsetMinutes,
  type ComboboxOption,
} from '@replica/ui'

export const zoneOptionsCache = new Map<string, ComboboxOption[]>()

const russianDate = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

const timeZoneLabels: Record<string, string> = {
  'Europe/Moscow': 'Москва',
  'Europe/Kaliningrad': 'Калининград',
  'Europe/Samara': 'Самара',
  'Europe/Volgograd': 'Волгоград',
  'Europe/Saratov': 'Саратов',
  'Europe/Minsk': 'Минск',
  'Asia/Yekaterinburg': 'Екатеринбург',
  'Asia/Omsk': 'Омск',
  'Asia/Novosibirsk': 'Новосибирск',
  'Asia/Krasnoyarsk': 'Красноярск',
  'Asia/Irkutsk': 'Иркутск',
  'Asia/Yakutsk': 'Якутск',
  'Asia/Vladivostok': 'Владивосток',
  'Asia/Magadan': 'Магадан',
  'Asia/Kamchatka': 'Камчатка',
  'Asia/Almaty': 'Алматы',
  'Asia/Tbilisi': 'Тбилиси',
  'Asia/Yerevan': 'Ереван',
  'Asia/Dubai': 'Дубай',
  'Europe/London': 'Лондон',
  'Europe/Berlin': 'Берлин',
  'Etc/UTC': 'UTC',
  UTC: 'UTC',
}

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

export function initialDate(): string {
  const local = new Date()
  return new Date(local.getTime() - local.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}

export function todayInZone(timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Europe/Moscow',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date())
    const year = parts.find((p) => p.type === 'year')?.value
    const month = parts.find((p) => p.type === 'month')?.value
    const day = parts.find((p) => p.type === 'day')?.value
    if (year && month && day) return `${year}-${month}-${day}`
  } catch {
    // Fallback to local wall-clock calendar date
  }
  return initialDate()
}

export function formatMeetingDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim())
  if (!match) return isoDate
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  if (Number.isNaN(date.getTime())) return isoDate
  return russianDate.format(date).replace(/\s*г\.?$/i, '')
}

export function formatTimeZone(tz: string): string {
  const trimmed = tz.trim()
  if (!trimmed) return ''
  if (timeZoneLabels[trimmed]) return timeZoneLabels[trimmed]
  if (trimmed.includes('/')) return trimmed.split('/').pop()!.replace(/_/g, ' ')
  return trimmed
}
