/** @jest-environment jsdom */
import { webcrypto } from 'node:crypto'
import { ReadableStream, type ReadableStreamDefaultController } from 'node:stream/web'
import { TextDecoder, TextEncoder } from 'node:util'
import React from 'react'
import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { act, render, screen, within, fireEvent, waitFor } from '@testing-library/react'
import LiveProtocol, { type ProtocolContext, type ProtocolMeetingItem } from '../src/LiveProtocol'
import { activeRunKey, api, ensureSession, resolveActiveRunKey, setApiBaseUrl, sessionTokenKey, type Run, type Fields } from '../src/protocolApi'
import { createProtocolStore } from '../src/store'
import { ProtocolEmotionProvider } from '../src/theme'

Object.defineProperty(global, 'crypto', { value: webcrypto, configurable: true })
Object.defineProperty(global, 'TextEncoder', { value: TextEncoder, configurable: true })

type RequestOptions = { method?: string; headers?: Record<string, string>; credentials?: string; body?: string }
type ResponseStub = {
  ok: boolean
  status: number
  headers?: { get(name: string): string | null }
  text?: () => Promise<string>
  body?: ReadableStream<Uint8Array> | null
}
type CreateCommand = Pick<Run, 'mode' | 'participants'> & { requestId: string; transcript: string }
type PublishCommand = { proposalIds: string[]; expectedRevision: number; requestId: string }
type CreationRequest = { path: string; body: CreateCommand }
const fetchMock = jest.fn<Promise<ResponseStub>, [path: string, options: RequestOptions]>()
function readBody<T = CreateCommand>(options: RequestOptions): T {
  if (!options.body) throw new Error('Expected a JSON request body')
  return JSON.parse(options.body)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

beforeEach(() => {
  jest.useFakeTimers()
  jest.setSystemTime(new Date('2026-12-11T12:00:00Z'))
})
afterEach(() => { jest.useRealTimers() })

const base: Run = {
  runId: 'run1',
  meetingId: 'meet1',
  sourceRevisionId: 'rev1',
  revision: 1,
  mode: 'manual',
  meetingDate: '2026-12-11',
  timeZone: 'Europe/Moscow',
  participants: ['Анна', 'Олег'],
  segments: [
    { id: 's1', text: 'Отправить смету.' },
    { id: 's2', text: 'Подготовить макет.' },
  ],
  actions: [
    {
      id: 'a1',
      title: 'Отправить смету',
      assignee: null,
      dueDate: null,
      segmentId: 's1',
      quote: 'Отправить смету.',
      taskId: null,
    },
    {
      id: 'a2',
      title: 'Подготовить макет',
      assignee: null,
      dueDate: null,
      segmentId: 's2',
      quote: 'Подготовить макет.',
      taskId: null,
    },
  ],
  decisions: [],
  openQuestions: [],
}
function response(data: unknown, status = 200) {
  return { ok: status < 400, status, text: async () => JSON.stringify(data), headers: { get: () => null } }
}
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  setApiBaseUrl(undefined)
  history.replaceState(null, '', '/')
  fetchMock.mockReset()
  Object.defineProperty(global, 'fetch', { configurable: true, value: fetchMock })
})
afterEach(() => {
  setApiBaseUrl(undefined)
  Reflect.deleteProperty(global, 'fetch')
})

test('creates a manual run, saves one answer, restores the server revision and publishes only the selected ready proposal', async () => {
  let run = base
  let published: PublishCommand | undefined
  fetchMock.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs') {
      const body = readBody(options)
      expect(body.mode).toBe('manual')
      expect(body.participants).toEqual(['Анна', 'Олег'])
      expect(body.transcript).toContain('смету')
      return response(run)
    }
    if (path === '/api/runs/run1') return response(run)
    if (path.endsWith('/answer')) {
      const body = readBody<Fields & { expectedRevision: number }>(options)
      expect(body.expectedRevision).toBe(1)
      run = {
        ...run,
        revision: 2,
        actions: [{ ...run.actions[0], assignee: body.assignee, dueDate: body.dueDate }, run.actions[1]],
      }
      return response(run)
    }
    if (path.endsWith('/publish')) {
      published = readBody<PublishCommand>(options)
      run = { ...run, revision: 3, actions: [{ ...run.actions[0], taskId: 'task1' }, run.actions[1]] }
      return response({ run, taskIds: ['task1'] })
    }
    throw Error(path)
  })
  const ui = render(React.createElement(LiveProtocol))
  expect(screen.queryByRole('link', { name: 'Пример протокола' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Открыть доску' })).toBeTruthy()
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), {
    target: { value: 'Отправить смету.\nПодготовить макет.' },
  })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна, Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByLabelText('Способ разбора'))
  fireEvent.click(screen.getByRole('option', { name: /По репликам/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
  let card = within(await screen.findByRole('article', { name: 'Отправить смету' }))
  fireEvent.click(card.getByLabelText('Исполнитель'))
  fireEvent.click(screen.getByRole('option', { name: /Анна/ }))
  fireEvent.click(card.getByLabelText('Срок'))
  fireEvent.click(screen.getByRole('gridcell', { name: /15 декабря 2026/ }))
  fireEvent.click(card.getByRole('button', { name: 'Сохранить правки' }))
  await card.findByText('Готово к публикации')
  ui.unmount()
  render(React.createElement(LiveProtocol))
  card = within(await screen.findByRole('article', { name: 'Отправить смету' }))
  const layout = within(screen.getByRole('article', { name: 'Подготовить макет' }))
  expect(card.getByLabelText('Исполнитель').textContent).toBe('Анна')
  expect(card.getByLabelText('Срок').textContent).toBe('15 декабря 2026')
  expect(layout.getByRole('checkbox').getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(card.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: 'Опубликовать выбранные' }))
  await card.findByText('Опубликовано')
  expect(published?.proposalIds).toEqual(['a1'])
  expect(published?.expectedRevision).toBe(2)
  expect(published?.requestId).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Открыть доску' })).toBeTruthy()
})

test('embedded partial publication keeps publishing available and links to the board after the last task', async () => {
  const navigate = jest.fn()
  const context: ProtocolContext = { embedded: true, basePath: '/les#', route: '/protocols/run1', navigate, auth: { role: 'owner' } }
  const actions = base.actions.map((action, i) => ({
    ...action, assignee: 'Анна', dueDate: '2026-12-15', taskId: i === 0 ? 'task1' : null,
  }))
  fetchMock.mockImplementation(async path => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs/run1') return response({ ...base, actions })
    if (path === '/api/runs/run1/publish') return response({
      run: { ...base, revision: 2, actions: [actions[0], { ...actions[1], taskId: 'task2' }] },
      taskIds: ['task2'],
    })
    throw Error(path)
  })
  render(React.createElement(LiveProtocol, { context }))
  const layout = within(await screen.findByRole('article', { name: 'Подготовить макет' }))
  const boardLink = () => screen.getByRole('link', { name: 'Открыть доску' })
  expect(boardLink().getAttribute('href')).toBe('/les#/board')
  fireEvent.click(layout.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: 'Опубликовать выбранные' }))
  await layout.findByText('Опубликовано')
  expect(screen.queryByRole('button', { name: 'Опубликовать выбранные' })).toBeNull()
  fireEvent.click(boardLink())
  expect(navigate).toHaveBeenCalledWith('/board')
})

test('embedded viewer can open the board from a restored fully published protocol', async () => {
  const context: ProtocolContext = { embedded: true, basePath: '/meetings-intake#/', route: '/protocols/run1', auth: { role: 'viewer' } }
  const run = { ...base, actions: [{ ...base.actions[0], taskId: 'task1' }] }
  fetchMock.mockImplementation(async path => response(path === '/api/session' ? { ok: true } : run))
  render(React.createElement(LiveProtocol, { context }))
  await screen.findByText('Опубликовано')
  expect(screen.getByRole('link', { name: 'Открыть доску' }).getAttribute('href')).toBe('/meetings-intake#/board')
  expect(screen.queryByRole('button', { name: 'Опубликовать выбранные' })).toBeNull()
})

