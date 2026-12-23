import { useMemo, useState } from 'react'
import { Button, ButtonBase, SearchField } from '@replica/ui'
import type { ProtocolMeetingItem, RegistryFilter } from '../model/types'
import { FilterPills, InlineFormActions, PanelCard, RegistryList, RegistrySection, RegistryToolbar } from '../styled'
import { isMeetingPublished, RegistryMeetingCard } from './RegistryMeetingCard'

type ProtocolRegistryProps = {
  meetings: readonly ProtocolMeetingItem[]
  canEdit: boolean
  onOpenMeeting: (runId: string) => void
  onNavigateMeetings?: () => void
}

export function ProtocolRegistry({
  meetings,
  canEdit,
  onOpenMeeting,
  onNavigateMeetings,
}: ProtocolRegistryProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<RegistryFilter>('all')

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('ru')
    return meetings.filter((m) => {
      const published = isMeetingPublished(m)
      if (filter === 'published' && !published) return false
      if (filter === 'review' && published) return false
      if (!q) return true
      return (m.title || '').toLocaleLowerCase('ru').includes(q)
    })
  }, [meetings, query, filter])

  return (
    <RegistrySection aria-label="Реестр протоколов">
      <RegistryToolbar>
        <FilterPills role="group" aria-label="Фильтр протоколов по статусу">
          {(
            [
              ['all', 'Все'],
              ['review', 'Требуют проверки'],
              ['published', 'Опубликованы'],
            ] as const
          ).map(([key, label]) => (
            <ButtonBase
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
            </ButtonBase>
          ))}
        </FilterPills>
        <SearchField
          label="Поиск протоколов"
          hideLabel
          placeholder="Поиск по названию встречи…"
          value={query}
          onValueChange={setQuery}
        />
      </RegistryToolbar>
      {!meetings.length ? (
        <PanelCard>
          <h2>Пока нет готовых протоколов</h2>
          <p className="protocol-lead">
            Загрузите расшифровку или запись в разделе «Встречи» — после разбора протокол появится здесь.
          </p>
          {canEdit && onNavigateMeetings && (
            <InlineFormActions>
              <Button type="button" variant="primary" onClick={onNavigateMeetings}>
                Перейти во «Встречи»
              </Button>
            </InlineFormActions>
          )}
        </PanelCard>
      ) : !filtered.length ? (
        <PanelCard>
          <p className="protocol-empty">По выбранному фильтру протоколов не найдено.</p>
        </PanelCard>
      ) : (
        <RegistryList>
          {filtered.map((meeting) => (
            <RegistryMeetingCard key={meeting.runId} meeting={meeting} onOpenMeeting={onOpenMeeting} />
          ))}
        </RegistryList>
      )}
    </RegistrySection>
  )
}
