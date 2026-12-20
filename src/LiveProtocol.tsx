import {
  Button,
  ButtonBase,
  Checkbox,
  Combobox,
  DatePicker,
  ConfirmDialog,
  Disclosure,
  ProgressBar,
  SearchField,
  Select,
  TagInput,
  TextArea,
  TextField,
  formatUtcOffset,
  getTimeZoneOptions,
  timeZoneOffsetMinutes,
  type ComboboxOption,
} from '@replica/ui'
import { memo, useCallback, useContext, useMemo, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { Provider, ReactReduxContext, useDispatch, useSelector } from 'react-redux'
import { activeRunKey, api, ApiError, listTeamAccounts, type DecisionItem, type OpenQuestionItem, type TeamAccount, protocolCommands, setApiBaseUrl } from './protocolApi'
import type { Action, Fields, Run, RunProgressEvent } from './protocolApi'
import {
  apiModeToProvider,
  clearFeedback,
  createProtocolStore,
  providerToApiMode,
  selectAiParseEnabled,
  selectBusy,
  selectError,
  selectNotice,
  selectProvider,
  selectRuns,
  selectSelectedRunId,
  setAiParseEnabled,
  setBusy,
  setError,
  setNotice,
  setProvider,
  type ProtocolProvider,
  setRuns,
  setSelectedRunId,
  type AppDispatch,
  type ProtocolMeetingItem,
} from './store'
import {
  ActionBar,
  ActionCard,
  AlertBanner,
  ClarificationHint,
  CountBadge,
  DismissedRow,
  DismissedSection,
  FilterPills,
  FlagNoticeBanner,
  FormPanel,
  HeroActions,
  HeroAgentMeta,
  HeroBanner,
  HeroBody,
  HeroMeta,
  HeroWave,
  InlineFormActions,
  InlineFormCard,
  NoteActions,
  NoticeBanner,
  PanelCard,
  ProgressBox,
  ProtocolLayout,
  ProtocolPage,
  ProtocolSkeleton,
  ProtocolSurface,
  PublishBar,
  QuoteBox,
  RegistryCard,
  RegistryList,
  RegistrySection,
  RegistryToolbar,
  RelatedTaskBanner,
  SectionHead,
  SidebarNoteCard,
  StartGrid,
  StatusPill,
} from './styled'

export type { ProtocolMeetingItem }

export type ProtocolContext = {
  auth?: {
    mode?: 'team' | 'legacy'
    role: 'owner' | 'lead' | 'member' | 'viewer'
    user?: { id: string } | null
    team?: { id: string }
    permissions?: readonly string[]
  } | null
  onUnauthorized?: () => void
  basePath?: string
  route?: string
  embedded?: boolean
  registryOnly?: boolean
  apiBaseUrl?: string
  flags?: {
    auth?: boolean
    aiParse?: boolean
  }
  appConfig?: { defaultProvider?: ProtocolProvider }
  navigate?: (path: string) => void
  onChanged?: (entity: 'run' | 'task' | 'question') => void
  services?: {
    listMeetings?: () => Promise<readonly ProtocolMeetingItem[]>
  }
}

export type LiveProtocolProps = {
  boardUrl?: string
  aiParseEnabled?: boolean
  context?: ProtocolContext
}

const zoneOptionsCache = new Map<string, ComboboxOption[]>()

function formatQuickZoneOption(zone: string, meetingDate: string): ComboboxOption {
  const offset = timeZoneOffsetMinutes(zone, new Date(meetingDate + 'T12:00:00Z'))
  const off = formatUtcOffset(offset)
  const display = zone === 'Europe/Moscow' ? 'Москва' : zone.replace(/_/g, ' ')
  return {
    value: zone,
    label: `${display} (${off})`,
    keywords: [off, off.replace('−', '-'), zone.split('/').pop() ?? zone],
  }
}

function loadCachedZoneOptions(meetingDate: string): ComboboxOption[] {
  const cached = zoneOptionsCache.get(meetingDate)
  if (cached) return cached
  const options = getTimeZoneOptions(new Date(meetingDate + 'T12:00:00Z')).map((option) =>
    option.value === 'Europe/Moscow' ? { ...option, label: option.label.replace('Europe/Moscow', 'Москва') } : option,
  )
  zoneOptionsCache.set(meetingDate, options)
  return options
}

const initialDate = () => {
  const local = new Date()
  return new Date(local.getTime() - local.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}

function todayInZone(timeZone: string): string {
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

function formatProtocolForClipboard(run: Run): string {
  const lines: string[] = []
  const title = run.meetingTitle || 'Протокол встречи'
  lines.push(`${title} (${formatMeetingDate(run.meetingDate)})`)
  const active = run.actions.filter((a) => !a.dismissed)
  if (active.length) {
    lines.push('', 'Поручения:')
    for (const a of active) {
      const meta = [a.assignee, a.dueDate ? `до ${formatMeetingDate(a.dueDate)}` : null].filter(Boolean).join(', ')
      lines.push(`- ${a.title}${meta ? ` (${meta})` : ''}`)
    }
  }
  if (run.decisions.length) {
    lines.push('', 'Решения:')
    for (const d of run.decisions) lines.push(`- ${d.text}`)
  }
  if (run.openQuestions.length) {
    lines.push('', 'Открытые вопросы:')
    for (const q of run.openQuestions) lines.push(`- ${q.text}`)
  }
  return lines.join('\n')
}

function newId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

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

const guideSteps = [
  {
    num: '01',
    title: 'Вставьте расшифровку',
    desc: 'Скопируйте текст встречи и перечислите участников через запятую.',
  },
  {
    num: '02',
    title: 'Уточните детали',
    desc: 'Сверьте формулировки, исполнителей и сроки с исходными репликами.',
  },
  {
    num: '03',
    title: 'Опубликуйте на доску',
    desc: 'Отметьте готовые поручения — они сразу попадут в командную доску.',
  },
] as const

function formatMeetingDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim())
  if (!match) return isoDate
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  if (Number.isNaN(date.getTime())) return isoDate
  return russianDate.format(date).replace(/\s*г\.?$/i, '')
}

function formatTimeZone(tz: string): string {
  const trimmed = tz.trim()
  if (!trimmed) return ''
  if (timeZoneLabels[trimmed]) return timeZoneLabels[trimmed]
  if (trimmed.includes('/')) return trimmed.split('/').pop()!.replace(/_/g, ' ')
  return trimmed
}

function routeRunId(route?: string) {
  const match = route?.split(/[?#]/, 1)[0]?.match(/^\/protocols\/([^/?#]+)\/?$/)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

function startParams(route?: string, registryMode = false) {
  const url = new URL(window.location.href)
  const explicit = routeRunId(route) || url.searchParams.get('runId')
  return {
    runId: explicit || (registryMode ? null : localStorage.getItem(activeRunKey)),
    segmentId: url.searchParams.get('segmentId'),
  }
}

function remember(runId: string | null, embedded?: boolean) {
  if (runId) {
    localStorage.setItem(activeRunKey, runId)
  } else {
    localStorage.removeItem(activeRunKey)
  }
  if (embedded) return
  const url = new URL(window.location.href)
  if (runId) {
    url.searchParams.set('runId', runId)
  } else {
    url.searchParams.delete('runId')
    url.searchParams.delete('segmentId')
  }
  window.history.replaceState(window.history.state, '', url)
}

function message(error: unknown, creating = false) {
  if (error instanceof ApiError) {
    if (error.status === 402 || error.code === 'plan_limit_exceeded')
      return error.userMessage && error.userMessage !== 'Сервис временно недоступен. Повторите позже.'
        ? error.userMessage
        : 'Лимит авторазборов тарифа исчерпан. Переключите команду на тариф Team в разделе «Команда».'
    if ((creating || error.code?.startsWith('provider_')) && (error.status === 429 || error.status === 503))
      return 'GigaChat сейчас недоступен. Повторите или выберите разбор без модели.'
    if (creating) return error.userMessage
    return [error.userMessage, ...Object.values(error.fields ?? {})].join(' ')
  }
  return error instanceof Error ? error.message : 'Не удалось выполнить запрос.'
}

const taskStatusLabels: Record<string, string> = {
  todo: 'К выполнению',
  in_progress: 'В работе',
  blocked: 'Заблокировано',
  done: 'Готово',
}

function formatAgentMeta(meta?: Run['agentMeta']): string | null {
  if (!meta) return null
  const parts = ['Цитаты проверены по расшифровке']
  if (meta.chunks > 1) parts.push(`фрагментов: ${meta.chunks}`)
  if (meta.repairs > 0) parts.push(`автоисправлений: ${meta.repairs}`)
  if (meta.relatedMatches > 0) parts.push(`похожих на доске: ${meta.relatedMatches}`)
  return parts.join(' · ')
}

function describeRunProgress(progress: { event: RunProgressEvent; completed: number } | null): {
  label: string
  value?: number
} {
  if (!progress) {
    return { label: 'Готовим разбор расшифровки…' }
  }
  const { event, completed } = progress
  const chunkPercent = (total: number, done: number) =>
    Math.min(85, Math.max(20, Math.round(20 + (65 * done) / Math.max(1, total))))

  switch (event.stage) {
    case 'plan':
      return {
        label:
          event.chunks > 1
            ? `Подготовлено фрагментов: ${event.chunks}…`
            : 'Готовим расшифровку к разбору…',
        value: 15,
      }
    case 'chunk_start':
      return {
        label:
          event.total > 1
            ? `Разбираем фрагмент ${event.chunk} из ${event.total}…`
            : 'Ищем поручения, решения и вопросы…',
        value: chunkPercent(event.total, completed),
      }
    case 'chunk_repair':
      return {
        label:
          event.total > 1
            ? `Уточняем привязку цитат (фрагмент ${event.chunk} из ${event.total})…`
            : 'Уточняем привязку цитат…',
        value: Math.max(25, chunkPercent(event.total, completed)),
      }
    case 'chunk_done':
      return {
        label:
          event.total > 1
            ? `Готово фрагментов: ${event.completed} из ${event.total}…`
            : 'Разбор фрагмента завершён…',
        value: chunkPercent(event.total, event.completed),
      }
    case 'finalize':
      return {
        label: 'Сверяем поручения с доской команды…',
        value: 90,
      }
    case 'manual':
      return {
        label: 'Разбираем реплики…',
        value: 50,
      }
  }
}

function question(fields: Fields) {
  if (!fields.title.trim()) return 'Как сформулировать поручение?'
  if (!fields.assignee && !fields.dueDate) return 'Кто возьмёт это поручение и к какому сроку?'
  if (!fields.assignee) return 'Кто возьмёт это поручение?'
  if (!fields.dueDate) return 'К какому сроку нужно выполнить поручение?'
  return null
}

function normalizeName(name: string | null | undefined) {
  return typeof name === 'string' ? name.trim().toLocaleLowerCase('ru') : ''
}

function dedupeNames(names: readonly string[]) {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of names) {
    const trimmed = raw.trim()
    const key = normalizeName(trimmed)
    if (trimmed && !seen.has(key)) {
      seen.add(key)
      result.push(trimmed)
    }
  }
  return result
}

function matchName(name: string | null | undefined, people: readonly string[]) {
  const key = normalizeName(name)
  if (!key) return null
  return people.find((person) => normalizeName(person) === key) ?? null
}

type Drafts = Record<string, Partial<Fields>>

const Row = memo(function Row({
  action,
  draft,
  people,
  accounts,
  selected,
  disabled,
  source,
  conflict,
  today,
  change,
  save,
  select,
  dismiss,
  navigate,
  meetingId,
  relatedTaskHref,
  publishedTaskHref,
}: {
  action: Action
  draft?: Partial<Fields>
  people: string[]
  accounts?: TeamAccount[] | null
  selected: boolean
  disabled: boolean
  source: boolean
  conflict: boolean
  today: string
  change: (action: Action, field: keyof Fields, value: string | null) => void
  save: (action: Action) => void
  select: (id: string) => void
  dismiss?: (action: Action) => void
  navigate?: ProtocolContext['navigate']
  meetingId: string
  relatedTaskHref?: string
  publishedTaskHref?: string
}) {
  const openSource = navigate && action.segmentId ? (() => navigate(
    `/sources/${encodeURIComponent(meetingId)}/segments/${encodeURIComponent(action.segmentId)}`,
  )) : undefined
  const related = action.relatedTask
  const openRelatedTask = navigate && related && (() => navigate(`/board/tasks/${encodeURIComponent(related.id)}`))
  const openPublishedTask = navigate && action.taskId ? (() => navigate(`/board/tasks/${encodeURIComponent(action.taskId!)}`)) : undefined
  const fields = { ...action, ...draft }
  const published = Boolean(action.taskId)
  const matches = accounts?.filter(m => normalizeName(m.name) === normalizeName(fields.assignee))
  const linked = fields.assigneeUserId
    ? accounts?.find(m => m.id === fields.assigneeUserId)
    : matches?.length === 1 ? matches[0] : undefined
  const needsAccount = fields.assignee && !published && accounts !== undefined &&
    (!linked || linked.role === 'viewer' || normalizeName(linked.name) !== normalizeName(fields.assignee) || Boolean(fields.assigneeUserId))
  const dirty = Boolean(draft && Object.keys(draft).length)
  const missing = question(fields)
  const tone = published ? 'published' : dirty ? 'dirty' : missing ? 'clarify' : 'ready'
  const status = published
    ? 'Опубликовано'
    : dirty
      ? 'Есть несохранённые правки'
      : missing
        ? 'Требует уточнения'
        : 'Готово к публикации'
  const origin = (key: keyof Fields) =>
    !fields[key]
      ? 'Нужно уточнить'
      : draft?.[key] !== undefined || action.origins?.[key] === 'manual'
        ? 'Введено редактором'
        : 'Из реплики'
  return (
    <ActionCard
      aria-label={action.title}
      data-source={source || undefined}
      data-published={published || undefined}
    >
      <header>
        <h3>{action.title}</h3>
        <span
          className="protocol-state"
          data-ready={published || (!dirty && !missing)}
          data-tone={tone}
          role="status"
        >
          {status}
        </span>
      </header>
      {missing && <p className="protocol-question">{missing}</p>}
      {!published && missing && action.clarificationHint && (
        <ClarificationHint className="protocol-clarification-hint">{action.clarificationHint}</ClarificationHint>
      )}
      {!published && action.relatedTask && (
        <RelatedTaskBanner className="protocol-related-task" role="note">
          <div>
            <p>
              Возможный дубль на доске: <strong>{action.relatedTask.title}</strong>
            </p>
            <p className="protocol-related-meta">
              {[
                taskStatusLabels[action.relatedTask.status] || action.relatedTask.status,
                action.relatedTask.assignee,
                action.relatedTask.dueDate ? formatMeetingDate(action.relatedTask.dueDate) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          {openRelatedTask ? (
            <Button type="button" variant="ghost" onClick={openRelatedTask}>
              Открыть задачу ↗
            </Button>
          ) : relatedTaskHref ? (
            <Button as="a" variant="ghost" href={relatedTaskHref}>
              Открыть задачу ↗
            </Button>
          ) : null}
        </RelatedTaskBanner>
      )}
      {conflict && dirty && (
        <p className="protocol-conflict">
          Сейчас на сервере: {action.title} · {action.assignee || 'без исполнителя'} ·{' '}
          {action.dueDate || 'без срока'}. Сверьте свои правки перед сохранением.
        </p>
      )}
      <fieldset aria-label="Детали поручения" className="protocol-fields" disabled={disabled || published}>
        <TextField
          className="protocol-title"
          label="Формулировка"
          hint={origin('title')}
          disabled={disabled || published}
          value={fields.title}
          onValueChange={(v) => change(action, 'title', v)}
        />
        <Select
          label="Исполнитель"
          hint={origin('assignee')}
          disabled={disabled || published}
          value={matchName(fields.assignee, people) ?? fields.assignee ?? ''}
          onChange={(v) => change(action, 'assignee', v || null)}
          options={[
            { value: '', label: 'Выбрать участника' },
            ...people.map((value) => ({ value, label: value })),
          ]}
        />
        <DatePicker
          label="Срок"
          hint={origin('dueDate')}
          disabled={disabled || published}
          today={today}
          value={fields.dueDate}
          onChange={(v) => change(action, 'dueDate', v)}
          clearable
        />
        {needsAccount && (accounts?.some(m => m.role !== 'viewer') ? (
          <Select
            className="protocol-title"
            label="Аккаунт в команде"
            disabled={disabled || published}
            value={linked && linked.role !== 'viewer' ? linked.id : ''}
            hint={linked && linked.role !== 'viewer' ? 'Поручение получит этот участник.' : 'Без привязки исполнитель не сможет принять поручение.'}
            options={accounts.filter(m => m.role !== 'viewer').map(m => ({
              value: m.id,
              label: accounts.some(other => other.id !== m.id && normalizeName(other.name) === normalizeName(m.name))
                ? m.name + ' · ' + m.id.slice(-6) : m.name,
            }))}
            placeholder="Выберите аккаунт"
            onChange={id => change(action, 'assigneeUserId', id)}
          />
        ) : <p className="protocol-question protocol-title">Не удалось сопоставить исполнителя. Проверьте назначение на доске.</p>)}
      </fieldset>
      {(action.quote || action.segmentId) && (
        <div data-segment={action.segmentId || undefined}>
          <Disclosure variant="plain" summary="Исходная реплика" key={String(source)} defaultOpen={source}>
            <QuoteBox className="protocol-quote-box">
              <blockquote>{action.quote}</blockquote>
              {openSource && (
                <p className="protocol-source-jump">
                  <Button type="button" variant="ghost" onClick={openSource}>
                    Открыть в транскрипте ↗
                  </Button>
                </p>
              )}
            </QuoteBox>
          </Disclosure>
        </div>
      )}
      <footer>
        {published ? (
          openPublishedTask ? (
            <Button type="button" variant="secondary" size="sm" onClick={openPublishedTask}>
              Открыть на доске ↗
            </Button>
          ) : publishedTaskHref ? (
            <Button as="a" variant="secondary" size="sm" href={publishedTaskHref}>
              Открыть на доске ↗
            </Button>
          ) : null
        ) : (
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={disabled || !dirty || !fields.title.trim()}
              onClick={() => save(action)}
            >
              Сохранить правки
            </Button>
            <Checkbox
              label="Выбрать к публикации"
              checked={selected}
              onChange={() => select(action.id)}
              disabled={disabled || Boolean(missing)}
            />
            {!disabled && dismiss && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => dismiss(action)}
              >
                Не поручение
              </Button>
            )}
          </>
        )}
      </footer>
    </ActionCard>
  )
})

function LiveProtocolInner({ boardUrl, aiParseEnabled, context }: LiveProtocolProps) {
  const authenticated = context?.auth?.mode !== 'legacy' && Boolean(context?.flags?.auth || context?.auth)
  const role = context?.auth?.role
  const canEdit = !authenticated || role === 'owner' || role === 'lead'
  const onUnauthorized = authenticated
    ? (context?.onUnauthorized ?? (() => window.dispatchEvent(new CustomEvent('replica:unauthorized'))))
    : undefined
  const { pendingCommand, rejectedInput, replay, mutate, mutateStream } = protocolCommands(
    onUnauthorized,
    JSON.stringify([context?.auth?.team?.id, context?.auth?.user?.id]),
  )
  const dispatch = useDispatch<AppDispatch>()
  const meetings = useSelector(selectRuns)
  const selectedRunId = useSelector(selectSelectedRunId)
  const provider = useSelector(selectProvider)
  const busy = useSelector(selectBusy)
  const error = useSelector(selectError)
  const notice = useSelector(selectNotice)
  const storeAiParseEnabled = useSelector(selectAiParseEnabled)

  const propAiParseEnabled = aiParseEnabled ?? context?.flags?.aiParse
  const isAiParseEnabled = propAiParseEnabled ?? storeAiParseEnabled
  const effectiveMode: 'live' | 'manual' = isAiParseEnabled ? providerToApiMode(provider) : 'manual'

  const registryMode = Boolean(context?.embedded && context?.registryOnly)
  const [waiting, setWaiting] = useState(false)
  const [liveProgress, setLiveProgress] = useState<{ event: RunProgressEvent; completed: number } | null>(null)
  const [planLimitError, setPlanLimitError] = useState(false)
  const [params] = useState(() => startParams(context?.route, registryMode))
  const [run, setRun] = useState<Run | null>(null)
  const [registryQuery, setRegistryQuery] = useState('')
  const [registryFilter, setRegistryFilter] = useState<'all' | 'review' | 'published'>('all')
  const [addingAction, setAddingAction] = useState(false)
  const [newActionTitle, setNewActionTitle] = useState('')
  const [newActionAssignee, setNewActionAssignee] = useState('')
  const [newActionDueDate, setNewActionDueDate] = useState<string | null>(null)
  const [newActionSegmentId, setNewActionSegmentId] = useState('')
  const [addingNote, setAddingNote] = useState<'decisions' | 'questions' | null>(null)
  const [newNoteText, setNewNoteText] = useState('')
  const [newNoteSegmentId, setNewNoteSegmentId] = useState('')
  const [editingNote, setEditingNote] = useState<{ kind: 'decisions' | 'questions'; id: string; text: string; segmentId: string } | null>(null)
  const rosterKey = authenticated && canEdit && context?.auth?.user?.id && run?.actions.some(a => !a.taskId)
    ? JSON.stringify([context.apiBaseUrl, context.auth.team?.id, context.auth.user.id, run.runId]) : ''
  const [roster, setRoster] = useState<{ key: string; accounts: TeamAccount[] | null }>()
  useEffect(() => {
    if (!rosterKey || !onUnauthorized) return
    let stale = false
    listTeamAccounts(onUnauthorized).then(
      accounts => { if (!stale) setRoster({ key: rosterKey, accounts }) },
      () => { if (!stale) setRoster({ key: rosterKey, accounts: null }) },
    )
    return () => { stale = true }
  }, [rosterKey])
  useEffect(() => {
    if (!busy || run) {
      setWaiting(false)
      return
    }
    const timer = window.setTimeout(() => setWaiting(true), 5000)
    return () => window.clearTimeout(timer)
  }, [busy, run])
  const [restoring, setRestoring] = useState(true)
  const [restoreError, setRestoreError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [resumeId, setResumeId] = useState(params.runId)
  const locked = useRef(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  function clearFieldErrors() {
    if (Object.keys(fieldErrors).length) setFieldErrors({})
  }
  const [meetingTitle, setMeetingTitle] = useState('')
  const [text, setText] = useState('')
  const [participants, setParticipants] = useState<string[]>([])
  const [zone, setZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Moscow')
  const [dateTouched, setDateTouched] = useState(false)
  const [meetingDate, setMeetingDate] = useState(() => todayInZone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Moscow'))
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
    if (restoring || run || !canEdit || zoneOptionsCache.has(meetingDate)) return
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
  }, [canEdit, meetingDate, restoring, run])
  const zones = useMemo(() => {
    const options =
      zonesReadyDate === meetingDate && zoneOptionsCache.has(meetingDate)
        ? zoneOptionsCache.get(meetingDate)!
        : [formatQuickZoneOption(zone, meetingDate)]
    return options.some((option) => option.value === zone)
      ? options
      : [formatQuickZoneOption(zone, meetingDate), ...options]
  }, [meetingDate, zone, zonesReadyDate])
  const missing = !text.trim()
    ? 'Вставьте расшифровку встречи.'
    : !participants.length
      ? 'Укажите хотя бы одного участника.'
      : ''
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [drafts, setDrafts] = useState<Drafts>({})
  const [choices, setChoices] = useState<string[]>([])
  const [conflict, setConflict] = useState(false)
  const [sourceId, setSourceId] = useState(params.segmentId)
  const area = useRef<HTMLDivElement>(null)
  const runPath = '/runs/' + encodeURIComponent(run?.runId || '')
  const board = context?.embedded
    ? `${(context.basePath ?? '/').replace(/\/$/, '')}/board`
    : boardUrl ||
      (window.location.hostname.toLowerCase() === 'ift-1.brojs.ru'
        ? '/meetings-board'
        : new URL(window.location.protocol + '//' + window.location.hostname + ':5175/').href)

  if (context?.apiBaseUrl !== undefined) {
    setApiBaseUrl(context.apiBaseUrl)
  }

  useEffect(() => {
    if (typeof propAiParseEnabled === 'boolean' && propAiParseEnabled !== storeAiParseEnabled) {
      dispatch(setAiParseEnabled(propAiParseEnabled))
    }
  }, [dispatch, propAiParseEnabled, storeAiParseEnabled])

  const refreshMeetings = async (active = () => true) => {
    if (!context?.services?.listMeetings) return
    // The optional picker must not strand the editor if the host stops responding.
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      const list = await Promise.race([
        context.services.listMeetings(),
        new Promise<null>((resolve) => { timeout = setTimeout(() => resolve(null), 8000) }),
      ])
      if (list && active()) dispatch(setRuns(list))
    } catch {
      // The form and direct run links still work without the picker.
    } finally {
      clearTimeout(timeout)
    }
  }

  useLayoutEffect(() => {
    const requested = routeRunId(context?.route)
    if (requested && requested !== resumeId && requested !== run?.runId) {
      setRestoring(true)
      setResumeId(requested)
      dispatch(setSelectedRunId(requested))
    } else if (registryMode && !requested && context?.route?.split(/[?#]/, 1)[0]?.replace(/\/$/, '') === '/protocols' && (resumeId || run)) {
      setResumeId(null)
      setRun(null)
      setDrafts({})
      setChoices([])
      dispatch(setSelectedRunId(null))
    }
  }, [context?.route])

  useEffect(() => {
    let active = true
    if (context?.apiBaseUrl !== undefined) {
      setApiBaseUrl(context.apiBaseUrl)
    }
    setRestoring(true)
    setRestoreError(false)
    setFieldErrors({})
    dispatch(setError(''))
    ;(async () => {
      if (!authenticated) await api('/session')
      if (!active) return
      const picker = refreshMeetings(() => active)
      const pending = canEdit ? pendingCommand() : null
      let target = resumeId
      const saved = pending?.path === '/runs' ? pending.body : canEdit && !target ? rejectedInput() : null
      if (saved) {
        const hasTranscript = typeof saved.transcript === 'string' && saved.transcript.trim().length > 0
        if (typeof saved.transcript === 'string') setText(saved.transcript)
        if (typeof saved.meetingTitle === 'string') setMeetingTitle(saved.meetingTitle)
        if (Array.isArray(saved.participants)) setParticipants(saved.participants)
        if (typeof saved.timeZone === 'string') setZone(saved.timeZone)
        if (hasTranscript && typeof saved.meetingDate === 'string') {
          setMeetingDate(saved.meetingDate)
          setDateTouched(true)
        } else {
          setMeetingDate(todayInZone(typeof saved.timeZone === 'string' ? saved.timeZone : zone))
          setDateTouched(false)
        }
        if (saved.mode === 'manual' || saved.mode === 'live') {
          dispatch(setProvider(isAiParseEnabled ? apiModeToProvider(saved.mode) : 'deterministic'))
        }
      }
      if (pending) {
        const result = await replay(pending)
        if (!active) return
        const resumed = 'run' in result ? result.run : result
        // Honor an explicit link to another run even if an old command finishes.
        target =
          routeRunId(context?.route) || new URLSearchParams(location.search).get('runId') || resumed.runId
        remember(target, context?.embedded)
        if (context?.embedded && context.navigate && target && routeRunId(context.route) !== target) {
          context.navigate('/protocols/' + encodeURIComponent(target))
        }
      }
      const restored = target
        ? await api<Run>('/runs/' + encodeURIComponent(target), undefined, onUnauthorized)
        : null
      if (!restored) await picker
      if (active) {
        setRun(restored)
        dispatch(setSelectedRunId(restored?.runId ?? null))
      }
    })()
      .catch((err) => {
        if (active) {
          if (err instanceof ApiError && err.status === 404 && resumeId) {
            remember(null, context?.embedded)
            setResumeId(null)
            setRun(null)
            dispatch(setSelectedRunId(null))
          } else {
            setRestoreError(
              !(
                err instanceof ApiError &&
                (err.code?.startsWith('provider_') || err.status === 429) &&
                !resumeId
              ),
            )
            dispatch(setError(message(err)))
          }
        }
      })
      .finally(() => {
        if (active) setRestoring(false)
      })
    return () => {
      active = false
    }
  }, [
    resumeId,
    attempt,
    context?.apiBaseUrl,
    authenticated,
    role,
    context?.auth?.user?.id,
    context?.auth?.team?.id,
  ])

  useEffect(() => {
    if (!sourceId || !run || restoring) return
    const node = Array.from(area.current?.querySelectorAll<HTMLElement>('[data-segment]') || []).find(
      (el) => el.dataset.segment === sourceId,
    )
    node?.scrollIntoView?.({ block: 'center' })
  }, [sourceId, run?.runId, restoring])

  async function perform(task: () => Promise<void>) {
    if (!canEdit || locked.current) return
    locked.current = true
    setFieldErrors({})
    setPlanLimitError(false)
    dispatch(setBusy(true))
    dispatch(clearFeedback())
    try {
      await task()
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && run) {
        try {
          const fresh = await api<Run>(runPath, undefined, onUnauthorized)
          setRun(fresh)
          setChoices([])
          setConflict(true)
          dispatch(
            setError(
              'Протокол изменился в другой вкладке. Загружена актуальная версия. Ваши правки сохранены в форме.',
            ),
          )
        } catch (refreshError) {
          dispatch(setError(message(refreshError)))
        }
      } else {
        if (!run && err instanceof ApiError && err.fields) setFieldErrors(err.fields)
        setPlanLimitError(
          err instanceof ApiError && (err.status === 402 || err.code === 'plan_limit_exceeded'),
        )
        dispatch(setError(message(err, !run)))
      }
    } finally {
      locked.current = false
      setLiveProgress(null)
      dispatch(setBusy(false))
    }
  }

  function start() {
    if (missing) return
    void perform(async () => {
      if (!participants.length) throw new Error('Укажите хотя бы одного участника.')
      const payload: Record<string, unknown> = {
        mode: effectiveMode,
        transcript: text,
        participants,
        meetingDate,
        timeZone: zone,
      }
      if (meetingTitle.trim()) payload.meetingTitle = meetingTitle.trim()
      setLiveProgress(null)
      const value =
        effectiveMode === 'live'
          ? await mutateStream<Run>('/runs', payload, (event) => {
              setLiveProgress((previous) => ({
                event,
                completed: event.stage === 'chunk_done' ? event.completed : (previous?.completed ?? 0),
              }))
            })
          : await mutate<Run>('/runs', payload)
      remember(value.runId, context?.embedded)
      setRun(value)
      dispatch(setSelectedRunId(value.runId))
      setText('')
      setMeetingTitle('')
      setConflict(false)
      refreshMeetings()
      context?.onChanged?.('run')
      if (context?.embedded && context.navigate) {
        context.navigate('/protocols/' + encodeURIComponent(value.runId))
      }
    })
  }

  function newMeeting() {
    if (Object.keys(drafts).length) {
      setConfirmDiscard(true)
      return
    }
    startNewMeeting()
  }

  function startNewMeeting() {
    setConfirmDiscard(false)
    remember(null, context?.embedded)
    setResumeId(null)
    setRun(null)
    dispatch(setSelectedRunId(null))
    setSourceId(null)
    setDrafts({})
    setChoices([])
    setConflict(false)
    dispatch(clearFeedback())
    if (restoreError) setAttempt((i) => i + 1)
    if (context?.embedded && context.navigate) {
      context.navigate('/protocols')
    }
  }

  function openMeeting(nextId: string) {
    if (!nextId) {
      newMeeting()
      return
    }
    if (nextId === run?.runId || nextId === resumeId) return
    setRestoring(true)
    remember(nextId, context?.embedded)
    setResumeId(nextId)
    dispatch(setSelectedRunId(nextId))
    setSourceId(null)
    setDrafts({})
    setChoices([])
    if (context?.embedded && context.navigate) {
      context.navigate('/protocols/' + encodeURIComponent(nextId))
    }
  }

  const change = useCallback((action: Action, field: keyof Fields, value: string | null) => {
    setDrafts((previous) => {
      const next = { ...previous }
      const edited = { ...previous[action.id], [field]: value }
      if (action[field] === value) delete edited[field]
      if (field === 'assignee') {
        if (value !== action.assignee && action.assigneeUserId) edited.assigneeUserId = null
        else delete edited.assigneeUserId
      }
      if (Object.keys(edited).length) next[action.id] = edited
      else delete next[action.id]
      const merged = { ...action, ...edited }
      if (question(merged)) {
        setChoices((ids) => (ids.includes(action.id) ? ids.filter((id) => id !== action.id) : ids))
      }
      return next
    })
  }, [])

  const toggleRow = useCallback((id: string) => {
    setChoices(ids => ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id])
  }, [])

  // Rows share one stable event handler, reading only the latest committed draft.
  const committedSave = useRef(save)
  useLayoutEffect(() => { committedSave.current = save })
  const saveRow = useCallback((action: Action) => committedSave.current(action), [])

  const committedDismiss = useRef(dismissAction)
  useLayoutEffect(() => { committedDismiss.current = dismissAction })
  const dismissRow = useCallback((action: Action) => committedDismiss.current(action, true), [])

  function save(action: Action) {
    if (!run) return
    const { title, assignee, assigneeUserId, dueDate } = { ...action, ...drafts[action.id] }
    void perform(async () => {
      const saved = await mutate<Run>(runPath + '/answer', {
        expectedRevision: run.revision,
        actionId: action.id,
        title,
        assignee,
        ...(assigneeUserId ? { assigneeUserId } : {}),
        dueDate,
      })
      setRun(saved)
      setDrafts((current) => {
        const next = { ...current }
        delete next[action.id]
        return next
      })
      dispatch(setNotice('Правки сохранены.'))
    })
  }

  function dismissAction(action: Action, dismissed: boolean) {
    if (!run) return
    void perform(async () => {
      const saved = await api<Run>(
        `${runPath}/actions/${encodeURIComponent(action.id)}/dismiss`,
        { expectedRevision: run.revision, requestId: newId(), dismissed },
        onUnauthorized,
        'POST',
      )
      setRun(saved)
      if (dismissed) {
        setChoices((ids) => ids.filter((id) => id !== action.id))
        setDrafts((current) => {
          if (!current[action.id]) return current
          const next = { ...current }
          delete next[action.id]
          return next
        })
      }
      dispatch(setNotice(dismissed ? 'Предложение скрыто в «Отклонённые».' : 'Поручение возвращено в протокол.'))
      refreshMeetings()
    })
  }

  function createManualAction() {
    if (!run) return
    const title = newActionTitle.trim()
    if (!title) {
      dispatch(setError('Введите формулировку поручения.'))
      return
    }
    void perform(async () => {
      const saved = await api<Run>(
        `${runPath}/actions`,
        {
          expectedRevision: run.revision,
          requestId: newId(),
          title,
          assignee: newActionAssignee || null,
          dueDate: newActionDueDate || null,
          ...(newActionSegmentId ? { segmentId: newActionSegmentId } : {}),
        },
        onUnauthorized,
        'POST',
      )
      setRun(saved)
      setAddingAction(false)
      setNewActionTitle('')
      setNewActionAssignee('')
      setNewActionDueDate(null)
      setNewActionSegmentId('')
      dispatch(setNotice('Поручение добавлено в протокол.'))
      refreshMeetings()
    })
  }

  function createNote(kind: 'decisions' | 'questions') {
    if (!run) return
    const value = newNoteText.trim()
    if (!value) {
      dispatch(setError(kind === 'decisions' ? 'Введите текст решения.' : 'Введите текст открытого вопроса.'))
      return
    }
    void perform(async () => {
      const saved = await api<Run>(
        `${runPath}/${kind}`,
        {
          expectedRevision: run.revision,
          requestId: newId(),
          text: value,
          ...(newNoteSegmentId ? { segmentId: newNoteSegmentId } : {}),
        },
        onUnauthorized,
        'POST',
      )
      setRun(saved)
      setAddingNote(null)
      setNewNoteText('')
      setNewNoteSegmentId('')
      dispatch(setNotice(kind === 'decisions' ? 'Решение добавлено.' : 'Открытый вопрос добавлен.'))
      if (kind === 'questions') context?.onChanged?.('question')
    })
  }

  function saveEditedNote() {
    if (!run || !editingNote) return
    const value = editingNote.text.trim()
    if (!value) {
      dispatch(setError('Текст записи не может быть пустым.'))
      return
    }
    const { kind, id, segmentId } = editingNote
    void perform(async () => {
      const saved = await api<Run>(
        `${runPath}/${kind}/${encodeURIComponent(id)}`,
        {
          expectedRevision: run.revision,
          requestId: newId(),
          text: value,
          segmentId,
        },
        onUnauthorized,
        'PATCH',
      )
      setRun(saved)
      setEditingNote(null)
      dispatch(setNotice(kind === 'decisions' ? 'Решение обновлено.' : 'Открытый вопрос обновлён.'))
      if (kind === 'questions') context?.onChanged?.('question')
    })
  }

  function removeNote(kind: 'decisions' | 'questions', id: string) {
    if (!run) return
    void perform(async () => {
      const query = new URLSearchParams({
        expectedRevision: String(run.revision),
        requestId: newId(),
      }).toString()
      const saved = await api<Run>(
        `${runPath}/${kind}/${encodeURIComponent(id)}?${query}`,
        undefined,
        onUnauthorized,
        'DELETE',
      )
      setRun(saved)
      if (editingNote && editingNote.kind === kind && editingNote.id === id) setEditingNote(null)
      dispatch(setNotice(kind === 'decisions' ? 'Решение удалено.' : 'Открытый вопрос удалён.'))
      if (kind === 'questions') context?.onChanged?.('question')
    })
  }

  async function copyProtocolSummary() {
    if (!run) return
    const summary = formatProtocolForClipboard(run)
    try {
      await navigator.clipboard.writeText(summary)
      dispatch(setNotice('Протокол скопирован в буфер обмена.'))
    } catch {
      dispatch(setError('Не удалось скопировать протокол в буфер обмена.'))
    }
  }

  // Put the restored meeting in the picker immediately to reserve its final space.
  const pickerItems = run && context?.services?.listMeetings && !meetings.length
    ? [{ id: run.meetingId, runId: run.runId, title: run.meetingTitle || 'Встреча без названия', meetingDate: run.meetingDate, phase: run.phase }]
    : meetings
  const activeActions = useMemo(() => (run ? run.actions.filter((a) => !a.dismissed) : []), [run])
  const dismissedActions = useMemo(() => (run ? run.actions.filter((a) => a.dismissed) : []), [run])
  const readyActionIds = useMemo(
    () =>
      activeActions
        .filter((a) => !a.taskId && !question({ ...a, ...drafts[a.id] }))
        .map((a) => a.id),
    [activeActions, drafts],
  )
  const showBoard = context?.embedded && activeActions.some((action) => action.taskId)
  const showPublish = !showBoard || (canEdit && activeActions.some((action) => !action.taskId))
  const selected = choices.filter((id) => readyActionIds.includes(id))
  const allReadySelected = readyActionIds.length > 0 && readyActionIds.every((id) => selected.includes(id))

  function toggleSelectAllReady() {
    if (allReadySelected) {
      setChoices((ids) => ids.filter((id) => !readyActionIds.includes(id)))
    } else {
      setChoices(readyActionIds)
    }
  }

  function publish() {
    if (!run || !selected.length) return
    void perform(async () => {
      let currentRun = run
      // Seamlessly persist any unsaved edits on selected items before publishing.
      for (const id of selected) {
        const dirtyDraft = drafts[id]
        if (!dirtyDraft || !Object.keys(dirtyDraft).length) continue
        const action = currentRun.actions.find((a) => a.id === id)
        if (!action || action.taskId || action.dismissed) continue
        const { title, assignee, assigneeUserId, dueDate } = { ...action, ...dirtyDraft }
        currentRun = await mutate<Run>(runPath + '/answer', {
          expectedRevision: currentRun.revision,
          actionId: action.id,
          title,
          assignee,
          ...(assigneeUserId ? { assigneeUserId } : {}),
          dueDate,
        })
        setRun(currentRun)
        setDrafts((current) => {
          const next = { ...current }
          delete next[id]
          return next
        })
      }
      const result = await mutate<{ run: Run; taskIds: string[] }>(runPath + '/publish', {
        expectedRevision: currentRun.revision,
        proposalIds: selected,
      })
      setRun(result.run)
      setChoices([])
      dispatch(setNotice('Выбранные поручения опубликованы.'))
      refreshMeetings()
      context?.onChanged?.('task')
    })
  }

  function followBoard(event: MouseEvent<HTMLAnchorElement>) {
    if (!context?.navigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey)
      return
    event.preventDefault()
    context.navigate('/board')
  }

  const filteredRegistry = useMemo(() => {
    const q = registryQuery.trim().toLocaleLowerCase('ru')
    return meetings.filter((m) => {
      const isPublished =
        m.phase === 'published' ||
        (typeof m.actionCount === 'number' && m.actionCount > 0 && (m.publishedCount ?? 0) >= m.actionCount)
      if (registryFilter === 'published' && !isPublished) return false
      if (registryFilter === 'review' && isPublished) return false
      if (!q) return true
      return (m.title || '').toLocaleLowerCase('ru').includes(q)
    })
  }, [meetings, registryQuery, registryFilter])

  const heroSubtitleParts = run
    ? [
        formatMeetingDate(run.meetingDate),
        formatTimeZone(run.timeZone),
        run.mode === 'live' ? 'Авторазбор' : 'По репликам',
      ].filter(Boolean)
    : []
  const agentSummary = run?.mode === 'live' ? formatAgentMeta(run.agentMeta) : null
  const progressDisplay = describeRunProgress(liveProgress)
  const activeRunToday = run ? todayInZone(run.timeZone) : todayInZone(zone)
  const segmentOptions = useMemo(
    () => [
      { value: '', label: 'Без привязки к реплике' },
      ...(run?.segments ?? []).map((s, idx) => ({
        value: s.id,
        label: `№${idx + 1}: ${s.text.length > 72 ? s.text.slice(0, 72) + '…' : s.text}`,
      })),
    ],
    [run?.segments],
  )

  return (
    <ProtocolSurface
      as={context?.embedded ? 'section' : 'main'}
      $embedded={Boolean(context?.embedded)}
      className={`replica-protocol${context?.embedded ? ' rp-embedded' : ''}`}
      aria-label="Протокол встречи"
    >
      <ConfirmDialog
        open={confirmDiscard}
        title="Открыть новую встречу?"
        description="Несохранённые правки будут потеряны."
        onClose={() => setConfirmDiscard(false)}
        confirmLabel="Открыть без сохранения"
        disabled={busy}
        onConfirm={startNewMeeting}
      />
      <ProtocolPage $embedded={Boolean(context?.embedded)} className="protocol-page" ref={area}>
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
              <Button as="a" variant="secondary" href={board} onClick={followBoard}>
                Открыть доску
              </Button>
            )}
            {registryMode && canEdit && (
              <Button
                type="button"
                variant={run ? 'secondary' : 'primary'}
                disabled={busy}
                onClick={() => context?.navigate?.('/meetings')}
              >
                + Новая встреча
              </Button>
            )}
            {registryMode && (run || (restoreError && resumeId)) && (
              <Button type="button" variant="secondary" disabled={busy} onClick={newMeeting}>
                Все протоколы
              </Button>
            )}
            {!registryMode && canEdit && (run || (restoreError && resumeId)) && (
              <Button type="button" variant="secondary" disabled={busy} onClick={newMeeting}>
                Новая встреча
              </Button>
            )}
            {!restoring && pickerItems.length > 0 && !(registryMode && !run) && (
              <Select
                className="protocol-picker"
                label="Сохранённые встречи"
                disabled={busy}
                value={run?.runId ?? selectedRunId ?? ''}
                onChange={openMeeting}
                options={[
                  { value: '', label: registryMode ? 'Все протоколы…' : 'Новая расшифровка…' },
                  ...pickerItems.map((m) => ({
                    value: m.runId,
                    label: m.title + ' (' + formatMeetingDate(m.meetingDate) + ')',
                  })),
                ]}
              />
            )}
          </ActionBar>
        </header>
        {run && !restoring && (
          <HeroBanner className="protocol-meeting">
            <HeroBody>
              <h2>{run.meetingTitle || 'Встреча без названия'}</h2>
              <HeroMeta className="protocol-meta">{heroSubtitleParts.join(' · ')}</HeroMeta>
              {agentSummary && (
                <HeroAgentMeta className="protocol-agent-meta">{agentSummary}</HeroAgentMeta>
              )}
              <HeroActions>
                <Button type="button" variant="secondary" size="sm" onClick={() => void copyProtocolSummary()}>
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
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => context.navigate?.('/team')}
              >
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
        {restoring ? (
          <ProtocolSkeleton />
        ) : restoreError ? (
          <div className="protocol-retry-box">
            <Button type="button" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
              Повторить загрузку
            </Button>
          </div>
        ) : !run && registryMode ? (
          <RegistrySection aria-label="Реестр протоколов">
            <RegistryToolbar>
              <FilterPills role="group" aria-label="Фильтр протоколов по статусу">
                {([
                  ['all', 'Все'],
                  ['review', 'Требуют проверки'],
                  ['published', 'Опубликованы'],
                ] as const).map(([key, label]) => (
                  <ButtonBase
                    key={key}
                    type="button"
                    aria-pressed={registryFilter === key}
                    onClick={() => setRegistryFilter(key)}
                  >
                    {label}
                  </ButtonBase>
                ))}
              </FilterPills>
              <SearchField
                label="Поиск протоколов"
                hideLabel
                placeholder="Поиск по названию встречи…"
                value={registryQuery}
                onValueChange={setRegistryQuery}
              />
            </RegistryToolbar>
            {!meetings.length ? (
              <PanelCard>
                <h2>Пока нет готовых протоколов</h2>
                <p className="protocol-lead">
                  Загрузите расшифровку или запись в разделе «Встречи» — после разбора протокол появится здесь.
                </p>
                {canEdit && (
                  <InlineFormActions>
                    <Button type="button" variant="primary" onClick={() => context?.navigate?.('/meetings')}>
                      Перейти во «Встречи»
                    </Button>
                  </InlineFormActions>
                )}
              </PanelCard>
            ) : !filteredRegistry.length ? (
              <PanelCard>
                <p className="protocol-empty">По выбранному фильтру протоколов не найдено.</p>
              </PanelCard>
            ) : (
              <RegistryList>
                {filteredRegistry.map((m) => {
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
                        <Button type="button" variant="secondary" size="sm" onClick={() => openMeeting(m.runId)}>
                          Открыть протокол
                        </Button>
                      </InlineFormActions>
                    </RegistryCard>
                  )
                })}
              </RegistryList>
            )}
          </RegistrySection>
        ) : !run ? (
          <StartGrid className="protocol-start-grid">
            {canEdit && (
              <FormPanel
                noValidate
                className="protocol-start"
                onChange={clearFieldErrors}
                onSubmit={(e) => {
                  e.preventDefault()
                  start()
                }}
              >
                <div className="protocol-start-head">
                  <h2>Разбор расшифровки</h2>
                  <p className="protocol-lead">
                    Вставьте текст встречи и укажите участников. Перед публикацией вы сможете проверить поручения.
                  </p>
                </div>
                {context?.navigate && (
                  <div className="protocol-audio">
                    <Button
                      type="button"
                      variant="primary"
                      disabled={busy}
                      aria-describedby="protocol-audio-hint"
                      onClick={() => context.navigate?.('/meetings?source=audio')}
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
                  value={meetingTitle}
                  placeholder="Например, планёрка по запуску"
                  onValueChange={setMeetingTitle}
                />
                <TextArea
                  label="Расшифровка"
                  error={fieldErrors.transcript}
                  disabled={busy}
                  maxLength={60000}
                  autosize
                  minRows={5}
                  maxRows={16}
                  value={text}
                  onValueChange={setText}
                  placeholder="Анна: Отправлю клиенту обновлённую смету к пятнице.&#10;Олег: Подготовлю макет баннеров, срок уточним завтра."
                />
                <div className="protocol-fields" onFocusCapture={hydrateZones} onPointerDownCapture={hydrateZones}>
                  <DatePicker
                    label="Дата встречи"
                    error={fieldErrors.meetingDate}
                    disabled={busy}
                    today={todayInZone(zone)}
                    value={meetingDate}
                    clearable={false}
                    onChange={(v) => {
                      if (v) {
                        setMeetingDate(v)
                        setDateTouched(true)
                      }
                      clearFieldErrors()
                    }}
                  />
                  <Combobox
                    label="Часовой пояс"
                    error={fieldErrors.timeZone}
                    disabled={busy}
                    options={zones}
                    value={zone}
                    onChange={(value) => {
                      setZone(value)
                      if (!dateTouched) setMeetingDate(todayInZone(value))
                      clearFieldErrors()
                    }}
                  />
                  <TagInput
                    label="Участники"
                    error={fieldErrors.participants}
                    disabled={busy}
                    value={participants}
                    onChange={(tags) => {
                      const names = tags
                        .flatMap((tag) => tag.split(/[;,\n]/))
                        .map((tag) => tag.trim())
                        .filter(Boolean)
                      setParticipants(dedupeNames(names))
                      clearFieldErrors()
                    }}
                    placeholder="Анна, Олег"
                    hint="После имени нажмите Enter или запятую."
                  />
                  <Select
                    label="Способ разбора"
                    hint={effectiveMode === 'live'
                      ? 'GigaChat получит расшифровку и найдёт поручения, решения и вопросы.'
                      : 'По одной карточке на реплику. Исполнителей и сроки вы укажете сами.'}
                    error={fieldErrors.mode}
                    disabled={busy}
                    value={effectiveMode}
                    options={[
                      ...(isAiParseEnabled ? [{ value: 'live' as const, label: 'Авторазбор' }] : []),
                      { value: 'manual' as const, label: 'По репликам' },
                    ]}
                    onChange={(mode) => {
                      dispatch(setProvider(apiModeToProvider(mode)))
                      clearFieldErrors()
                    }}
                  />
                </div>
                {!isAiParseEnabled && (
                  <FlagNoticeBanner className="protocol-flag-notice" role="note">
                    Авторазбор отключён в настройках стенда — используется разбор по репликам.
                  </FlagNoticeBanner>
                )}
                {busy && effectiveMode === 'live' && (
                  <ProgressBox className="protocol-progress" aria-live="polite">
                    <ProgressBar
                      label={progressDisplay.label}
                      value={progressDisplay.value}
                      tone="pine"
                    />
                  </ProgressBox>
                )}
                <div className="protocol-start-actions">
                  <Button
                    type="submit"
                    variant="primary"
                    loading={busy}
                    disabled={busy || Boolean(missing)}
                    aria-describedby="protocol-start-hint"
                  >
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
            )}
            <aside className="protocol-guide" aria-label="Справка и недавние встречи">
              {!restoring && pickerItems.length > 0 && (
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
                          onClick={() => openMeeting(m.runId)}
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
          </StartGrid>
        ) : (
          <ProtocolLayout className="protocol-layout">
            <section className="protocol-actions-col">
              <SectionHead className="protocol-section-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <h2>Поручения</h2>
                  <CountBadge className="protocol-count">{activeActions.length}</CountBadge>
                </div>
                {canEdit && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => setAddingAction((v) => !v)}
                  >
                    {addingAction ? 'Скрыть форму' : '+ Добавить поручение'}
                  </Button>
                )}
              </SectionHead>
              {addingAction && canEdit && (
                <InlineFormCard
                  aria-label="Новое поручение"
                  onSubmit={(e) => {
                    e.preventDefault()
                    createManualAction()
                  }}
                >
                  <TextField
                    label="Формулировка поручения"
                    required
                    disabled={busy}
                    value={newActionTitle}
                    placeholder="Например, согласовать смету с клиентом"
                    onValueChange={setNewActionTitle}
                  />
                  <div className="protocol-fields">
                    <Select
                      label="Исполнитель"
                      disabled={busy}
                      value={newActionAssignee}
                      onChange={setNewActionAssignee}
                      options={[
                        { value: '', label: 'Выбрать участника' },
                        ...run.participants.map((p) => ({ value: p, label: p })),
                      ]}
                    />
                    <DatePicker
                      label="Срок"
                      disabled={busy}
                      today={activeRunToday}
                      value={newActionDueDate}
                      onChange={setNewActionDueDate}
                      clearable
                    />
                  </div>
                  {run.segments.length > 0 && (
                    <Select
                      label="Привязка к реплике (необязательно)"
                      disabled={busy}
                      value={newActionSegmentId}
                      onChange={setNewActionSegmentId}
                      options={segmentOptions}
                    />
                  )}
                  <InlineFormActions>
                    <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!newActionTitle.trim()}>
                      Добавить
                    </Button>
                    <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setAddingAction(false)}>
                      Отмена
                    </Button>
                  </InlineFormActions>
                </InlineFormCard>
              )}
              {!activeActions.length && <p className="protocol-empty">Поручений не найдено.</p>}
              {activeActions.map((action) => (
                <Row
                  key={action.id}
                  action={action}
                  people={run.participants}
                  accounts={roster?.key === rosterKey ? roster.accounts : undefined}
                  draft={drafts[action.id]}
                  disabled={busy || !canEdit}
                  source={Boolean(action.segmentId && sourceId === action.segmentId)}
                  conflict={conflict}
                  today={activeRunToday}
                  selected={selected.includes(action.id)}
                  change={change}
                  save={saveRow}
                  select={toggleRow}
                  dismiss={canEdit ? dismissRow : undefined}
                  navigate={context?.navigate}
                  meetingId={run.meetingId}
                  relatedTaskHref={
                    action.relatedTask
                      ? `${board.replace(/\/$/, '')}/tasks/${encodeURIComponent(action.relatedTask.id)}`
                      : undefined
                  }
                  publishedTaskHref={
                    action.taskId
                      ? `${board.replace(/\/$/, '')}/tasks/${encodeURIComponent(action.taskId)}`
                      : undefined
                  }
                />
              ))}
              <PublishBar className="protocol-publish-bar">
                {showPublish && canEdit && readyActionIds.length > 1 && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={toggleSelectAllReady}
                  >
                    {allReadySelected ? 'Снять выбор' : `Выбрать все готовые (${readyActionIds.length})`}
                  </Button>
                )}
                {showPublish && (
                  <Button
                    variant="primary"
                    type="button"
                    disabled={!canEdit || busy || !selected.length}
                    onClick={publish}
                  >
                    Опубликовать выбранные
                  </Button>
                )}
                {selected.length > 0 && (
                  <span className="protocol-publish-hint">Выбрано: {selected.length}</span>
                )}
                {showBoard && (
                  <Button as="a" variant={showPublish ? 'secondary' : 'primary'} href={board} onClick={followBoard}>
                    Открыть доску
                  </Button>
                )}
              </PublishBar>
              {dismissedActions.length > 0 && (
                <DismissedSection aria-label="Отклонённые предложения">
                  <Disclosure
                    variant="plain"
                    summary={`Отклонённые предложения (${dismissedActions.length})`}
                  >
                    {dismissedActions.map((item) => (
                      <DismissedRow key={item.id}>
                        <div>
                          <strong>{item.title}</strong>
                          {item.quote && <p>{item.quote}</p>}
                        </div>
                        {canEdit && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => dismissAction(item, false)}
                          >
                            Вернуть
                          </Button>
                        )}
                      </DismissedRow>
                    ))}
                  </Disclosure>
                </DismissedSection>
              )}
            </section>
            <aside className="protocol-sidebar">
              {(
                [
                  { kind: 'decisions' as const, heading: 'Решения', rows: run.decisions as Array<DecisionItem | OpenQuestionItem> },
                  { kind: 'questions' as const, heading: 'Открытые вопросы', rows: run.openQuestions as Array<DecisionItem | OpenQuestionItem> },
                ]
              ).map((group) => (
                <section key={group.heading} className="protocol-side-group">
                  <SectionHead className="protocol-section-head">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <h2>{group.heading}</h2>
                      <CountBadge className="protocol-count">{group.rows.length}</CountBadge>
                    </div>
                    {canEdit && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          setAddingNote((prev) => (prev === group.kind ? null : group.kind))
                          setNewNoteText('')
                          setNewNoteSegmentId('')
                        }}
                      >
                        + Добавить
                      </Button>
                    )}
                  </SectionHead>
                  {addingNote === group.kind && canEdit && (
                    <InlineFormCard
                      onSubmit={(e) => {
                        e.preventDefault()
                        createNote(group.kind)
                      }}
                    >
                      <TextArea
                        label={group.kind === 'decisions' ? 'Текст решения' : 'Текст вопроса'}
                        required
                        disabled={busy}
                        minRows={2}
                        maxRows={6}
                        autosize
                        value={newNoteText}
                        onValueChange={setNewNoteText}
                      />
                      {run.segments.length > 0 && (
                        <Select
                          label="Реплика (необязательно)"
                          disabled={busy}
                          value={newNoteSegmentId}
                          onChange={setNewNoteSegmentId}
                          options={segmentOptions}
                        />
                      )}
                      <InlineFormActions>
                        <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!newNoteText.trim()}>
                          Сохранить
                        </Button>
                        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setAddingNote(null)}>
                          Отмена
                        </Button>
                      </InlineFormActions>
                    </InlineFormCard>
                  )}
                  {!group.rows.length && <p className="protocol-empty">Нет записей.</p>}
                  {group.rows.map((item, i) => {
                    const itemId = item.id || `d-${i}`
                    const isEditing = editingNote?.kind === group.kind && editingNote.id === itemId
                    const segText = item.segmentId
                      ? run.segments.find((s) => s.id === item.segmentId)?.text
                      : undefined
                    return (
                      <SidebarNoteCard className="protocol-note" key={itemId}>
                        {isEditing ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault()
                              saveEditedNote()
                            }}
                          >
                            <TextArea
                              label="Текст записи"
                              required
                              disabled={busy}
                              minRows={2}
                              maxRows={6}
                              autosize
                              value={editingNote.text}
                              onValueChange={(value) => setEditingNote((cur) => (cur ? { ...cur, text: value } : cur))}
                            />
                            <InlineFormActions style={{ marginTop: 8 }}>
                              <Button type="submit" variant="primary" size="sm" loading={busy}>
                                Сохранить
                              </Button>
                              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setEditingNote(null)}>
                                Отмена
                              </Button>
                            </InlineFormActions>
                          </form>
                        ) : (
                          <>
                            <p>{item.text}</p>
                            {item.segmentId && segText && (
                              <div data-segment={item.segmentId}>
                                <Disclosure
                                  variant="plain"
                                  summary="Исходная реплика"
                                  key={String(sourceId === item.segmentId)}
                                  defaultOpen={sourceId === item.segmentId}
                                >
                                  <QuoteBox className="protocol-quote-box">
                                    <blockquote>{segText}</blockquote>
                                    {context?.navigate && (
                                      <p className="protocol-source-jump">
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          onClick={() =>
                                            context.navigate?.(
                                              `/sources/${encodeURIComponent(run.meetingId)}/segments/${encodeURIComponent(item.segmentId)}`,
                                            )
                                          }
                                        >
                                          К цитате ↗
                                        </Button>
                                      </p>
                                    )}
                                  </QuoteBox>
                                </Disclosure>
                              </div>
                            )}
                            {canEdit && (
                              <NoteActions>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() =>
                                    setEditingNote({
                                      kind: group.kind,
                                      id: itemId,
                                      text: item.text,
                                      segmentId: item.segmentId || '',
                                    })
                                  }
                                >
                                  Изменить
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => removeNote(group.kind, itemId)}
                                >
                                  Удалить
                                </Button>
                              </NoteActions>
                            )}
                          </>
                        )}
                      </SidebarNoteCard>
                    )
                  })}
                </section>
              ))}
            </aside>
          </ProtocolLayout>
        )}
      </ProtocolPage>
    </ProtocolSurface>
  )
}

export default function LiveProtocol(props: LiveProtocolProps) {
  const existingReduxContext = useContext(ReactReduxContext)
  const [fallbackStore] = useState(() =>
    existingReduxContext
      ? null
      : createProtocolStore({
          aiParseEnabled: props.aiParseEnabled ?? props.context?.flags?.aiParse ?? true,
          provider: props.context?.appConfig?.defaultProvider,
        }),
  )

  if (existingReduxContext) {
    return <LiveProtocolInner {...props} />
  }

  return (
    <Provider store={fallbackStore!}>
      <LiveProtocolInner {...props} />
    </Provider>
  )
}