test('keeps drafts on cancel or Escape and discards only after confirmation', async () => {
  history.replaceState(null, '', '/?runId=run1')
  fetchMock.mockImplementation(async (path) => response(path === '/api/session' ? { ok: true } : base))
  render(React.createElement(LiveProtocol))
  const title = within(await screen.findByRole('article', { name: 'Отправить смету' })).getByLabelText<HTMLInputElement>('Формулировка')
  fireEvent.change(title, { target: { value: 'Моя версия' } })
  const start = screen.getByRole('button', { name: 'Новая встреча' })
  fireEvent.click(start)
  const dialog = () => within(screen.getByRole('alertdialog', { name: 'Открыть новую встречу?' }))
  fireEvent.click(dialog().getByRole('button', { name: 'Отмена' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(title.value).toBe('Моя версия')
  fireEvent.click(start)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(title.value).toBe('Моя версия')
  fireEvent.click(start)
  fireEvent.click(dialog().getByRole('button', { name: 'Открыть без сохранения' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')
})

test('keeps unsaved input on revision conflict and shows current server values', async () => {
  history.replaceState(null, '', '/?runId=run1&segmentId=s1')
  let reads = 0
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/session') return response({ ok: true })
    if (path.endsWith('/answer')) return response({ detail: 'Конфликт версий' }, 409)
    reads++
    return response({
      ...base,
      revision: reads,
      actions: [
        { ...base.actions[0], title: reads > 1 ? 'Версия коллеги' : base.actions[0].title },
        base.actions[1],
      ],
    })
  })
  render(React.createElement(LiveProtocol))
  const card = within(await screen.findByRole('article', { name: 'Отправить смету' }))
  expect(card.getByRole('button', { name: 'Исходная реплика' }).getAttribute('aria-expanded')).toBe('true')
  expect(card.getByText('Отправить смету.')).toBeTruthy()
  fireEvent.change(card.getByLabelText<HTMLInputElement>('Формулировка'), { target: { value: 'Моя версия' } })
  fireEvent.click(card.getByRole('button', { name: 'Сохранить правки' }))
  await waitFor(() => expect(card.getByText(/^Сейчас на сервере: Версия коллеги/)).toBeTruthy())
  expect(card.getByLabelText<HTMLInputElement>('Формулировка').value).toBe('Моя версия')
})

test('replays a lost creation receipt on reload, then resumes through GET on the next reload', async () => {
  const commands: CreateCommand[] = []
  fetchMock.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs/run1') return response(base)
    commands.push(readBody(options))
    if (commands.length === 1) return response({ detail: 'Upstream connection failed' }, 503)
    return response(base)
  })
  let ui = render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'Первое поручение' } })
  const submit = screen.getByRole('button', { name: 'Создать черновик' })
  expect(submit.getAttribute('aria-disabled')).toBe('true')
  expect(screen.getByText(/Укажите хотя бы одного участника/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: ' , ; ' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  expect(submit.getAttribute('aria-disabled')).toBe('true')
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(submit)
  await screen.findByRole('alert')
  ui.unmount()
  ui = render(React.createElement(LiveProtocol))
  await screen.findByRole('article', { name: 'Отправить смету' })
  expect(commands).toHaveLength(2)
  expect(commands[1]).toEqual(commands[0])
  ui.unmount()
  render(React.createElement(LiveProtocol))
  await screen.findByRole('article', { name: 'Отправить смету' })
  expect(commands).toHaveLength(2)
})

test('drops a definitively rejected creation and does not resubmit it on reload', async () => {
  let posts = 0
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/session') return response({ ok: true })
    posts++
    return response({ detail: 'Неверные поля', fields: { transcript: 'Добавьте реплику.' } }, 422)
  })
  const ui = render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'Текст встречи' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Неверные поля')
  expect(screen.getByLabelText('Расшифровка').getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByText('Добавьте реплику.')).toBeTruthy()
  ui.unmount()
  render(React.createElement(LiveProtocol))
  await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')
  expect(posts).toBe(1)
})

test.each([429, 503])('allows manual submission after provider error %s', async status => {
  fetchMock.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (readBody(options).mode === 'live')
      return response({ detail: 'Провайдер недоступен', code: 'provider_failed' }, status)
    return response(base)
  })
  const first = render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'Текст встречи' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
  expect((await screen.findByRole('alert')).textContent).toContain('GigaChat сейчас недоступен. Повторите или выберите разбор без модели.')
  first.unmount()
  render(React.createElement(LiveProtocol))
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')).value).toBe('Текст встречи')
  expect(screen.getByText('Олег')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('Способ разбора'))
  fireEvent.click(screen.getByRole('option', { name: /По репликам/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
  await screen.findByRole('article', { name: 'Отправить смету' })
})

test('cross-origin apiBaseUrl sends include credentials, X-Replica-Session token, retries GET on 401, and syncs embedded URLs', async () => {
  const token1 = 'a'.repeat(64)
  const token2 = 'b'.repeat(64)
  let sessionCalls = 0
  let getRunCalls = 0
  const calls: { url: string; options: RequestOptions }[] = []
  fetchMock.mockImplementation(async (url, options = {}) => {
    calls.push({ url, options })
    if (url === 'https://replica.readmepls.ru/api/session') {
      sessionCalls++
      return response({ ok: true, sessionToken: sessionCalls === 1 ? token1 : token2 })
    }
    if (url === 'https://replica.readmepls.ru/api/runs') {
      return response(base)
    }
    if (url === 'https://replica.readmepls.ru/api/runs/run2') {
      getRunCalls++
      if (getRunCalls === 1) return response({ detail: 'Откройте сеанс редактора.' }, 401)
      return response({ ...base, runId: 'run2', meetingTitle: 'Вторая встреча' })
    }
    throw Error(url)
  })
  const navigated: string[] = []
  render(
    React.createElement(LiveProtocol, {
      context: {
        embedded: true,
        basePath: '/meetings-intake',
        apiBaseUrl: 'https://replica.readmepls.ru/api',
        navigate: (path) => navigated.push(path),
        services: {
          listMeetings: async () => [
            { id: 'meet1', runId: 'run1', title: 'Первая встреча', meetingDate: '2026-12-11' },
            { id: 'meet2', runId: 'run2', title: 'Вторая встреча', meetingDate: '2026-12-12' },
          ],
        },
      },
    }),
  )
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'Отправить смету.' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByLabelText('Способ разбора'))
  fireEvent.click(screen.getByRole('option', { name: /По репликам/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
  await screen.findByRole('article', { name: 'Отправить смету' })

  expect(sessionStorage.getItem(sessionTokenKey)).toBe(token1)
  expect(window.location.search).toBe('')
  expect(navigated).toEqual(['/protocols/run1'])
  const postCall = calls.find((c) => c.url === 'https://replica.readmepls.ru/api/runs')
  expect(postCall?.options.credentials).toBe('include')
  expect(postCall?.options.headers?.['X-Replica-Session']).toBe(token1)

  fireEvent.click(screen.getByLabelText('Сохранённые встречи'))
  fireEvent.click(screen.getByRole('option', { name: /Вторая встреча/ }))
  await screen.findByRole('heading', { name: 'Вторая встреча' })
  expect(navigated).toEqual(['/protocols/run1', '/protocols/run2'])
  expect(getRunCalls).toBe(2)
  expect(sessionStorage.getItem(sessionTokenKey)).toBe(token2)
  expect(fetchMock).toHaveBeenCalledWith('https://replica.readmepls.ru/api/runs/run2', expect.objectContaining({
    headers: expect.objectContaining({ 'X-Replica-Session': token2 }),
  }))

  fireEvent.click(screen.getByRole('button', { name: 'Новая встреча' }))
  await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')
  expect(navigated).toEqual(['/protocols/run1', '/protocols/run2', '/protocols'])
  expect(window.location.search).toBe('')
})

test('standalone mode loads saved meetings into the picker and honors boardUrl', async () => {
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs') {
      return response({
        meetings: [
          { id: 'm1', runId: 'demo-run-m1', title: 'Планёрка по смете', meetingDate: '2026-12-09' },
          { id: 'm2', runId: 'demo-run-m2', title: 'Согласование договора', meetingDate: '2026-12-08' },
        ],
      })
    }
    if (path === '/api/runs/demo-run-m1') {
      return response({ ...base, runId: 'demo-run-m1', meetingId: 'm1', meetingTitle: 'Планёрка по смете' })
    }
    throw Error(path)
  })
  render(
    React.createElement(LiveProtocol, {
      boardUrl: '/meetings-board',
      context: {
        basePath: '/meetings-protocol',
        services: {
          listMeetings: () => api<{ meetings: ProtocolMeetingItem[] }>('/runs').then((d) => d.meetings ?? []),
        },
      },
    }),
  )
  const picker = await screen.findByLabelText('Сохранённые встречи')
  expect(screen.getByRole('link', { name: 'Открыть доску' }).getAttribute('href')).toBe('/meetings-board')
  fireEvent.click(picker)
  fireEvent.click(screen.getByRole('option', { name: /Планёрка/ }))
  await screen.findByRole('heading', { name: 'Планёрка по смете' })
  expect(window.location.search).toBe('?runId=demo-run-m1')
})

