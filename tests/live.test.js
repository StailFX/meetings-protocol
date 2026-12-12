/** @jest-environment jsdom */
const React = require('react')
Object.defineProperty(global, 'crypto', { value: require('node:crypto').webcrypto, configurable: true })
global.TextEncoder = require('node:util').TextEncoder
const { render, screen, within, fireEvent, waitFor } = require('@testing-library/react')
const LiveProtocol = require('../src/LiveProtocol').default
const { setApiBaseUrl, sessionTokenKey } = require('../src/protocolApi')

const base = {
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
function response(data, status = 200) {
  return { ok: status < 400, status, json: async () => data }
}
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  setApiBaseUrl(undefined)
  history.replaceState(null, '', '/')
  global.fetch = jest.fn()
})
afterEach(() => {
  setApiBaseUrl(undefined)
  delete global.fetch
})

test('creates a manual run, saves one answer, restores the server revision and publishes only the selected ready proposal', async () => {
  let run = JSON.parse(JSON.stringify(base))
  let published
  fetch.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs') {
      const body = JSON.parse(options.body)
      expect(body.mode).toBe('manual')
      expect(body.participants).toEqual(['Анна', 'Олег'])
      expect(body.transcript).toContain('смету')
      return response(run)
    }
    if (path === '/api/runs/run1') return response(run)
    if (path.endsWith('/answer')) {
      const body = JSON.parse(options.body)
      expect(body.expectedRevision).toBe(1)
      run = {
        ...run,
        revision: 2,
        actions: [{ ...run.actions[0], assignee: body.assignee, dueDate: body.dueDate }, run.actions[1]],
      }
      return response(run)
    }
    if (path.endsWith('/publish')) {
      published = JSON.parse(options.body)
      run = { ...run, revision: 3, actions: [{ ...run.actions[0], taskId: 'task1' }, run.actions[1]] }
      return response({ run, taskIds: ['task1'] })
    }
    throw Error(path)
  })
  const ui = render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText('Расшифровка'), {
    target: { value: 'Отправить смету.\nПодготовить макет.' },
  })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна, Олег' } })
  fireEvent.change(screen.getByLabelText('Способ разбора'), { target: { value: 'manual' } })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
  let card = within((await screen.findAllByRole('article'))[0])
  fireEvent.change(card.getByLabelText('Исполнитель'), { target: { value: 'Анна' } })
  fireEvent.change(card.getByLabelText('Срок'), { target: { value: '2026-12-15' } })
  fireEvent.click(card.getByRole('button', { name: 'Сохранить правки' }))
  await card.findByText('Готово к публикации')
  ui.unmount()
  render(React.createElement(LiveProtocol))
  const cards = await screen.findAllByRole('article')
  card = within(cards[0])
  expect(card.getByLabelText('Срок').value).toBe('2026-12-15')
  expect(within(cards[1]).getByRole('checkbox').disabled).toBe(true)
  fireEvent.click(card.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: 'Опубликовать выбранные' }))
  await card.findByText('Опубликовано')
  expect(published.proposalIds).toEqual(['a1'])
  expect(published.expectedRevision).toBe(2)
  expect(published.requestId).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Открыть доску' })).toBeTruthy()
})

