import { useEffect, useRef, useState, type MouseEvent } from 'react'
import {
  activeRunKey,
  api,
  ApiError,
  mutate,
  pendingCommand,
  rejectedInput,
  replay,
  setApiBaseUrl,
} from './protocolApi'
import type { Action, Fields, Run } from './protocolApi'

export type ProtocolMeetingItem = {
  id: string
  runId: string
  title: string
  meetingDate: string
  publishedCount?: number
  actionCount?: number
}

export type ProtocolContext = {
  basePath?: string
  route?: string
  embedded?: boolean
  apiBaseUrl?: string
  navigate?: (path: string) => void
  onChanged?: (entity: 'run' | 'task' | 'question') => void
  services?: {
    listMeetings?: () => Promise<readonly ProtocolMeetingItem[]>
  }
}

const initialDate = () => {
  const local = new Date()
  return new Date(local.getTime() - local.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}

function routeRunId(route?: string) {
  const match = route?.match(/^\/protocols\/([^/?#]+)\/?$/)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

function startParams(route?: string) {
  const url = new URL(window.location.href)
  return {
    runId: routeRunId(route) || url.searchParams.get('runId') || localStorage.getItem(activeRunKey),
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

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Не удалось выполнить запрос.'
}

function question(fields: Fields) {
  if (!fields.title.trim()) return 'Как сформулировать поручение?'
  if (!fields.assignee && !fields.dueDate) return 'Кто возьмёт это поручение и к какому сроку?'
  if (!fields.assignee) return 'Кто возьмёт это поручение?'
  if (!fields.dueDate) return 'К какому сроку нужно выполнить поручение?'
  return null
}

type Drafts = Record<string, Partial<Fields>>

function Row({
  action,
  draft,
  people,
  selected,
  disabled,
  source,
  conflict,
  change,
  save,
  select,
  openSource,
}: {
  action: Action
  draft?: Partial<Fields>
  people: string[]
  selected: boolean
  disabled: boolean
  source: boolean
  conflict: boolean
  change: (field: keyof Fields, value: string | null) => void
  save: () => void
  select: () => void
  openSource?: () => void
}) {
  const fields = { ...action, ...draft }
  const published = Boolean(action.taskId)
  const dirty = Boolean(draft && Object.keys(draft).length)
  const missing = question(fields)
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
    <article aria-label={action.title} data-source={source || undefined}>
      <header>
        <h3>{action.title}</h3>
        <span className="protocol-state" data-ready={published || (!dirty && !missing)} role="status">
          {status}
        </span>
      </header>
      {missing && <p>{missing}</p>}
      {conflict && dirty && (
        <p>
          Сейчас на сервере: {action.title} · {action.assignee || 'без исполнителя'} ·{' '}
          {action.dueDate || 'без срока'}. Сверьте свои правки перед сохранением.
        </p>
      )}
      <fieldset className="protocol-fields" disabled={disabled || published}>
        <label className="protocol-title">
          Формулировка
          <input
            value={fields.title}
            onChange={(e) => change('title', e.target.value)}
            aria-label="Формулировка"
          />
          <small>{origin('title')}</small>
        </label>
        <label>
          Исполнитель
          <select
            value={fields.assignee ?? ''}
            onChange={(e) => change('assignee', e.target.value || null)}
            aria-label="Исполнитель"
          >
            <option value="">Выбрать участника</option>
            {people.map((person) => (
              <option key={person}>{person}</option>
            ))}
          </select>
          <small>{origin('assignee')}</small>
        </label>
        <label>
          Срок
          <input
            type="date"
            value={fields.dueDate ?? ''}
            onChange={(e) => change('dueDate', e.target.value || null)}
            aria-label="Срок"
          />
          <small>{origin('dueDate')}</small>
        </label>
      </fieldset>
      <details open={source || undefined} data-segment={action.segmentId}>
        <summary>Исходная реплика</summary>
        <blockquote>{action.quote}</blockquote>
        {openSource && (
          <p className="protocol-source-jump">
            <button type="button" className="protocol-link-btn" onClick={openSource}>
              Открыть в транскрипте ↗
            </button>
          </p>
        )}
      </details>
      <footer>
        <button
          type="button"
          disabled={disabled || published || !dirty || !fields.title.trim()}
          onClick={save}
        >
          Сохранить правки
        </button>
        <label className="protocol-select">
          <input
            type="checkbox"
            checked={selected}
            onChange={select}
            disabled={disabled || published || dirty || Boolean(missing)}
          />
          Выбрать к публикации
        </label>
      </footer>
    </article>
  )
}

export default function LiveProtocol({
  boardUrl,
  demoUrl = '?demo=1',
  context,
}: {
  boardUrl?: string
  demoUrl?: string
  context?: ProtocolContext
}) {
  const [params] = useState(() => startParams(context?.route))
  const [run, setRun] = useState<Run | null>(null)
  const [meetings, setMeetings] = useState<readonly ProtocolMeetingItem[]>([])
  const [restoring, setRestoring] = useState(true)
  const [restoreError, setRestoreError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [resumeId, setResumeId] = useState(params.runId)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const [mode, setMode] = useState<'live' | 'manual'>('live')
  const [meetingTitle, setMeetingTitle] = useState('')
  const [text, setText] = useState('')
  const [names, setNames] = useState('')
  const participants = [
    ...new Set(
      names
        .split(/[,;\n]+/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ]
  const [meetingDate, setMeetingDate] = useState(initialDate)
  const [zone, setZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Moscow')
  const [drafts, setDrafts] = useState<Drafts>({})
  const [choices, setChoices] = useState<string[]>([])
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState('')
  const [sourceId, setSourceId] = useState(params.segmentId)
  const area = useRef<HTMLDivElement>(null)
  const runPath = '/runs/' + encodeURIComponent(run?.runId || '')
  const board =
    context?.embedded
      ? `${(context.basePath ?? '/').replace(/\/$/, '')}/board`
      : boardUrl ||
        (window.location.hostname.toLowerCase() === 'ift-1.brojs.ru'
          ? '/meetings-board'
          : new URL(window.location.protocol + '//' + window.location.hostname + ':5175/').href)

  if (context?.apiBaseUrl !== undefined) {
    setApiBaseUrl(context.apiBaseUrl)
  }

  const refreshMeetings = () => {
    if (!context?.services?.listMeetings) return
    void context.services.listMeetings().then(setMeetings).catch(() => {})
  }

  useEffect(() => {
    const requested = routeRunId(context?.route)
    if (requested && requested !== resumeId && requested !== run?.runId) setResumeId(requested)
  }, [context?.route])

  useEffect(() => {
    let active = true
    if (context?.apiBaseUrl !== undefined) {
      setApiBaseUrl(context.apiBaseUrl)
    }
    setRestoring(true)
    setRestoreError(false)
    setError('')
    ;(async () => {
      await api('/session')
      if (!active) return
      refreshMeetings()
      const pending = pendingCommand()
      let target = resumeId
      const saved = pending?.path === '/runs' ? pending.body : !target ? rejectedInput() : null
      if (saved) {
        if (typeof saved.transcript === 'string') setText(saved.transcript)
        if (typeof saved.meetingTitle === 'string') setMeetingTitle(saved.meetingTitle)
        if (Array.isArray(saved.participants)) setNames(saved.participants.join(', '))
        if (typeof saved.meetingDate === 'string') setMeetingDate(saved.meetingDate)
        if (typeof saved.timeZone === 'string') setZone(saved.timeZone)
        if (saved.mode === 'manual' || saved.mode === 'live') setMode(saved.mode)
      }
      if (pending) {
        const result = await replay(pending)
        if (!active) return
        const resumed = 'run' in result ? result.run : result
        // Honor an explicit link to another run even if an old command finishes.
        target = routeRunId(context?.route) || new URLSearchParams(location.search).get('runId') || resumed.runId
        remember(target, context?.embedded)
        if (context?.embedded && context.navigate && target && routeRunId(context.route) !== target) {
          context.navigate('/protocols/' + encodeURIComponent(target))
        }
      }
      const restored = target ? await api<Run>('/runs/' + encodeURIComponent(target)) : null
      if (active) setRun(restored)
    })()
      .catch((err) => {
        if (active) {
          if (err instanceof ApiError && err.status === 404 && resumeId) {
            remember(null, context?.embedded)
            setResumeId(null)
            setRun(null)
          } else {
            setRestoreError(!(err instanceof ApiError && err.code === 'provider_failed' && !resumeId))
            setError(message(err))
          }
        }
      })
      .finally(() => {
        if (active) setRestoring(false)
      })
    return () => {
      active = false
    }
  }, [resumeId, attempt, context?.apiBaseUrl])

  useEffect(() => {
    if (!sourceId || !run || restoring) return
    const node = Array.from(area.current?.querySelectorAll<HTMLElement>('[data-segment]') || []).find(
      (el) => el.dataset.segment === sourceId,
    )
    node?.scrollIntoView?.({ block: 'center' })
  }, [sourceId, run?.runId, restoring])

  async function perform(task: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await task()
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && run) {
        try {
          const fresh = await api<Run>(runPath)
          setRun(fresh)
          setChoices([])
          setConflict(true)
          setError(
            'Протокол изменился в другой вкладке. Загружена актуальная версия. Ваши правки сохранены в форме.',
          )
        } catch (refreshError) {
          setError(message(refreshError))
        }
      } else setError(message(err))
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  function start() {
    void perform(async () => {
      if (!participants.length) throw new Error('Укажите хотя бы одного участника.')
      const payload: Record<string, unknown> = {
        mode,
        transcript: text,
        participants,
        meetingDate,
        timeZone: zone,
      }
      if (meetingTitle.trim()) payload.meetingTitle = meetingTitle.trim()
      const value = await mutate<Run>('/runs', payload)
      remember(value.runId, context?.embedded)
      setRun(value)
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
    if (
      Object.keys(drafts).length &&
      !window.confirm('Открыть новую встречу и закрыть несохранённые правки?')
    )
      return
    remember(null, context?.embedded)
    setResumeId(null)
    setRun(null)
    setSourceId(null)
    setDrafts({})
    setChoices([])
    setConflict(false)
    setError('')
    setNotice('')
    if (restoreError) setAttempt((i) => i + 1)
    if (context?.embedded && context.navigate) {
      context.navigate('/protocols')
    }
  }

  function change(action: Action, field: keyof Fields, value: string | null) {
    setDrafts((previous) => {
      const next = { ...previous }
      const edited = { ...previous[action.id], [field]: value }
      if (action[field] === value) delete edited[field]
      if (Object.keys(edited).length) next[action.id] = edited
      else delete next[action.id]
      return next
    })
    setChoices((ids) => ids.filter((id) => id !== action.id))
  }

  function save(action: Action) {
    if (!run) return
    const { title, assignee, dueDate } = { ...action, ...drafts[action.id] }
    void perform(async () => {
      const saved = await mutate<Run>(runPath + '/answer', {
        expectedRevision: run.revision,
        actionId: action.id,
        title,
        assignee,
        dueDate,
      })
      setRun(saved)
      setDrafts((current) => {
        const next = { ...current }
        delete next[action.id]
        return next
      })
      setNotice('Правки сохранены.')
    })
  }
  const selected = choices.filter(
    (id) => run?.actions.some((a) => a.id === id && !a.taskId && !question(a)) && !drafts[id],
  )
  function publish() {
    if (!run || !selected.length) return
    void perform(async () => {
      const result = await mutate<{ run: Run; taskIds: string[] }>(runPath + '/publish', {
        expectedRevision: run.revision,
        proposalIds: selected,
      })
      setRun(result.run)
      setChoices([])
      setNotice('Выбранные поручения опубликованы.')
      refreshMeetings()
      context?.onChanged?.('task')
    })
  }

  function followBoard(event: MouseEvent<HTMLAnchorElement>) {
    if (!context?.navigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey) return
    event.preventDefault()
    context.navigate('/board')
  }

  const Root = context?.embedded ? 'section' : 'main'

  return (
    <Root className={`replica-protocol${context?.embedded ? ' rp-embedded' : ''}`} aria-label="Протокол встречи">
      <div className="protocol-page" ref={area}>
        <header className="protocol-intro">
          <p className="protocol-eyebrow">Реплика / Разбор встречи</p>
          <h1>{run?.meetingTitle || 'Протокол встречи'}</h1>
          {run && (
            <p>
              {run.meetingDate} · {run.timeZone} · {run.mode === 'live' ? 'Разбор GigaChat' : 'Ручной разбор'}
            </p>
          )}
        </header>
        <nav className="protocol-nav" aria-label="Разделы">
          {!context?.embedded && <a href={board} onClick={followBoard}>Открыть доску</a>}
          {!context?.embedded && <a href={demoUrl}>Пример протокола</a>}
          {(run || (restoreError && resumeId)) && (
            <button type="button" disabled={busy} onClick={newMeeting}>
              Новая встреча
            </button>
          )}
          {meetings.length > 0 && (
            <label className="protocol-picker">
              <span>Сохранённые встречи</span>
              <select
                value={run?.runId ?? ''}
                onChange={(e) => {
                  const nextId = e.target.value
                  if (!nextId) {
                    newMeeting()
                    return
                  }
                  remember(nextId, context?.embedded)
                  setResumeId(nextId)
                  setSourceId(null)
                  setDrafts({})
                  setChoices([])
                  if (context?.embedded && context.navigate) {
                    context.navigate('/protocols/' + encodeURIComponent(nextId))
                  }
                }}
              >
                <option value="">Новая расшифровка…</option>
                {meetings.map((m) => (
                  <option key={m.runId} value={m.runId}>
                    {m.title} ({m.meetingDate})
                  </option>
                ))}
              </select>
            </label>
          )}
        </nav>
        {error && (
          <p role="alert" className="protocol-alert">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {restoring ? (
          <p role="status">Загружаем протокол…</p>
        ) : restoreError ? (
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            Повторить загрузку
          </button>
        ) : !run ? (
          <form
            className="protocol-start"
            onSubmit={(e) => {
              e.preventDefault()
              start()
            }}
          >
            <h2>Разбор расшифровки</h2>
            {context?.embedded && (
              <label className="protocol-meeting-title">
                Название встречи (необязательно)
                <input
                  disabled={busy}
                  maxLength={200}
                  value={meetingTitle}
                  placeholder="Например: Планёрка по запуску"
                  onChange={(e) => setMeetingTitle(e.target.value)}
                />
              </label>
            )}
            <label>
              Расшифровка
              <textarea
                disabled={busy}
                maxLength={60000}
                required
                rows={7}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            <div className="protocol-fields">
              <label>
                Дата встречи
                <input
                  disabled={busy}
                  type="date"
                  required
                  value={meetingDate}
                  onChange={(e) => setMeetingDate(e.target.value)}
                />
              </label>
              <label>
                Часовой пояс
                <input disabled={busy} required value={zone} onChange={(e) => setZone(e.target.value)} />
              </label>
              <label>
                Участники
                <input
                  disabled={busy}
                  required
                  value={names}
                  aria-label="Участники"
                  aria-describedby="replica-roster-hint"
                  placeholder="Анна, Олег"
                  onChange={(e) => setNames(e.target.value)}
                />
                <small id="replica-roster-hint">
                  Укажите хотя бы одного участника. Имена разделяйте запятыми.
                </small>
              </label>
              <label>
                Способ разбора
                <select
                  disabled={busy}
                  value={mode}
                  onChange={(e) => setMode(e.target.value as 'live' | 'manual')}
                >
                  <option value="live">GigaChat</option>
                  <option value="manual">Вручную по репликам</option>
                </select>
              </label>
            </div>
            <button className="protocol-primary" disabled={busy || !text.trim() || !participants.length}>
              {busy ? 'Создаём черновик…' : 'Создать черновик'}
            </button>
          </form>
        ) : (
          <div className="protocol-layout">
            <section>
              <h2>Поручения</h2>
              {!run.actions.length && <p>Поручений не найдено.</p>}
              {run.actions.map((action) => (
                <Row
                  key={action.id}
                  action={action}
                  people={run.participants}
                  draft={drafts[action.id]}
                  disabled={busy}
                  source={sourceId === action.segmentId}
                  conflict={conflict}
                  selected={selected.includes(action.id)}
                  change={(field, value) => change(action, field, value)}
                  save={() => save(action)}
                  openSource={
                    context?.navigate
                      ? () =>
                          context.navigate!(
                            `/sources/${encodeURIComponent(run.meetingId)}/segments/${encodeURIComponent(action.segmentId)}`,
                          )
                      : undefined
                  }
                  select={() =>
                    setChoices((ids) =>
                      ids.includes(action.id) ? ids.filter((id) => id !== action.id) : [...ids, action.id],
                    )
                  }
                />
              ))}
              <button
                className="protocol-primary"
                type="button"
                disabled={busy || !selected.length}
                onClick={publish}
              >
                Опубликовать выбранные
              </button>
            </section>
            <aside>
              {[
                { heading: 'Решения', rows: run.decisions },
                { heading: 'Открытые вопросы', rows: run.openQuestions },
              ].map((group) => (
                <section key={group.heading}>
                  <h2>{group.heading}</h2>
                  {!group.rows.length && <p>Нет записей.</p>}
                  {group.rows.map((item, i) => (
                    <div className="protocol-note" key={i}>
                      <p>{item.text}</p>
                      <details data-segment={item.segmentId} open={sourceId === item.segmentId || undefined}>
                        <summary>Исходная реплика</summary>
                        <blockquote>{run.segments.find((s) => s.id === item.segmentId)?.text}</blockquote>
                      </details>
                    </div>
                  ))}
                </section>
              ))}
            </aside>
          </div>
        )}
      </div>
    </Root>
  )
}