test('opening a recent meeting shows its saved mode and local date', async () => {
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs/run-live') {
      return response({
        ...base,
        runId: 'run-live',
        mode: 'live',
        meetingTitle: 'Планёрка по смете',
        meetingDate: '2026-12-09',
        timeZone: 'Europe/Moscow',
      })
    }
    throw Error(path)
  })
  render(
    React.createElement(LiveProtocol, {
      context: {
        embedded: true,
        services: {
          listMeetings: async () => [
            {
              id: 'm1',
              runId: 'run-live',
              title: 'Планёрка по смете',
              meetingDate: '2026-12-09',
              actionCount: 2,
              publishedCount: 1,
            },
          ],
        },
      },
    }),
  )
  const modeSelect = await screen.findByLabelText('Способ разбора')
  fireEvent.click(modeSelect)
  expect(document.body.textContent).not.toMatch(/Ручной разбор/)
  expect(screen.getByRole('option', { name: 'Авторазбор' })).toBeTruthy()
  fireEvent.click(screen.getByRole('option', { name: 'По репликам' }))
  expect(modeSelect.textContent).toBe('По репликам')
  expect(screen.getByText('Как это работает')).toBeTruthy()

  const recentBtn = await screen.findByRole('button', { name: /Планёрка по смете/ })
  fireEvent.click(recentBtn)

  await screen.findByRole('heading', { name: 'Планёрка по смете' })
  expect(screen.getByText('9 декабря 2026 · Москва · Авторазбор')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/GigaChat|Europe\/Moscow/)
})

test('disabling automatic parsing explains the restriction and submits a manual draft', async () => {
  const submitted: CreateCommand[] = []
  fetchMock.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs') {
      submitted.push(readBody(options))
      return response(base)
    }
    throw Error(path)
  })

  const store = createProtocolStore({ aiParseEnabled: false })
  render(
    <ProtocolEmotionProvider>
      <Provider store={store}>
        <LiveProtocol
          aiParseEnabled={false}
          context={{
            services: {
              listMeetings: async () => [
                { id: 'meet1', runId: 'run1', title: 'Планёрка', meetingDate: '2026-12-11' },
              ],
            },
          }}
        />
      </Provider>
    </ProtocolEmotionProvider>,
  )

  const modeSelect = await screen.findByLabelText('Способ разбора')
  expect(modeSelect.textContent).toBe('По репликам')
  fireEvent.click(modeSelect)
  expect(screen.getByRole('option', { name: 'По репликам' })).toBeTruthy()
  expect(screen.queryByRole('option', { name: 'Авторазбор' })).toBeNull()
  expect(
    screen.getByText('Авторазбор отключён в настройках стенда — используется разбор по репликам.'),
  ).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/GigaChat|PostgreSQL|IndexedDB/)
  expect(screen.getByRole('main', { name: 'Протокол встречи' })).toBeTruthy()

  fireEvent.keyDown(modeSelect, { key: 'Escape' })
  expect(modeSelect.textContent).toBe('По репликам')

  fireEvent.change(screen.getByLabelText('Расшифровка'), { target: { value: 'Отправить смету.' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна, Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
  await screen.findByRole('article', { name: 'Отправить смету' })

  expect(submitted).toEqual([expect.objectContaining({ mode: 'manual', transcript: 'Отправить смету.' })])
})

test('embedded context renders section with zero nested main elements and honors context.flags.aiParse=false', async () => {
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/session') return response({ ok: true })
    throw Error(path)
  })
  render(
    React.createElement(LiveProtocol, {
      context: {
        embedded: true,
        basePath: '/meetings-intake',
        flags: { aiParse: false },
      },
    }),
  )
  await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')
  expect(screen.queryByRole('main')).toBeNull()
  expect(screen.getByRole('region', { name: 'Протокол встречи' })).toBeTruthy()
  expect(
    screen.getByText('Авторазбор отключён в настройках стенда — используется разбор по репликам.'),
  ).toBeTruthy()
})

test('meeting date is keyboard accessible and required fields explain disabled submission', async () => {
  fetchMock.mockResolvedValue(response({ ok: true }))
  render(React.createElement(LiveProtocol))
  const date = await screen.findByLabelText('Дата встречи')
  expect(screen.getByText("Вставьте расшифровку встречи.")).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Создать черновик' }).getAttribute('aria-disabled')).toBe('true')
  expect(screen.queryByText('Загрузить аудио')).toBeNull()
  fireEvent.click(date)
  const grid = screen.getByRole('grid')
  expect(within(grid).getAllByRole('columnheader')[0].textContent?.toLowerCase()).toBe('пн')
  fireEvent.keyDown(grid, { key: 'ArrowRight' })
  fireEvent.keyDown(grid, { key: 'Enter' })
  expect(date.textContent).toBe('12 декабря 2026')
  expect(screen.queryByRole('dialog')).toBeNull()
})

