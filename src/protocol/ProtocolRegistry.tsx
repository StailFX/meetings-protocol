import { useMemo, useState } from 'react'
import { Button, ButtonBase, SearchField } from '@replica/ui'
import { InlineFormActions, PanelCard } from '../styles/form.styles'
import {
  FilterPills,
  RegistryCard,
  RegistryList,
  RegistrySection,
  RegistryToolbar,
  StatusPill,
} from '../styles/registry.styles'
import type { ProtocolMeetingItem, RegistryFilter } from './types'
import { formatMeetingDate } from './zoneOptions'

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
      const isPublished =
        m.phase === 'published' ||
        (typeof m.actionCount === 'number' &&
          m.actionCount > 0 &&
          (m.publishedCount ?? 0) >= m.actionCount)
      if (filter === 'published' && !isPublished) return false
      if (filter === 'review' && isPublished) return false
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
          {filtered.map((m) => {
            const total = m.actionCount ?? 0
            const published = m.publishedCount ?? 0
            const isPublished = m.phase === 'published' || (total > 0 && published >= total)
            return (
              <RegistryCard key={m.runId}>
                <div>
                  <StatusPill $tone={isPublished ? 'published' : 'review'}>
                    {isPublished ? 'Опубликовано' : 'Требует проверки'}
                  </StatusPill>
                  <h3 style={{ marginTop: 8 }}>{m.title}</h3>
                  <p className="protocol-lead" style={{ margin: '4px 0 0', fontSize: 13.5 }}>
                    {formatMeetingDate(m.meetingDate)}
                    {total > 0 ? ` · ${published} из ${total} на доске` : ' · без поручений'}
                  </p>
                </div>
                <InlineFormActions>
                  <Button type="button" variant="secondary" size="sm" onClick={() => onOpenMeeting(m.runId)}>
                    Открыть протокол
                  </Button>
                </InlineFormActions>
              </RegistryCard>
            )
          })}
        </RegistryList>
      )}
    </RegistrySection>
  )
}