test('keeps unsaved input on revision conflict and shows current server values', async () => {
  history.replaceState(null, '', '/?runId=run1&segmentId=s1')
  let reads = 0
  fetch.mockImplementation(async (path) => {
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
  const card = within((await screen.findAllByRole('article'))[0])
  expect(card.getByText('Отправить смету.').closest('details').open).toBe(true)
  fireEvent.change(card.getByLabelText('Формулировка'), { target: { value: 'Моя версия' } })
  fireEvent.click(card.getByRole('button', { name: 'Сохранить правки' }))
  await waitFor(() => expect(card.getByText(/^Сейчас на сервере: Версия коллеги/)).toBeTruthy())
  expect(card.getByLabelText('Формулировка').value).toBe('Моя версия')
})

test('replays a lost creation receipt on reload, then resumes through GET on the next reload', async () => {
  const commands = []
  fetch.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs/run1') return response(base)
    commands.push(JSON.parse(options.body))
    if (commands.length === 1) return response({ detail: 'Upstream connection failed' }, 503)
    return response(base)
  })
  let ui = render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Первое поручение' } })
  const submit = screen.getByRole('button', { name: 'Создать черновик' })
  expect(submit.disabled).toBe(true)
  expect(screen.getByText(/Укажите хотя бы одного участника/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: ' , ; ' } })
  expect(submit.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.click(submit)
  await screen.findByRole('alert')
  ui.unmount()
  ui = render(React.createElement(LiveProtocol))
  await screen.findAllByRole('article')
  expect(commands).toHaveLength(2)
  expect(commands[1]).toEqual(commands[0])
  ui.unmount()
  render(React.createElement(LiveProtocol))
  await screen.findAllByRole('article')
  expect(commands).toHaveLength(2)
})

test('drops a definitively rejected creation and does not resubmit it on reload', async () => {
  let posts = 0
  fetch.mockImplementation(async (path) => {
    if (path === '/api/session') return response({ ok: true })
    posts++
    return response({ detail: 'Неверные поля' }, 422)
  })
  const ui = render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Текст встречи' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Неверные поля')
  ui.unmount()
  render(React.createElement(LiveProtocol))
  await screen.findByLabelText('Расшифровка')
  expect(posts).toBe(1)
})

test('allows an explicit manual submission after the live provider rejects a run', async () => {
  fetch.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (JSON.parse(options.body).mode === 'live')
      return response({ detail: 'Провайдер недоступен', code: 'provider_failed' }, 503)
    return response(base)
  })
  const first = render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Текст встречи' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Провайдер недоступен')
  first.unmount()
  render(React.createElement(LiveProtocol))
  expect((await screen.findByLabelText('Расшифровка')).value).toBe('Текст встречи')
  expect(screen.getByLabelText('Участники').value).toBe('Олег')
  fireEvent.change(screen.getByLabelText('Способ разбора'), { target: { value: 'manual' } })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
  await screen.findAllByRole('article')
})

test('cross-origin apiBaseUrl sends include credentials, X-Replica-Session token, retries GET on 401, and syncs embedded URLs', async () => {
  const token1 = 'a'.repeat(64)
  const token2 = 'b'.repeat(64)
  let sessionCalls = 0
  let getRunCalls = 0
  const calls = []
  fetch.mockImplementation(async (url, options = {}) => {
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
  const navigated = []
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
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Отправить смету.' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.change(screen.getByLabelText('Способ разбора'), { target: { value: 'manual' } })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
  await screen.findAllByRole('article')

  expect(sessionStorage.getItem(sessionTokenKey)).toBe(token1)
  expect(window.location.search).toBe('')
  expect(navigated).toEqual(['/protocols/run1'])
  const postCall = calls.find((c) => c.url === 'https://replica.readmepls.ru/api/runs')
  expect(postCall.options.credentials).toBe('include')
  expect(postCall.options.headers['X-Replica-Session']).toBe(token1)

  fireEvent.change(screen.getByLabelText('Сохранённые встречи'), { target: { value: 'run2' } })
  await screen.findByRole('heading', { name: 'Вторая встреча' })
  expect(navigated).toEqual(['/protocols/run1', '/protocols/run2'])
  expect(getRunCalls).toBe(2)
  expect(sessionStorage.getItem(sessionTokenKey)).toBe(token2)

  fireEvent.click(screen.getByRole('button', { name: 'Новая встреча' }))
  await screen.findByLabelText('Расшифровка')
  expect(navigated).toEqual(['/protocols/run1', '/protocols/run2', '/protocols'])
  expect(window.location.search).toBe('')
})

test('standalone mode loads saved meetings into the picker and honors boardUrl', async () => {
  const { api } = require('../src/protocolApi')
  fetch.mockImplementation(async (path) => {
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
          listMeetings: () => api('/runs').then((d) => d.meetings ?? []),
        },
      },
    }),
  )
  const picker = await screen.findByLabelText('Сохранённые встречи')
  expect(screen.getByRole('link', { name: 'Открыть доску' }).getAttribute('href')).toBe('/meetings-board')
  fireEvent.change(picker, { target: { value: 'demo-run-m1' } })
  await screen.findByRole('heading', { name: 'Планёрка по смете' })
  expect(window.location.search).toBe('?runId=demo-run-m1')
})