test.each<NonNullable<ProtocolContext['auth']>['role']>(['viewer', 'member', 'owner', 'lead'])('%s permissions apply to saved drafts', async role => {
  fetchMock.mockResolvedValue(response(base))
  render(React.createElement(LiveProtocol, { context: { auth: { role }, route: '/protocols/run1' } }))
  const card = within(await screen.findByRole('article', { name: 'Отправить смету' }))
  const readOnly = ['viewer', 'member'].includes(role)
  expect(card.getByLabelText<HTMLInputElement>('Формулировка').disabled).toBe(readOnly)
  expect(Boolean(screen.queryByText(/Только чтение/))).toBe(readOnly)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('authenticated 401 delegates to host without an anonymous request', async () => {
  fetchMock.mockResolvedValue(response({}, 401))
  const onUnauthorized = jest.fn()
  render(React.createElement(LiveProtocol, { context: { auth: { role: 'owner' }, route: '/protocols/run1', onUnauthorized } }))
  await screen.findByRole('alert')
  expect(onUnauthorized).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledWith('/api/runs/run1', expect.any(Object))
})

test('timeout preserves input and reports a safe error after showing progress', async () => {
  const { promise, reject } = deferred<ResponseStub>()
  fetchMock.mockReturnValue(promise)
  render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  const transcript = await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')
  fireEvent.change(transcript, { target: { value: 'Смета' } })
  const tags = screen.getByLabelText('Участники')
  fireEvent.change(tags, { target: { value: 'Анна' } })
  fireEvent.keyDown(tags, { key: 'Enter' })
  const button = screen.getByRole('button', { name: 'Создать черновик' })
  fireEvent.click(button)
  expect(button.getAttribute('aria-busy')).toBe('true')
  expect(screen.getByText(/GigaChat ищет поручения/)).toBeTruthy()
  act(() => { jest.advanceTimersByTime(5000) })
  expect(screen.getByText('Ждём черновик от сервиса…')).toBeTruthy()
  await act(async () => {
    reject(new DOMException('internal upstream message', 'TimeoutError'))
    await Promise.resolve()
  })
  expect((await screen.findByRole('alert')).textContent).toContain('Сервер не ответил вовремя')
  expect(transcript.value).toBe('Смета')
  expect(button.hasAttribute('aria-busy')).toBe(false)
})

test.each<NonNullable<ProtocolContext['auth']>['role'] | 'legacy'>(['owner', 'lead', 'legacy', 'member', 'viewer'])('audio entry for %s follows host permissions', async role => {
  fetchMock.mockResolvedValue(response({ ok: true }))
  const navigate = jest.fn()
  const auth: ProtocolContext['auth'] = role === 'legacy' ? { mode: 'legacy', role: 'viewer' } : { role }
  render(React.createElement(LiveProtocol, { context: { embedded: true, navigate, auth } }))
  await screen.findByText('Как это работает')
  const audioButton = { name: 'Загрузить аудио' }
  if (role === 'member' || role === 'viewer') {
    expect(screen.queryByRole('button', audioButton)).toBeNull()
    return
  }
  const upload = screen.getByRole('button', { ...audioButton, description: /встреч/i })
  fireEvent.click(upload)
  expect(navigate).toHaveBeenCalledWith('/meetings?source=audio')
})

test('host route with query keeps the new form hidden while fetching a draft', async () => {
  const { promise, resolve: finish } = deferred<ResponseStub>()
  fetchMock.mockReturnValue(promise)
  render(React.createElement(LiveProtocol, {
    context: { embedded: true, auth: { role: 'lead' }, route: '/protocols/run1?source=audio' },
  }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  expect(screen.getByText('Загружаем протокол…')).toBeTruthy()
  expect(screen.queryByText('Разбор расшифровки')).toBeNull()
  await act(async () => finish(response(base)))
  const card = within(await screen.findByRole('article', { name: 'Отправить смету' }))
  fireEvent.click(card.getByLabelText('Срок'))
  fireEvent.keyDown(card.getByRole('grid'), { key: 'ArrowRight' })
  fireEvent.keyDown(card.getByRole('grid'), { key: 'Enter' })
  expect(card.getByLabelText('Срок').textContent).toBe('12 декабря 2026')
})

test('keeps the form hidden while the initial meeting picker is pending', async () => {
  const { promise: list, resolve: finish } = deferred<ProtocolMeetingItem[]>()
  await act(async () => {
    render(React.createElement(LiveProtocol, {
      context: { embedded: true, auth: { role: 'owner' }, services: { listMeetings: () => list } },
    }))
  })
  expect(screen.queryByLabelText('Расшифровка')).toBeNull()
  await act(async () => { finish([]) })
  expect(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')).toBeTruthy()
})

test('editor can connect a spoken name to an eligible team account before publishing', async () => {
  const action = { ...base.actions[0], assignee:'Анна', dueDate:'2026-12-18' }
  const run = { ...base, actions:[action] }
  let answer: Fields | undefined
  fetchMock.mockImplementation(async (path, options) => {
    if (path === '/api/runs/run1') return response(run)
    if (path === '/api/team/members') return response({members:[
      {id:'m1', name:'Анна Петрова', role:'member'}, {id:'v1', name:'Анна', role:'viewer'}
    ]})
    if (path === '/api/runs/run1/answer') {
      answer = readBody<Fields>(options)
      return response({...run, revision:2, actions:[{...action, assigneeUserId:answer.assigneeUserId}]})
    }
    throw Error(path)
  })
  render(React.createElement(LiveProtocol, {context:{route:'/protocols/run1', auth:{role:'lead', user:{id:'lead1'}}}}))
  fireEvent.click(await screen.findByLabelText('Аккаунт в команде'))
  expect(screen.queryByRole('option', {name:'Анна'})).toBeNull()
  fireEvent.click(screen.getByRole('option', {name:'Анна Петрова'}))
  fireEvent.click(screen.getByRole('button',{name:'Сохранить правки'}))
  await screen.findByText('Правки сохранены.')
  expect(answer).toMatchObject({assignee:'Анна', assigneeUserId:'m1'})
})

test('renders agent verification metadata, clarificationHint, and relatedTask jump link', async () => {
  const navigate = jest.fn()
  const run = {
    ...base,
    mode: 'live',
    meetingTitle: 'Разбор релиза',
    agentMeta: {
      model: 'GigaChat-Max',
      chunks: 2,
      attempts: 3,
      repairs: 1,
      relatedMatches: 1,
      durationMs: 920,
    },
    actions: [
      {
        ...base.actions[0],
        assignee: 'Анна',
        dueDate: null,
        clarificationHint: 'Срок «как можно скорее» нельзя однозначно перевести в календарную дату.',
        relatedTask: {
          id: 'task-dup-42',
          title: 'Отправить клиенту обновлённую смету',
          status: 'in_progress',
          assignee: 'Анна',
          dueDate: '2026-12-15',
        },
      },
    ],
  }
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs/run1') return response(run)
    throw Error(path)
  })
  render(
    React.createElement(LiveProtocol, {
      context: { embedded: true, route: '/protocols/run1', navigate },
    }),
  )
  await screen.findByRole('heading', { name: 'Разбор релиза' })
  expect(
    screen.getByText('Цитаты проверены по расшифровке · фрагментов: 2 · автоисправлений: 1 · похожих на доске: 1'),
  ).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/GigaChat/)
  const card = within(await screen.findByRole('article', { name: 'Отправить смету' }))
  expect(
    card.getByText('Срок «как можно скорее» нельзя однозначно перевести в календарную дату.'),
  ).toBeTruthy()
  expect(card.getByText(/Возможный дубль на доске/)).toBeTruthy()
  expect(card.getByText('Отправить клиенту обновлённую смету')).toBeTruthy()
  expect(card.getByText('В работе · Анна · 15 декабря 2026')).toBeTruthy()
  fireEvent.click(card.getByRole('button', { name: 'Открыть задачу ↗' }))
  expect(navigate).toHaveBeenCalledWith('/board/tasks/task-dup-42')
})

function sseStreamResponse(chunks: (string | Uint8Array)[]) {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      }
      controller.close()
    },
  })
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) },
    body,
  }
}

