import { useCallback, useEffect, useMemo, useState } from 'react'
import { todayInZone } from '../model/dateFormatters'
import {
  formatQuickZoneOption,
  loadCachedZoneOptions,
  zoneOptionsCache,
} from '../model/zoneOptions'

export function useZoneOptions(params: {
  canEdit: boolean
  restoring: boolean
  hasRun: boolean
}) {
  const { canEdit, restoring, hasRun } = params
  const [zone, setZone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Moscow',
  )
  const [dateTouched, setDateTouched] = useState(false)
  const [meetingDate, setMeetingDate] = useState(() =>
    todayInZone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Moscow'),
  )
  const [zonesReadyDate, setZonesReadyDate] = useState<string | null>(() =>
    zoneOptionsCache.has(meetingDate) ? meetingDate : null,
  )

  const hydrateZones = useCallback(() => {
    if (zoneOptionsCache.has(meetingDate)) {
      if (zonesReadyDate !== meetingDate) setZonesReadyDate(meetingDate)
      return
    }
    loadCachedZoneOptions(meetingDate)
    setZonesReadyDate(meetingDate)
  }, [meetingDate, zonesReadyDate])

  useEffect(() => {
    if (restoring || hasRun || !canEdit || zoneOptionsCache.has(meetingDate)) return
    let cancelled = false
    const warm = () => {
      if (cancelled) return
      loadCachedZoneOptions(meetingDate)
      setZonesReadyDate(meetingDate)
    }
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(warm, { timeout: 600 })
      return () => {
        cancelled = true
        win.cancelIdleCallback?.(id)
      }
    }
    const timer = setTimeout(warm, 320)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [canEdit, meetingDate, restoring, hasRun])

  const zones = useMemo(() => {
    const options =
      zonesReadyDate === meetingDate && zoneOptionsCache.has(meetingDate)
        ? zoneOptionsCache.get(meetingDate)!
        : [formatQuickZoneOption(zone, meetingDate)]
    return options.some((option) => option.value === zone)
      ? options
      : [formatQuickZoneOption(zone, meetingDate), ...options]
  }, [meetingDate, zone, zonesReadyDate])

  return {
    zone,
    setZone,
    dateTouched,
    setDateTouched,
    meetingDate,
    setMeetingDate,
    zones,
    hydrateZones,
  }
}