test('formats Russian hero metadata without AI jargon and opens a recent meeting from the side guide', async () => {
  fetch.mockImplementation(async (path) => {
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
  const optionLabels = Array.from(modeSelect.options).map((o) => o.textContent)
  expect(optionLabels).toEqual(['Авторазбор', 'По репликам'])
  expect(document.body.textContent).not.toMatch(/GigaChat|Ручной разбор/)
  expect(screen.getByText('Как это работает')).toBeTruthy()

  const recentBtn = await screen.findByRole('button', { name: /Планёрка по смете/ })
  fireEvent.click(recentBtn)

  await screen.findByRole('heading', { name: 'Планёрка по смете' })
  expect(screen.getByText('9 декабря 2026 · Москва · Авторазбор')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/GigaChat|Europe\/Moscow/)
})

test('aiParseEnabled={false} forces deterministic mode, shows Russian notice without jargon, and updates Redux store', async () => {
  const { Provider } = require('react-redux')
  const { createProtocolStore, selectAiParseEnabled, selectProvider, selectRuns, selectSelectedRunId } = require('../src/store')
  const { ProtocolEmotionProvider } = require('../src/theme')
  const submitted = []
  fetch.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs') {
      submitted.push(JSON.parse(options.body))
      return response(base)
    }
    throw Error(path)
  })

  const store = createProtocolStore({ aiParseEnabled: false })
  const { container } = render(
    React.createElement(
      ProtocolEmotionProvider,
      null,
      React.createElement(
        Provider,
        { store },
        React.createElement(LiveProtocol, {
          aiParseEnabled: false,
          context: {
            services: {
              listMeetings: async () => [
                { id: 'meet1', runId: 'run1', title: 'Планёрка', meetingDate: '2026-12-11' },
              ],
            },
          },
        }),
      ),
    ),
  )

  const modeSelect = await screen.findByLabelText('Способ разбора')
  expect(modeSelect.value).toBe('manual')
  expect(Array.from(modeSelect.options).map((o) => o.textContent)).toEqual(['По репликам'])
  expect(
    screen.getByText('Авторазбор отключён в настройках стенда — используется разбор по репликам.'),
  ).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/GigaChat|PostgreSQL|IndexedDB/)
  expect(container.querySelectorAll('main').length).toBe(1)

  fireEvent.change(modeSelect, { target: { value: 'live' } })
  expect(modeSelect.value).toBe('manual')
  expect(selectProvider(store.getState())).toBe('deterministic')
  expect(selectAiParseEnabled(store.getState())).toBe(false)

  fireEvent.change(screen.getByLabelText('Расшифровка'), { target: { value: 'Отправить смету.' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна, Олег' } })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
  await screen.findAllByRole('article')

  expect(submitted).toHaveLength(1)
  expect(submitted[0].mode).toBe('manual')
  expect(selectSelectedRunId(store.getState())).toBe('run1')
  expect(selectRuns(store.getState())).toHaveLength(1)
})

test('embedded context renders section with zero nested main elements and honors context.flags.aiParse=false', async () => {
  fetch.mockImplementation(async (path) => {
    if (path === '/api/session') return response({ ok: true })
    throw Error(path)
  })
  const { container } = render(
    React.createElement(LiveProtocol, {
      context: {
        embedded: true,
        basePath: '/meetings-intake',
        flags: { aiParse: false },
      },
    }),
  )
  await screen.findByLabelText('Расшифровка')
  expect(container.querySelectorAll('main').length).toBe(0)
  expect(container.querySelectorAll('section.replica-protocol.rp-embedded').length).toBe(1)
  expect(
    screen.getByText('Авторазбор отключён в настройках стенда — используется разбор по репликам.'),
  ).toBeTruthy()
})