test('streams live progress events from /api/runs/stream and renders progress steps before opening the run', async () => {
  const encoder = new TextEncoder()
  let streamController!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller
    },
  })
  const liveRun = {
    ...base,
    mode: 'live',
    meetingTitle: 'Разбор стрима',
    agentMeta: {
      model: 'GigaChat-Max',
      chunks: 2,
      attempts: 3,
      repairs: 1,
      relatedMatches: 0,
      tokens: { prompt: 120, completion: 45, total: 165 },
    },
  }
  const streamCalls: (CreationRequest & { options: RequestOptions })[] = []
  fetchMock.mockImplementation(async (path, options = {}) => {
    if (path === '/api/runs/stream') {
      streamCalls.push({ path, options, body: readBody(options) })
      return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) },
        body: stream,
      }
    }
    throw Error(path)
  })

  const ui = render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), {
    target: { value: 'Отправить смету.\nПодготовить макет.' },
  })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна, Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))

  await waitFor(() => expect(streamCalls).toHaveLength(1))
  expect(streamCalls[0].options.method).toBe('POST')
  expect(streamCalls[0].options.headers?.Accept).toBe('text/event-stream')
  expect(streamCalls[0].body.mode).toBe('live')
  expect(streamCalls[0].body.requestId).toBeTruthy()
  expect(screen.getByRole('progressbar')).toBeTruthy()

  const pushAndWait = async (chunk: string | Uint8Array, expectedText: string) => {
    await act(async () => {
      streamController.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      await Promise.resolve()
      await Promise.resolve()
    })
    await screen.findByRole('progressbar', { name: expectedText })
  }

  // A heartbeat and an incomplete frame must not advance the progress indicator.
  const planBytes = encoder.encode(': ping\n\nevent: progress\ndata: {"stage":"plan","chunks":2}\n\n')
  const splitAt = Math.floor(planBytes.length / 2)
  await act(async () => {
    streamController.enqueue(planBytes.slice(0, splitAt))
    await Promise.resolve()
  })
  await pushAndWait(planBytes.slice(splitAt), 'Подготовлено фрагментов: 2…')
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('15')
  expect(screen.queryByText(/GigaChat ищет поручения/)).toBeNull()

  await pushAndWait('event: progress\ndata: {"stage":"chunk_start","chunk":1,"total":2}\n\n', 'Разбираем фрагмент 1 из 2…')
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('20')

  await pushAndWait('event: progress\ndata: {"stage":"chunk_repair","chunk":1,"total":2}\n\n', 'Уточняем привязку цитат (фрагмент 1 из 2)…')

  await pushAndWait('event: progress\ndata: {"stage":"chunk_done","chunk":1,"total":2,"completed":1}\n\n', 'Готово фрагментов: 1 из 2…')
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('53')

  await pushAndWait('event: progress\ndata: {"stage":"finalize","chunks":2}\n\n', 'Сверяем поручения с доской команды…')
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('90')
  expect(screen.queryByRole('progressbar', { name: /GigaChat/i })).toBeNull()

  await act(async () => {
    streamController.enqueue(encoder.encode(`event: complete\ndata: ${JSON.stringify(liveRun)}\n\n`))
    streamController.close()
    await Promise.resolve()
  })

  await screen.findByRole('heading', { name: 'Разбор стрима' })
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(screen.getAllByRole('article')).toHaveLength(2)
  for (const action of liveRun.actions) {
    const card = within(screen.getByRole('article', { name: action.title }))
    expect(card.getByLabelText<HTMLInputElement>('Формулировка').value).toBe(action.title)
  }
  expect(screen.getByText('Цитаты проверены по расшифровке · фрагментов: 2 · автоисправлений: 1')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/GigaChat/)
  ui.unmount()
  history.replaceState(null, '', '/')
  fetchMock.mockImplementation(async path => {
    if (path === '/api/runs/run1') return response(liveRun)
    throw Error(path)
  })
  render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  await screen.findByRole('heading', { name: liveRun.meetingTitle })
  expect(fetchMock).toHaveBeenCalledWith('/api/runs/run1', expect.objectContaining({ method: 'GET' }))
})

test('falls back to POST /api/runs when /api/runs/stream returns 404', async () => {
  const calls: CreationRequest[] = []
  fetchMock.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    calls.push({ path, body: readBody(options) })
    if (path === '/api/runs/stream') return response({ detail: 'Not found' }, 404)
    if (path === '/api/runs') return response({ ...base, mode: 'live' })
    throw Error(path)
  })

  render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'Отправить смету.' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))

  await screen.findByRole('article', { name: 'Отправить смету' })
  expect(calls.map((c) => c.path)).toEqual(['/api/runs/stream', '/api/runs'])
  expect(calls[1].body.requestId).toBe(calls[0].body.requestId)
})

test('an SSE error preserves transcript and participants across reload', async () => {
  fetchMock.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs/stream') {
      return sseStreamResponse([
        'event: progress\ndata: {"stage":"plan","chunks":1}\n\n',
        'event: error\ndata: {"status":503,"code":"provider_timeout","detail":"Превышено время ожидания"}\n\n',
      ])
    }
    if (path === '/api/runs' && readBody(options).mode === 'manual') {
      return response(base)
    }
    throw Error(path)
  })

  const second = render(React.createElement(LiveProtocol))
  const transcript = await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')
  fireEvent.change(transcript, { target: { value: 'Важная расшифровка встречи' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('GigaChat сейчас недоступен. Повторите или выберите разбор без модели.')
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(transcript.value).toBe('Важная расшифровка встречи')
  second.unmount()

  render(React.createElement(LiveProtocol))
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')).value).toBe('Важная расшифровка встречи')
  expect(screen.getByText('Олег')).toBeTruthy()
})

test('falls back when stream body is missing', async () => {
  const requests: CreationRequest[] = []
  fetchMock.mockImplementation(async (path, options = {}) => {
    if (path === '/api/runs/stream') {
      requests.push({ path, body: readBody(options) })
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/event-stream' },
      }
    }
    if (path === '/api/runs') {
      requests.push({ path, body: readBody(options) })
      return response({ ...base, mode: 'live' })
    }
    throw Error(path)
  })

  render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'Тест без потока' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))

  await screen.findByRole('article', { name: 'Отправить смету' })
  expect(requests.map((r) => r.path)).toEqual(['/api/runs/stream', '/api/runs'])
  expect(requests[1].body.requestId).toBe(requests[0].body.requestId)
})

test('reload replays a pending request after a mid-stream disconnect', async () => {
  const encoder = new TextEncoder()
  const replayCalls: CreationRequest[] = []
  fetchMock.mockImplementation(async (path, options = {}) => {
    if (path === '/api/runs/stream') {
      replayCalls.push({ path, body: readBody(options) })
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/event-stream' },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('event: progress\ndata: {"stage":"plan","chunks":1}\n\n'))
            controller.error(new TypeError('network lost mid-stream'))
          },
        }),
      }
    }
    if (path === '/api/runs') {
      replayCalls.push({ path, body: readBody(options) })
      return response({ ...base, mode: 'live' })
    }
    if (path === '/api/runs/run1') return response({ ...base, mode: 'live' })
    throw Error(path)
  })

  const second = render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'Прерванный поток' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))

  await screen.findByRole('alert')
  expect(replayCalls[0].body.requestId).toBeTruthy()
  second.unmount()

  render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  await screen.findByRole('article', { name: 'Отправить смету' })
  expect(replayCalls.map((c) => c.path)).toEqual(['/api/runs/stream', '/api/runs'])
  expect(replayCalls[1].body).toEqual(replayCalls[0].body)
})

test('normalizes rejected res.text() on /api/runs/stream into a safe Russian ApiError without leaking raw browser errors', async () => {
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/runs/stream') {
      return {
        ok: false,
        status: 502,
        headers: { get: () => 'application/json' },
        text: async () => {
          throw new TypeError('Failed to read upstream body stream at http://internal.host')
        },
      }
    }
    throw Error(path)
  })

  const first = render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'Проверка чтения тела' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))

  const networkAlert = await screen.findByRole('alert')
  expect(networkAlert.textContent).toBe('Нет связи с сервером. Проверьте подключение и повторите.')
  expect(networkAlert.textContent).not.toMatch(/TypeError|internal\.host|Failed to read/)
  first.unmount()

  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/runs/stream') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => {
          throw new DOMException('The user aborted a request.', 'AbortError')
        },
      }
    }
    throw Error(path)
  })

  render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'Проверка отмены тела' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))

  const abortAlert = await screen.findByRole('alert')
  expect(abortAlert.textContent).toBe('Запрос отменён.')
  expect(abortAlert.textContent).not.toMatch(/AbortError|aborted a request/)
})

test('preserves a split Cyrillic character in the final SSE frame without a trailing newline', async () => {
  const originalTextDecoder = Object.getOwnPropertyDescriptor(globalThis, 'TextDecoder')
  Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true })
  try {
    const encoder = new TextEncoder()
    const liveRun = { ...base, mode: 'live', meetingTitle: 'Проверка TextDecoder' }
    const frame = `event: complete\ndata: ${JSON.stringify(liveRun)}`
    const splitPoint = encoder.encode(frame.slice(0, frame.indexOf(liveRun.meetingTitle))).length + 1
    const bytes = encoder.encode(frame)
    fetchMock.mockImplementation(async (path) => {
      if (path !== '/api/runs/stream') throw Error(path)
      return sseStreamResponse([bytes.slice(0, splitPoint), bytes.slice(splitPoint)])
    })

    render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
    fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'Отправить смету.' } })
    fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
    fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))

    await screen.findByRole('heading', { name: 'Проверка TextDecoder' })
    expect(screen.getAllByRole('article')).toHaveLength(liveRun.actions.length)
    for (const action of liveRun.actions) {
      const card = within(screen.getByRole('article', { name: action.title }))
      expect(card.getByLabelText<HTMLInputElement>('Формулировка').value).toBe(action.title)
    }
  } finally {
    if (originalTextDecoder) {
      Object.defineProperty(globalThis, 'TextDecoder', originalTextDecoder)
    } else {
      Reflect.deleteProperty(globalThis, 'TextDecoder')
    }
  }
})

test('deduplicates participants case-insensitively and auto-matches team accounts regardless of case', async () => {
  let submitted: CreateCommand | undefined
  fetchMock.mockImplementation(async (path, options) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs') {
      submitted = readBody<CreateCommand>(options)
      return response({
        ...base,
        participants: submitted.participants,
        actions: [{ ...base.actions[0], assignee: 'АННА', dueDate: '2026-12-18' }],
      })
    }
    if (path === '/api/team/members') {
      return response({ members: [{ id: 'm1', name: 'Анна', role: 'member' }] })
    }
    throw Error(path)
  })

  render(React.createElement(LiveProtocol, {
    context: { auth: { role: 'lead', user: { id: 'lead1' } } },
    aiParseEnabled: false,
  }))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), { target: { value: 'АННА: Отправлю смету.' } })
  const participantsInput = screen.getByLabelText('Участники')
  fireEvent.change(participantsInput, { target: { value: 'Анна, АННА' } })
  fireEvent.keyDown(participantsInput, { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))

  await screen.findByRole('heading', { name: 'Отправить смету' })
  expect(submitted?.participants).toEqual(['Анна'])
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/team/members', expect.any(Object)))
  expect(screen.queryByLabelText('Аккаунт в команде')).toBeNull()
})

test('a direct draft stays editable while the optional picker resolves', async () => {
  const { promise: list, resolve: finish } = deferred<ProtocolMeetingItem[]>()
  fetchMock.mockImplementation(async path => {
    if (path === '/api/runs/run1') return response(base)
    throw Error(path)
  })
  render(React.createElement(LiveProtocol, { context: {
    route: '/protocols/run1', embedded: true, auth: { role: 'owner' }, services: { listMeetings: () => list },
  } }))
  const field = await screen.findByDisplayValue<HTMLInputElement>(base.actions[0].title)
  field.focus()
  fireEvent.change(field, {target:{value:'Правки'}})
  await act(async () => finish([{id:'meet1',runId:'run1',title:'Встреча',meetingDate:base.meetingDate}]))
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe('Правки')
})

test('registryOnly embedded mode renders filterable protocol registry and navigates to /meetings', async () => {
  const navigate = jest.fn()
  const listMeetings = jest.fn().mockResolvedValue([
    { id: 'm1', runId: 'r1', title: 'Планёрка по смете', meetingDate: '2026-12-11', phase: 'review', actionCount: 2, publishedCount: 1 },
    { id: 'm2', runId: 'r2', title: 'Ретро спринта', meetingDate: '2026-12-10', phase: 'published', actionCount: 1, publishedCount: 1 },
  ])
  render(React.createElement(LiveProtocol, {
    context: {
      embedded: true,
      registryOnly: true,
      route: '/protocols',
      auth: { role: 'owner' },
      navigate,
      services: { listMeetings },
    },
  }))
  await screen.findByText('Планёрка по смете')
  expect(screen.queryByLabelText('Расшифровка')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Опубликованы' }))
  expect(screen.queryByText('Планёрка по смете')).toBeNull()
  expect(screen.getByText('Ретро спринта')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '+ Новая встреча' }))
  expect(navigate).toHaveBeenCalledWith('/meetings')
})

function renderEditableRun(notes: Partial<Pick<Run, 'decisions' | 'openQuestions'>> = {}) {
  const navigate = jest.fn()
  let current: Run = {
    ...base,
    actions: [
      { ...base.actions[0], assignee: 'Анна', dueDate: '2026-12-15' },
      { ...base.actions[1], assignee: 'Олег', dueDate: '2026-12-16' },
    ],
    ...notes,
  }
  let published: { id: string; title: string }[] = []
  fetchMock.mockImplementation(async (path, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase()
    if (path === '/api/runs/run1' && method === 'GET') return response(current)
    if (path === '/api/runs/run1/actions' && method === 'POST') {
      const body = readBody<Fields>(opts)
      current = {
        ...current,
        revision: current.revision + 1,
        actions: [...current.actions, { id: 'a3', title: body.title, assignee: body.assignee, dueDate: body.dueDate, segmentId: '', quote: '', taskId: null }],
      }
      return response(current)
    }
    if (path === '/api/runs/run1/actions/a2/dismiss' && method === 'POST') {
      const body = readBody<{ dismissed: boolean }>(opts)
      current = {
        ...current,
        revision: current.revision + 1,
        actions: current.actions.map(a => a.id === 'a2' ? { ...a, dismissed: body.dismissed || undefined } : a),
      }
      return response(current)
    }
    if (path === '/api/runs/run1/decisions/d1' && method === 'PATCH') {
      const body = readBody<{ text: string }>(opts)
      current = { ...current, revision: current.revision + 1, decisions: [{ id: 'd1', text: body.text, segmentId: 's1' }] }
      return response(current)
    }
    if (path.startsWith('/api/runs/run1/questions/q1') && method === 'DELETE') {
      current = { ...current, revision: current.revision + 1, openQuestions: [] }
      return response(current)
    }
    if (path === '/api/runs/run1/answer' && method === 'POST') {
      const body = readBody<Fields & { actionId: string }>(opts)
      current = {
        ...current,
        revision: current.revision + 1,
        actions: current.actions.map(a => a.id === body.actionId ? { ...a, title: body.title, assignee: body.assignee, dueDate: body.dueDate } : a),
      }
      return response(current)
    }
    if (path === '/api/runs/run1/publish' && method === 'POST') {
      const body = readBody<PublishCommand>(opts)
      published = current.actions
        .filter(action => body.proposalIds.includes(action.id))
        .map(({ id, title }) => ({ id, title }))
      current = {
        ...current,
        revision: current.revision + 1,
        actions: current.actions.map(a => body.proposalIds.includes(a.id) ? { ...a, taskId: 'task-' + a.id } : a),
      }
      return response({ run: current, taskIds: body.proposalIds.map(id => 'task-' + id) })
    }
    throw Error(`${method} ${path}`)
  })

  render(React.createElement(LiveProtocol, {
    context: { embedded: true, route: '/protocols/run1', auth: { role: 'owner' }, navigate },
  }))
  return { navigate, publishedActions: () => published }
}

test('a dismissed action can be restored without losing its assignee', async () => {
  renderEditableRun()
  const action = { name: 'Подготовить макет' }
  const card = await screen.findByRole('article', action)
  fireEvent.click(within(card).getByRole('button', { name: 'Не поручение' }))
  const rejected = await screen.findByText(/Отклонённые предложения \(/)
  expect(screen.queryByRole('article', action)).toBeNull()
  expect(screen.getByRole('article', { name: 'Отправить смету' })).toBeTruthy()
  fireEvent.click(rejected)
  fireEvent.click(screen.getByRole('button', { name: 'Вернуть' }))
  const restored = await screen.findByRole('article', action)
  expect(within(restored).getByLabelText('Исполнитель').textContent).toContain('Олег')
})

test('adding a manual action makes the submitted title available for editing', async () => {
  renderEditableRun()
  fireEvent.click(await screen.findByRole('button', { name: '+ Добавить поручение' }))
  fireEvent.change(screen.getByLabelText(/Формулировка поручения/), { target: { value: 'Согласовать договор' } })
  fireEvent.click(screen.getByRole('button', { name: 'Добавить' }))
  const card = await screen.findByRole('article', { name: 'Согласовать договор' })
  expect(within(card).getByDisplayValue('Согласовать договор')).toBeTruthy()
})

test('deleting a question removes its text from the protocol', async () => {
  renderEditableRun({ openQuestions: [{ id: 'q1', text: 'Кто ведёт демо?', segmentId: 's1' }] })
  await screen.findByText('Кто ведёт демо?')
  fireEvent.click(screen.getByRole('button', { name: 'Удалить' }))
  await screen.findByText('Открытый вопрос удалён.')
  expect(screen.queryByText('Кто ведёт демо?')).toBeNull()
})

test('editing a decision replaces the previous wording with the saved text', async () => {
  renderEditableRun({ decisions: [{ id: 'd1', text: 'Фиксируем релиз', segmentId: 's1' }] })
  await screen.findByText('Фиксируем релиз')
  fireEvent.click(screen.getByRole('button', { name: 'Изменить' }))
  fireEvent.change(await screen.findByDisplayValue('Фиксируем релиз'), { target: { value: 'Переносим релиз' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await screen.findByText('Решение обновлено.')
  expect(screen.queryByDisplayValue('Переносим релиз')).toBeNull()
  const patch = fetchMock.mock.calls.find(([path, opts]) =>
    path === '/api/runs/run1/decisions/d1' && opts.method === 'PATCH')
  if (!patch) throw new Error('Missing decision update')
  expect(readBody<unknown>(patch[1])).toMatchObject({
    expectedRevision: base.revision, requestId: expect.any(String), text: 'Переносим релиз', segmentId: 's1',
  })
  expect(screen.getByText('Переносим релиз')).toBeTruthy()
  expect(screen.queryByText('Фиксируем релиз')).toBeNull()
})

test('a failed decision update keeps the draft available for retry', async () => {
  renderEditableRun({ decisions: [{ id: 'd1', text: 'Фиксируем релиз', segmentId: 's1' }] })
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить' }))
  fireEvent.change(screen.getByDisplayValue('Фиксируем релиз'), { target: { value: 'Переносим релиз' } })
  const originalFetch = fetchMock.getMockImplementation()!
  fetchMock.mockImplementationOnce(async (path, options = {}) =>
    path === '/api/runs/run1/decisions/d1' ? response({ detail: 'Проверьте формулировку' }, 400) : originalFetch(path, options),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await screen.findByText(/Проверьте формулировку/)
  expect(screen.queryByText('Решение обновлено.')).toBeNull()
  expect(screen.getByDisplayValue<HTMLTextAreaElement>('Переносим релиз').value).toBe('Переносим релиз')
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await screen.findByText('Решение обновлено.')
  expect(screen.queryByDisplayValue('Переносим релиз')).toBeNull()
  expect(screen.getByText('Переносим релиз')).toBeTruthy()
})

test('publishing saves pending edits first and opens only the selected task on the board', async () => {
  const { navigate, publishedActions } = renderEditableRun()
  const card = within(await screen.findByRole('article', { name: 'Отправить смету' }))
  const title = 'Отправить обновлённую смету'
  fireEvent.change(card.getByLabelText('Формулировка'), { target: { value: title } })
  fireEvent.click(card.getByRole('checkbox', { name: 'Выбрать к публикации' }))
  fireEvent.click(screen.getByRole('button', { name: 'Опубликовать выбранные' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть на доске ↗' }))
  expect(publishedActions()).toEqual([{ id: 'a1', title }])
  expect(navigate).toHaveBeenCalledWith('/board/tasks/task-a1')
})

test('402 plan_limit_exceeded shows Настроить тариф button navigating to /team', async () => {
  const navigate = jest.fn()
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/runs') return { ok: true, status: 200, json: async () => ({ meetings: [] }) }
    if (path === '/api/runs/stream') {
      const payload = {
        detail: 'Лимит авторазборов тарифа Free (3 в месяц) исчерпан.',
        code: 'plan_limit_exceeded',
      }
      return {
        ok: false,
        status: 402,
        text: async () => JSON.stringify(payload),
        json: async () => payload,
      }
    }
    throw Error(path)
  })

  render(React.createElement(LiveProtocol, {
    context: { embedded: true, auth: { role: 'owner' }, navigate },
  }))
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), {
    target: { value: 'Анна: Подготовить смету.' },
  })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))

  await screen.findByText('Лимит авторазборов тарифа Free (3 в месяц) исчерпан.')
  const planBtn = screen.getByRole('button', { name: 'Настроить тариф' })
  fireEvent.click(planBtn)
  expect(navigate).toHaveBeenCalledWith('/team')
})

test('unmounting or aborting context.signal during in-flight run never calls navigate or onChanged', async () => {
  for (const trigger of ['unmount', 'abort'] as const) {
    localStorage.clear()
    sessionStorage.clear()
    fetchMock.mockReset()
    const pending = deferred<ResponseStub>()
    fetchMock.mockImplementation(async (path) => {
      if (path === '/api/runs') return pending.promise
      throw Error(path)
    })
    const navigate = jest.fn()
    const onChanged = jest.fn()
    const controller = new AbortController()
    const ui = render(
      React.createElement(LiveProtocol, {
        aiParseEnabled: false,
        context: {
          embedded: true,
          auth: { role: 'lead', team: { id: 'team-a' }, user: { id: 'u1' } },
          navigate,
          onChanged,
          signal: controller.signal,
        },
      }),
    )
    fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), {
      target: { value: 'Отправить смету.' },
    })
    fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
    fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/runs', expect.any(Object)))

    if (trigger === 'unmount') {
      ui.unmount()
    } else {
      await act(async () => {
        controller.abort()
      })
    }
    await act(async () => {
      pending.resolve(response(base))
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(navigate).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
    expect(localStorage.getItem(resolveActiveRunKey({ team: { id: 'team-a' }, user: { id: 'u1' } }))).toBeNull()
    if (trigger === 'abort') ui.unmount()
  }
})

test('scopes activeRunKey by team and user so switching teams does not resume another team run', async () => {
  const teamAAuth = { role: 'lead' as const, team: { id: 'team-a' }, user: { id: 'u1' } }
  const teamBAuth = { role: 'lead' as const, team: { id: 'team-b' }, user: { id: 'u1' } }
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/runs') return response(base)
    if (path === '/api/runs/run1') return response(base)
    throw Error(path)
  })

  const uiA = render(
    React.createElement(LiveProtocol, {
      aiParseEnabled: false,
      context: { embedded: true, auth: teamAAuth },
    }),
  )
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), {
    target: { value: 'Отправить смету.' },
  })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
  await screen.findByRole('article', { name: 'Отправить смету' })
  expect(localStorage.getItem(resolveActiveRunKey(teamAAuth))).toBe('run1')
  expect(localStorage.getItem(activeRunKey)).toBeNull()
  uiA.unmount()

  fetchMock.mockClear()
  render(
    React.createElement(LiveProtocol, {
      aiParseEnabled: false,
      context: { embedded: true, auth: teamBAuth },
    }),
  )
  await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')
  expect(fetchMock).not.toHaveBeenCalledWith('/api/runs/run1', expect.any(Object))
})

test('double-clicking publish fires only one POST and 403/409/500 errors preserve checkboxes and edits', async () => {
  const readyRun: Run = {
    ...base,
    actions: [
      { ...base.actions[0], assignee: 'Анна', dueDate: '2026-12-15' },
      { ...base.actions[1], assignee: 'Олег', dueDate: '2026-12-16' },
    ],
  }

  // 1. Double-click deduplication while publish is in-flight
  const publishPending = deferred<ResponseStub>()
  let publishPosts = 0
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/runs/run1') return response(readyRun)
    if (path === '/api/runs/run1/publish') {
      publishPosts++
      return publishPending.promise
    }
    throw Error(path)
  })
  const firstUi = render(
    React.createElement(LiveProtocol, {
      context: { embedded: true, route: '/protocols/run1', auth: { role: 'owner' } },
    }),
  )
  const cardA = within(await screen.findByRole('article', { name: 'Отправить смету' }))
  fireEvent.click(cardA.getByRole('checkbox', { name: 'Выбрать к публикации' }))
  const publishBtn = screen.getByRole('button', { name: 'Опубликовать выбранные' })
  fireEvent.click(publishBtn)
  fireEvent.click(publishBtn)
  await waitFor(() => expect(publishPosts).toBe(1))
  await act(async () => {
    publishPending.resolve(
      response({
        run: {
          ...readyRun,
          revision: 2,
          actions: [{ ...readyRun.actions[0], taskId: 'task-1' }, readyRun.actions[1]],
        },
        taskIds: ['task-1'],
      }),
    )
    await Promise.resolve()
  })
  await cardA.findByText('Опубликовано')
  expect(publishPosts).toBe(1)
  firstUi.unmount()

  // 2. 403, 409, and 500 publish errors preserve selected checkboxes and unsaved sibling edits
  for (const status of [403, 409, 500] as const) {
    localStorage.clear()
    sessionStorage.clear()
    fetchMock.mockReset()
    let getCount = 0
    fetchMock.mockImplementation(async (path) => {
      if (path === '/api/runs/run1') {
        getCount++
        return response({ ...readyRun, revision: getCount })
      }
      if (path === '/api/runs/run1/publish') {
        return response({ detail: `Ошибка ${status}` }, status)
      }
      throw Error(path)
    })
    const ui = render(
      React.createElement(LiveProtocol, {
        context: { embedded: true, route: '/protocols/run1', auth: { role: 'owner' } },
      }),
    )
    const firstCard = within(await screen.findByRole('article', { name: 'Отправить смету' }))
    const secondCard = within(screen.getByRole('article', { name: 'Подготовить макет' }))
    const secondTitle = secondCard.getByLabelText<HTMLInputElement>('Формулировка')
    fireEvent.change(secondTitle, { target: { value: `Правка для ${status}` } })
    const checkbox = firstCard.getByRole('checkbox', { name: 'Выбрать к публикации' })
    fireEvent.click(checkbox)
    expect(checkbox.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать выбранные' }))
    await screen.findByRole('alert')
    expect(secondCard.getByLabelText<HTMLInputElement>('Формулировка').value).toBe(`Правка для ${status}`)
    expect(firstCard.getByRole('checkbox', { name: 'Выбрать к публикации' }).getAttribute('aria-checked')).toBe('true')
    ui.unmount()
  }
})

test('restricted storage throwing SecurityError does not crash mount or mutations', async () => {
  const originalLocal = Object.getOwnPropertyDescriptor(window, 'localStorage')
  const originalSession = Object.getOwnPropertyDescriptor(window, 'sessionStorage')
  const deny = () => {
    throw new DOMException('Storage access denied', 'SecurityError')
  }
  Object.defineProperty(window, 'localStorage', { configurable: true, get: deny })
  Object.defineProperty(window, 'sessionStorage', { configurable: true, get: deny })
  try {
    let runState: Run = {
      ...base,
      actions: [{ ...base.actions[0], assignee: 'Анна', dueDate: '2026-12-15' }],
    }
    fetchMock.mockImplementation(async (path) => {
      if (path === '/api/runs') return response(runState)
      if (path === '/api/runs/run1/publish') {
        runState = { ...runState, revision: 2, actions: [{ ...runState.actions[0], taskId: 'task-1' }] }
        return response({ run: runState, taskIds: ['task-1'] })
      }
      throw Error(path)
    })
    render(
      React.createElement(LiveProtocol, {
        aiParseEnabled: false,
        context: { embedded: true, auth: { role: 'owner', team: { id: 't1' }, user: { id: 'u1' } } },
      }),
    )
    fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), {
      target: { value: 'Отправить смету.' },
    })
    fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
    fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
    const card = within(await screen.findByRole('article', { name: 'Отправить смету' }))
    fireEvent.click(card.getByRole('checkbox', { name: 'Выбрать к публикации' }))
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать выбранные' }))
    await card.findByText('Опубликовано')
  } finally {
    if (originalLocal) Object.defineProperty(window, 'localStorage', originalLocal)
    if (originalSession) Object.defineProperty(window, 'sessionStorage', originalSession)
  }
})

test('ignores a host Redux store that does not contain the protocol slice during interactions', async () => {
  fetchMock.mockImplementation(async (path, init) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs' && init?.method === 'POST') return response(base)
    if (path === '/api/runs') return response({ meetings: [{ id: 'm1', runId: 'run1', title: 'Встреча', meetingDate: '2026-12-11', actionCount: 1 }] })
    return response({ ok: true })
  })
  const foreignStore = configureStore({
    reducer: {
      hostOnly: (state = { ok: true }) => state,
    },
  })
  render(
    <Provider store={foreignStore}>
      <LiveProtocol context={{ embedded: true, auth: { role: 'owner' }, flags: { aiParse: false } }} />
    </Provider>,
  )
  const transcript = await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка')
  fireEvent.change(transcript, { target: { value: 'Отправить смету.' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
  expect(await screen.findByRole('article', { name: 'Отправить смету' })).toBeTruthy()
  expect(foreignStore.getState()).toEqual({ hostOnly: { ok: true } })
})

test('aborting context.signal while mounted clears Redux busy state and allows subsequent actions on fresh signal', async () => {
  const pending = deferred<ResponseStub>()
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/runs') return pending.promise
    throw Error(path)
  })
  const firstController = new AbortController()
  const secondController = new AbortController()
  const { rerender } = render(
    React.createElement(LiveProtocol, {
      aiParseEnabled: false,
      context: { embedded: true, auth: { role: 'owner', team: { id: 't1' }, user: { id: 'u1' } }, signal: firstController.signal },
    }),
  )
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>('Расшифровка'), {
    target: { value: 'Отправить смету.' },
  })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  const submit = screen.getByRole('button', { name: 'Создать черновик' })
  fireEvent.click(submit)
  await waitFor(() => expect(submit.getAttribute('aria-disabled')).toBe('true'))

  await act(async () => {
    firstController.abort()
  })
  expect(submit.getAttribute('aria-disabled')).not.toBe('true')

  // Switching to a fresh signal allows submitting cleanly
  sessionStorage.clear()
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/runs' || path === '/api/runs/run1') return response(base)
    throw Error(path)
  })
  rerender(
    React.createElement(LiveProtocol, {
      aiParseEnabled: false,
      context: { embedded: true, auth: { role: 'owner', team: { id: 't1' }, user: { id: 'u1' } }, signal: secondController.signal },
    }),
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Создать черновик' }))
  expect(await screen.findByRole('article', { name: 'Отправить смету' })).toBeTruthy()
})

test('ensureSession aborting caller A does not abort concurrent caller B on the shared /session request', async () => {
  sessionStorage.clear()
  const pending = deferred<ResponseStub>()
  fetchMock.mockImplementation(async (path) => {
    if (path === 'https://shared-session.test/api/session') return pending.promise
    throw Error(path)
  })
  const ctrlA = new AbortController()
  const ctrlB = new AbortController()
  const callA = ensureSession(true, 'https://shared-session.test/api', ctrlA.signal)
  const callB = ensureSession(false, 'https://shared-session.test/api', ctrlB.signal)
  ctrlA.abort()
  await expect(callA).rejects.toMatchObject({ kind: 'aborted' })
  pending.resolve(response({ ok: true, sessionToken: 'tok-shared-1' }))
  await expect(callB).resolves.toBe('tok-shared-1')
})
