/** @jest-environment jsdom */
beforeEach(() => {
  jest.useFakeTimers()
  jest.setSystemTime(new Date('2026-12-11T12:00:00Z'))
})
afterEach(() => jest.useRealTimers())
const React = require('react')
Object.defineProperty(global, 'crypto', { value: require('node:crypto').webcrypto, configurable: true })
global.TextEncoder = require('node:util').TextEncoder
const { act, render, screen, within, fireEvent, waitFor } = require('@testing-library/react')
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
  return { ok: status < 400, status, text: async () => JSON.stringify(data), headers: { get: () => null } }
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
  expect(screen.queryByRole('link', { name: 'Пример протокола' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Открыть доску' })).toBeTruthy()
  fireEvent.change(await screen.findByLabelText('Расшифровка'), {
    target: { value: 'Отправить смету.\nПодготовить макет.' },
  })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна, Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByLabelText('Способ разбора'))
  fireEvent.click(screen.getByRole('option', { name: /По репликам/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
  let card = within((await screen.findAllByRole('article'))[0])
  fireEvent.click(card.getByLabelText('Исполнитель'))
  fireEvent.click(screen.getByRole('option', { name: /Анна/ }))
  fireEvent.click(card.getByLabelText('Срок'))
  fireEvent.click(screen.getByRole('gridcell', { name: /15 декабря 2026/ }))
  fireEvent.click(card.getByRole('button', { name: 'Сохранить правки' }))
  await card.findByText('Готово к публикации')
  ui.unmount()
  render(React.createElement(LiveProtocol))
  const cards = await screen.findAllByRole('article')
  card = within(cards[0])
  expect(card.getByLabelText('Срок').textContent).toBe('15 декабря 2026')
  expect(within(cards[1]).getByRole('checkbox').getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(card.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: 'Опубликовать выбранные' }))
  await card.findByText('Опубликовано')
  expect(published.proposalIds).toEqual(['a1'])
  expect(published.expectedRevision).toBe(2)
  expect(published.requestId).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Открыть доску' })).toBeTruthy()
})

test('embedded partial publication keeps publishing available and links to the board after the last task', async () => {
  const navigate = jest.fn()
  const context = { embedded: true, basePath: '/les#', route: '/protocols/run1', navigate, auth: { role: 'owner' } }
  const actions = base.actions.map((action, i) => ({
    ...action, assignee: 'Анна', dueDate: '2026-12-15', taskId: i === 0 ? 'task1' : null,
  }))
  fetch.mockImplementation(async path => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs/run1') return response({ ...base, actions })
    if (path === '/api/runs/run1/publish') return response({
      run: { ...base, revision: 2, actions: [actions[0], { ...actions[1], taskId: 'task2' }] },
      taskIds: ['task2'],
    })
    throw Error(path)
  })
  render(React.createElement(LiveProtocol, { context }))
  const cards = await screen.findAllByRole('article')
  const boardLink = () => screen.getByRole('link', { name: 'Открыть доску' })
  expect(boardLink().getAttribute('href')).toBe('/les#/board')
  fireEvent.click(within(cards[1]).getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: 'Опубликовать выбранные' }))
  await within(cards[1]).findByText('Опубликовано')
  expect(screen.queryByRole('button', { name: 'Опубликовать выбранные' })).toBeNull()
  fireEvent.click(boardLink())
  expect(navigate).toHaveBeenCalledWith('/board')
})

test('embedded viewer can open the board from a restored fully published protocol', async () => {
  const context = { embedded: true, basePath: '/meetings-intake#/', route: '/protocols/run1', auth: { role: 'viewer' } }
  const run = { ...base, actions: [{ ...base.actions[0], taskId: 'task1' }] }
  fetch.mockImplementation(async path => response(path === '/api/session' ? { ok: true } : run))
  render(React.createElement(LiveProtocol, { context }))
  await screen.findByText('Опубликовано')
  expect(screen.getByRole('link', { name: 'Открыть доску' }).getAttribute('href')).toBe('/meetings-intake#/board')
  expect(screen.queryByRole('button', { name: 'Опубликовать выбранные' })).toBeNull()
})

test('keeps drafts on cancel or Escape and discards only after confirmation', async () => {
  history.replaceState(null, '', '/?runId=run1')
  fetch.mockImplementation(async (path) => response(path === '/api/session' ? { ok: true } : base))
  render(React.createElement(LiveProtocol))
  const title = within((await screen.findAllByRole('article'))[0]).getByLabelText('Формулировка')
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
  await screen.findByLabelText('Расшифровка')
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
  expect(card.getByRole('button', { name: 'Исходная реплика' }).getAttribute('aria-expanded')).toBe('true')
  expect(card.getByText('Отправить смету.')).toBeTruthy()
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
    return response({ detail: 'Неверные поля', fields: { transcript: 'Добавьте реплику.' } }, 422)
  })
  const ui = render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Текст встречи' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Неверные поля')
  expect(screen.getByLabelText('Расшифровка').getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByText('Добавьте реплику.')).toBeTruthy()
  ui.unmount()
  render(React.createElement(LiveProtocol))
  await screen.findByLabelText('Расшифровка')
  expect(posts).toBe(1)
})

test.each([429, 503])('allows manual submission after provider error %s', async status => {
  fetch.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (JSON.parse(options.body).mode === 'live')
      return response({ detail: 'Провайдер недоступен', code: 'provider_failed' }, status)
    return response(base)
  })
  const first = render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Текст встречи' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
  expect((await screen.findByRole('alert')).textContent).toContain('GigaChat сейчас недоступен. Повторите или выберите разбор без модели.')
  first.unmount()
  render(React.createElement(LiveProtocol))
  expect((await screen.findByLabelText('Расшифровка')).value).toBe('Текст встречи')
  expect(screen.getByText('Олег')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('Способ разбора'))
  fireEvent.click(screen.getByRole('option', { name: /По репликам/ }))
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
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByLabelText('Способ разбора'))
  fireEvent.click(screen.getByRole('option', { name: /По репликам/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
  await screen.findAllByRole('article')

  expect(sessionStorage.getItem(sessionTokenKey)).toBe(token1)
  expect(window.location.search).toBe('')
  expect(navigated).toEqual(['/protocols/run1'])
  const postCall = calls.find((c) => c.url === 'https://replica.readmepls.ru/api/runs')
  expect(postCall.options.credentials).toBe('include')
  expect(postCall.options.headers['X-Replica-Session']).toBe(token1)

  fireEvent.click(screen.getByLabelText('Сохранённые встречи'))
  fireEvent.click(screen.getByRole('option', { name: /Вторая встреча/ }))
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
  fireEvent.click(picker)
  fireEvent.click(screen.getByRole('option', { name: /Планёрка/ }))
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
  fireEvent.click(modeSelect)
  const optionLabels = screen.getAllByRole('option').map((o) => o.textContent)
  expect(optionLabels).toEqual(['Авторазбор', 'По репликам'])
  fireEvent.keyDown(modeSelect, { key: 'Escape' })
  expect(document.body.textContent).not.toMatch(/Ручной разбор/)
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
  expect(modeSelect.textContent).toBe('По репликам')
  fireEvent.click(modeSelect)
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['По репликам'])
  expect(
    screen.getByText('Авторазбор отключён в настройках стенда — используется разбор по репликам.'),
  ).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/GigaChat|PostgreSQL|IndexedDB/)
  expect(container.querySelectorAll('main').length).toBe(1)

  expect(screen.queryByRole('option', { name: 'Авторазбор' })).toBeNull()
  fireEvent.keyDown(modeSelect, { key: 'Escape' })
  expect(modeSelect.textContent).toBe('По репликам')
  expect(selectProvider(store.getState())).toBe('deterministic')
  expect(selectAiParseEnabled(store.getState())).toBe(false)

  fireEvent.change(screen.getByLabelText('Расшифровка'), { target: { value: 'Отправить смету.' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна, Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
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

test('meeting date is keyboard accessible and required fields explain disabled submission', async () => {
  fetch.mockResolvedValue(response({ ok: true }))
  render(React.createElement(LiveProtocol))
  const date = await screen.findByLabelText('Дата встречи')
  expect(screen.getByText("Вставьте расшифровку встречи.")).toBeTruthy()
  expect(date.closest('form').noValidate).toBe(true)
  expect(screen.queryByText('Загрузить аудио')).toBeNull()
  fireEvent.click(date)
  const grid = screen.getByRole('grid')
  expect(within(grid).getAllByRole('columnheader')[0].textContent.toLowerCase()).toBe('пн')
  fireEvent.keyDown(grid, { key: 'ArrowRight' })
  fireEvent.keyDown(grid, { key: 'Enter' })
  expect(date.textContent).toBe('12 декабря 2026')
  expect(screen.queryByRole('dialog')).toBeNull()
})

test.each(['viewer', 'member', 'owner', 'lead'])('%s permissions apply to saved drafts', async role => {
  fetch.mockResolvedValue(response(base))
  render(React.createElement(LiveProtocol, { context: { auth: { role }, route: '/protocols/run1' } }))
  const card = within((await screen.findAllByRole('article'))[0])
  const readOnly = ['viewer', 'member'].includes(role)
  expect(card.getByLabelText('Формулировка').disabled).toBe(readOnly)
  expect(Boolean(screen.queryByText(/Только чтение/))).toBe(readOnly)
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('authenticated 401 delegates to host without an anonymous request', async () => {
  fetch.mockResolvedValue(response({}, 401))
  const onUnauthorized = jest.fn()
  render(React.createElement(LiveProtocol, { context: { auth: { role: 'owner' }, route: '/protocols/run1', onUnauthorized } }))
  await screen.findByRole('alert')
  expect(onUnauthorized).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][0]).toBe('/api/runs/run1')
})

test('timeout preserves input and reports a safe error after showing progress', async () => {
  let reject
  fetch.mockImplementation(() => new Promise((_, fail) => { reject = fail }))
  render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  const transcript = await screen.findByLabelText('Расшифровка')
  fireEvent.change(transcript, { target: { value: 'Смета' } })
  const tags = screen.getByLabelText('Участники')
  fireEvent.change(tags, { target: { value: 'Анна' } })
  fireEvent.keyDown(tags, { key: 'Enter' })
  const button = screen.getByRole('button', { name: 'Создать черновик' })
  fireEvent.click(button)
  expect(button.getAttribute('aria-busy')).toBe('true')
  expect(screen.getByText(/GigaChat ищет поручения/)).toBeTruthy()
  act(() => jest.advanceTimersByTime(5000))
  expect(screen.getByText('Ждём черновик от сервиса…')).toBeTruthy()
  reject(new DOMException('internal upstream message', 'TimeoutError'))
  expect((await screen.findByRole('alert')).textContent).toContain('Сервер не ответил вовремя')
  expect(transcript.value).toBe('Смета')
  expect(button.hasAttribute('aria-busy')).toBe(false)
})

test.each(['owner', 'lead', 'legacy', 'member', 'viewer'])('audio entry for %s follows host permissions', async role => {
  fetch.mockResolvedValue(response({ ok: true }))
  const navigate = jest.fn()
  const auth = role === 'legacy' ? { mode: 'legacy' } : { role }
  render(React.createElement(LiveProtocol, { context: { embedded: true, navigate, auth } }))
  await screen.findByText('Как это работает')
  const upload = screen.queryByRole('button', { name: 'Загрузить аудио' })
  if (role === 'member' || role === 'viewer') {
    expect(upload).toBeNull()
    return
  }
  expect(upload).toBeTruthy()
  expect(document.getElementById(upload.getAttribute('aria-describedby')).textContent).toMatch(/встреч/i)
  fireEvent.click(upload)
  expect(navigate).toHaveBeenCalledWith('/meetings?source=audio')
})

test('host route with query keeps the new form hidden while fetching a draft', async () => {
  let finish
  fetch.mockReturnValue(new Promise(resolve => { finish = resolve }))
  render(React.createElement(LiveProtocol, {
    context: { embedded: true, auth: { role: 'lead' }, route: '/protocols/run1?source=audio' },
  }))
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
  expect(screen.getByText('Загружаем протокол…')).toBeTruthy()
  expect(screen.queryByText('Разбор расшифровки')).toBeNull()
  await act(async () => finish(response(base)))
  const card = within((await screen.findAllByRole('article'))[0])
  fireEvent.click(card.getByLabelText('Срок'))
  fireEvent.keyDown(card.getByRole('grid'), { key: 'ArrowRight' })
  fireEvent.keyDown(card.getByRole('grid'), { key: 'Enter' })
  expect(card.getByLabelText('Срок').textContent).toBe('12 декабря 2026')
})

test('keeps the form hidden while the initial meeting picker is pending', async () => {
  let finish
  const list = new Promise(resolve => { finish = resolve })
  await act(async () => {
    render(React.createElement(LiveProtocol, {
      context: { embedded: true, auth: { role: 'owner' }, services: { listMeetings: () => list } },
    }))
  })
  expect(screen.queryByLabelText('Расшифровка')).toBeNull()
  await act(async () => { finish([]) })
  expect(await screen.findByLabelText('Расшифровка')).toBeTruthy()
})

test('editor can connect a spoken name to an eligible team account before publishing', async () => {
  const action = { ...base.actions[0], assignee:'Анна', dueDate:'2026-12-18' }
  const run = { ...base, actions:[action] }
  let answer
  fetch.mockImplementation(async (path, options) => {
    if (path === '/api/runs/run1') return response(run)
    if (path === '/api/team/members') return response({members:[
      {id:'m1', name:'Анна Петрова', role:'member'}, {id:'v1', name:'Анна', role:'viewer'}
    ]})
    if (path === '/api/runs/run1/answer') {
      answer = JSON.parse(options.body)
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

test('renders agent verification metadata, clarificationHint, and relatedTask jump link without vendor jargon', async () => {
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
  fetch.mockImplementation(async (path) => {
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
  const card = within((await screen.findAllByRole('article'))[0])
  expect(
    card.getByText('Срок «как можно скорее» нельзя однозначно перевести в календарную дату.'),
  ).toBeTruthy()
  expect(card.getByText(/Возможный дубль на доске/)).toBeTruthy()
  expect(card.getByText('Отправить клиенту обновлённую смету')).toBeTruthy()
  expect(card.getByText('В работе · Анна · 15 декабря 2026')).toBeTruthy()
  fireEvent.click(card.getByRole('button', { name: 'Открыть задачу ↗' }))
  expect(navigate).toHaveBeenCalledWith('/board/tasks/task-dup-42')
})

function sseStreamResponse(chunks) {
  const { ReadableStream } = require('node:stream/web')
  const encoder = new TextEncoder()
  const body = new ReadableStream({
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
    headers: { get: (name) => (name && name.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) },
    body,
  }
}

test('streams live progress events from /api/runs/stream and renders progress steps before opening the run', async () => {
  const { ReadableStream } = require('node:stream/web')
  const encoder = new TextEncoder()
  let streamController
  const stream = new ReadableStream({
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
  const streamCalls = []
  fetch.mockImplementation(async (path, options = {}) => {
    if (path === '/api/runs/stream') {
      streamCalls.push({ path, options, body: JSON.parse(options.body) })
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name && name.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) },
        body: stream,
      }
    }
    throw Error(path)
  })

  render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  fireEvent.change(await screen.findByLabelText('Расшифровка'), {
    target: { value: 'Отправить смету.\nПодготовить макет.' },
  })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна, Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))

  await waitFor(() => expect(streamCalls).toHaveLength(1))
  expect(streamCalls[0].options.method).toBe('POST')
  expect(streamCalls[0].options.headers.Accept).toBe('text/event-stream')
  expect(streamCalls[0].body.mode).toBe('live')
  expect(streamCalls[0].body.requestId).toBeTruthy()
  expect(screen.getByRole('progressbar')).toBeTruthy()

  const pushAndWait = async (chunk, expectedText) => {
    await act(async () => {
      streamController.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      await Promise.resolve()
      await Promise.resolve()
    })
    await screen.findByText(expectedText)
  }

  // Split one SSE frame across two byte chunks (including a multi-byte Cyrillic character) and include a heartbeat comment.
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
  expect(document.querySelector('.protocol-progress')?.textContent).not.toMatch(/GigaChat/i)

  await act(async () => {
    streamController.enqueue(encoder.encode(`event: complete\ndata: ${JSON.stringify(liveRun)}\n\n`))
    streamController.close()
    await Promise.resolve()
  })

  await screen.findByRole('heading', { name: 'Разбор стрима' })
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(screen.getAllByRole('article')).toHaveLength(2)
  expect(screen.getByText('Цитаты проверены по расшифровке · фрагментов: 2 · автоисправлений: 1')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/GigaChat/)
  expect(localStorage.getItem('replica.protocol.active.v1')).toBe('run1')
  expect(sessionStorage.getItem('replica.protocol.pending.v2')).toBeNull()
})

test('falls back to POST /api/runs when /api/runs/stream returns 404 and preserves input on SSE error frame', async () => {
  const calls = []
  fetch.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    calls.push({ path, body: options.body ? JSON.parse(options.body) : null })
    if (path === '/api/runs/stream') return response({ detail: 'Not found' }, 404)
    if (path === '/api/runs') return response({ ...base, mode: 'live' })
    throw Error(path)
  })

  const first = render(React.createElement(LiveProtocol))
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Отправить смету.' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))

  await screen.findAllByRole('article')
  expect(calls.map((c) => c.path)).toEqual(['/api/runs/stream', '/api/runs'])
  expect(calls[1].body.requestId).toBe(calls[0].body.requestId)
  first.unmount()

  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  fetch.mockReset()
  fetch.mockImplementation(async (path, options = {}) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs/stream') {
      return sseStreamResponse([
        'event: progress\ndata: {"stage":"plan","chunks":1}\n\n',
        'event: error\ndata: {"status":503,"code":"provider_timeout","detail":"Превышено время ожидания"}\n\n',
      ])
    }
    if (path === '/api/runs' && JSON.parse(options.body).mode === 'manual') {
      return response(base)
    }
    throw Error(path)
  })

  const second = render(React.createElement(LiveProtocol))
  const transcript = await screen.findByLabelText('Расшифровка')
  fireEvent.change(transcript, { target: { value: 'Важная расшифровка встречи' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('GigaChat сейчас недоступен. Повторите или выберите разбор без модели.')
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(transcript.value).toBe('Важная расшифровка встречи')
  expect(sessionStorage.getItem('replica.protocol.pending.v2')).toBeNull()
  const savedRejected = JSON.parse(sessionStorage.getItem('replica.protocol.rejected-input.v1'))
  expect(savedRejected.transcript).toBe('Важная расшифровка встречи')
  expect(savedRejected.participants).toEqual(['Олег'])
  second.unmount()

  render(React.createElement(LiveProtocol))
  expect((await screen.findByLabelText('Расшифровка')).value).toBe('Важная расшифровка встречи')
  expect(screen.getByText('Олег')).toBeTruthy()
})

test('falls back when stream body is missing and replays mid-stream pending receipt via /api/runs', async () => {
  const requests = []
  fetch.mockImplementation(async (path, options = {}) => {
    if (path === '/api/runs/stream') {
      requests.push({ path, body: JSON.parse(options.body) })
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/event-stream' },
      }
    }
    if (path === '/api/runs') {
      requests.push({ path, body: JSON.parse(options.body) })
      return response({ ...base, mode: 'live' })
    }
    throw Error(path)
  })

  const first = render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Тест без потока' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))

  await screen.findAllByRole('article')
  expect(requests.map((r) => r.path)).toEqual(['/api/runs/stream', '/api/runs'])
  expect(requests[1].body.requestId).toBe(requests[0].body.requestId)
  first.unmount()

  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  const { ReadableStream } = require('node:stream/web')
  const encoder = new TextEncoder()
  const replayCalls = []
  fetch.mockReset()
  fetch.mockImplementation(async (path, options = {}) => {
    if (path === '/api/runs/stream') {
      replayCalls.push({ path, body: JSON.parse(options.body) })
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/event-stream' },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('event: progress\ndata: {"stage":"plan","chunks":1}\n\n'))
            controller.error(new TypeError('network lost mid-stream'))
          },
        }),
      }
    }
    if (path === '/api/runs') {
      replayCalls.push({ path, body: JSON.parse(options.body) })
      return response({ ...base, mode: 'live' })
    }
    if (path === '/api/runs/run1') return response({ ...base, mode: 'live' })
    throw Error(path)
  })

  const second = render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Прерванный поток' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))

  await screen.findByRole('alert')
  const pendingStorageKey = Object.keys(sessionStorage).find((k) => k.startsWith('replica.protocol.pending.v2'))
  const pending = JSON.parse(sessionStorage.getItem(pendingStorageKey))
  expect(pending.path).toBe('/runs')
  expect(pending.requestId).toBe(replayCalls[0].body.requestId)
  second.unmount()

  render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
  await screen.findAllByRole('article')
  expect(replayCalls.map((c) => c.path)).toEqual(['/api/runs/stream', '/api/runs'])
  expect(replayCalls[1].body).toEqual(replayCalls[0].body)
})

test('normalizes rejected res.text() on /api/runs/stream into a safe Russian ApiError without leaking raw browser errors', async () => {
  fetch.mockImplementation(async (path) => {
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
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Проверка чтения тела' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))

  const networkAlert = await screen.findByRole('alert')
  expect(networkAlert.textContent).toBe('Нет связи с сервером. Проверьте подключение и повторите.')
  expect(networkAlert.textContent).not.toMatch(/TypeError|internal\.host|Failed to read/)
  first.unmount()

  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  fetch.mockReset()
  fetch.mockImplementation(async (path) => {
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
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Проверка отмены тела' } })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Олег' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))

  const abortAlert = await screen.findByRole('alert')
  expect(abortAlert.textContent).toBe('Запрос отменён.')
  expect(abortAlert.textContent).not.toMatch(/AbortError|aborted a request/)
})

test('uses TextDecoder branch when available and flushes trailing decoder state on EOF', async () => {
  const { TextDecoder: NodeTextDecoder } = require('node:util')
  const { ReadableStream } = require('node:stream/web')
  const previousTextDecoder = global.TextDecoder
  global.TextDecoder = NodeTextDecoder
  const decodeSpy = jest.spyOn(NodeTextDecoder.prototype, 'decode')
  try {
    const encoder = new TextEncoder()
    const liveRun = {
      ...base,
      mode: 'live',
      meetingTitle: 'Проверка TextDecoder',
    }
    const splitCyrillicComment = encoder.encode(': тест кириллицы\n\n')
    const splitPoint = 4
    const finalFrameWithoutTrailingNewlines = encoder.encode(`event: complete\ndata: ${JSON.stringify(liveRun)}`)
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(splitCyrillicComment.slice(0, splitPoint))
        controller.enqueue(splitCyrillicComment.slice(splitPoint))
        controller.enqueue(finalFrameWithoutTrailingNewlines)
        controller.close()
      },
    })

    fetch.mockImplementation(async (path) => {
      if (path === '/api/runs/stream') {
        return {
          ok: true,
          status: 200,
          headers: { get: (name) => (name && name.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
          body: stream,
        }
      }
      throw Error(path)
    })

    render(React.createElement(LiveProtocol, { context: { auth: { role: 'lead' } } }))
    fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'Отправить смету.' } })
    fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
    fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))

    await screen.findByRole('heading', { name: 'Проверка TextDecoder' })
    expect(decodeSpy.mock.calls.some((args) => args.length === 2 && args[1]?.stream === true)).toBe(true)
    expect(decodeSpy.mock.calls.some((args) => args.length === 0)).toBe(true)
  } finally {
    decodeSpy.mockRestore()
    if (previousTextDecoder === undefined) delete global.TextDecoder
    else global.TextDecoder = previousTextDecoder
  }
})

test('deduplicates participants case-insensitively and auto-matches team accounts regardless of case', async () => {
  let submitted
  fetch.mockImplementation(async (path, options) => {
    if (path === '/api/session') return response({ ok: true })
    if (path === '/api/runs') {
      submitted = JSON.parse(options.body)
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
  fireEvent.change(await screen.findByLabelText('Расшифровка'), { target: { value: 'АННА: Отправлю смету.' } })
  const participantsInput = screen.getByLabelText('Участники')
  fireEvent.change(participantsInput, { target: { value: 'Анна, АННА' } })
  fireEvent.keyDown(participantsInput, { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))

  await screen.findByRole('heading', { name: 'Отправить смету' })
  expect(submitted.participants).toEqual(['Анна'])
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/team/members', expect.any(Object)))
  expect(screen.queryByLabelText('Аккаунт в команде')).toBeNull()
})

test('a direct draft stays editable while the optional picker resolves', async () => {
  let finish
  const list = new Promise(resolve => { finish = resolve })
  fetch.mockImplementation(async path => {
    if (path === '/api/runs/run1') return response(base)
    throw Error(path)
  })
  render(React.createElement(LiveProtocol, { context: {
    route: '/protocols/run1', embedded: true, auth: { role: 'owner' }, services: { listMeetings: () => list },
  } }))
  const field = await screen.findByDisplayValue(base.actions[0].title)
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

test('manual action add, soft dismiss/restore, notes CRUD, and seamless auto-save on publish', async () => {
  const navigate = jest.fn()
  let current = {
    ...base,
    actions: [
      { ...base.actions[0], assignee: 'Анна', dueDate: '2026-12-15' },
      { ...base.actions[1], assignee: 'Олег', dueDate: '2026-12-16' },
    ],
    decisions: [{ id: 'd1', text: 'Фиксируем релиз', segmentId: 's1' }],
    openQuestions: [{ id: 'q1', text: 'Кто ведёт демо?', segmentId: 's1' }],
  }
  const calls = []
  fetch.mockImplementation(async (path, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase()
    calls.push([method, path])
    if (path === '/api/runs/run1' && method === 'GET') return response(current)
    if (path === '/api/runs/run1/actions' && method === 'POST') {
      const body = JSON.parse(opts.body)
      current = {
        ...current,
        revision: current.revision + 1,
        actions: [...current.actions, { id: 'a3', title: body.title, assignee: body.assignee, dueDate: body.dueDate, segmentId: '', quote: '', taskId: null }],
      }
      return response(current)
    }
    if (path === '/api/runs/run1/actions/a2/dismiss' && method === 'POST') {
      const body = JSON.parse(opts.body)
      current = {
        ...current,
        revision: current.revision + 1,
        actions: current.actions.map(a => a.id === 'a2' ? { ...a, dismissed: body.dismissed || undefined } : a),
      }
      return response(current)
    }
    if (path === '/api/runs/run1/decisions/d1' && method === 'PATCH') {
      const body = JSON.parse(opts.body)
      current = { ...current, revision: current.revision + 1, decisions: [{ id: 'd1', text: body.text, segmentId: 's1' }] }
      return response(current)
    }
    if (path.startsWith('/api/runs/run1/questions/q1') && method === 'DELETE') {
      current = { ...current, revision: current.revision + 1, openQuestions: [] }
      return response(current)
    }
    if (path === '/api/runs/run1/answer' && method === 'POST') {
      const body = JSON.parse(opts.body)
      current = {
        ...current,
        revision: current.revision + 1,
        actions: current.actions.map(a => a.id === body.actionId ? { ...a, title: body.title, assignee: body.assignee, dueDate: body.dueDate } : a),
      }
      return response(current)
    }
    if (path === '/api/runs/run1/publish' && method === 'POST') {
      const body = JSON.parse(opts.body)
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
  const cards = await screen.findAllByRole('article')
  // Dismiss second action -> moves into Отклонённые предложения
  fireEvent.click(within(cards[1]).getByRole('button', { name: 'Не поручение' }))
  await screen.findByText('Предложение скрыто в «Отклонённые».')
  expect(screen.getAllByRole('article').length).toBe(1)

  // Add manual action
  fireEvent.click(screen.getByRole('button', { name: '+ Добавить поручение' }))
  fireEvent.change(screen.getByLabelText(/Формулировка поручения/), { target: { value: 'Согласовать договор' } })
  fireEvent.click(screen.getByRole('button', { name: 'Добавить' }))
  await screen.findByText('Поручение добавлено в протокол.')
  expect(screen.getAllByRole('article').length).toBe(2)

  // Delete AI noise open question
  const qSection = screen.getByRole('heading', { name: 'Открытые вопросы' }).closest('section')
  fireEvent.click(within(qSection).getByRole('button', { name: 'Удалить' }))
  await screen.findByText('Открытый вопрос удалён.')

  // Seamless auto-save on publish: edit a1 without clicking Сохранить правки, check checkbox, click Опубликовать выбранные
  const firstCard = screen.getAllByRole('article')[0]
  fireEvent.change(within(firstCard).getByLabelText('Формулировка'), { target: { value: 'Отправить обновлённую смету' } })
  const checkbox = within(firstCard).getByRole('checkbox', { name: 'Выбрать к публикации' })
  expect(checkbox.getAttribute('aria-disabled')).toBeNull()
  fireEvent.click(checkbox)
  fireEvent.click(screen.getByRole('button', { name: 'Опубликовать выбранные' }))
  await screen.findByText('Выбранные поручения опубликованы.')
  expect(calls.some(([m, p]) => m === 'POST' && p === '/api/runs/run1/answer')).toBe(true)
  expect(calls.some(([m, p]) => m === 'POST' && p === '/api/runs/run1/publish')).toBe(true)

  // Direct link to published task
  fireEvent.click(screen.getByRole('button', { name: 'Открыть на доске ↗' }))
  expect(navigate).toHaveBeenCalledWith('/board/tasks/task-a1')
})

test('402 plan_limit_exceeded shows Настроить тариф button navigating to /team', async () => {
  const navigate = jest.fn()
  fetch.mockImplementation(async (path) => {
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
  fireEvent.change(await screen.findByLabelText('Расшифровка'), {
    target: { value: 'Анна: Подготовить смету.' },
  })
  fireEvent.change(screen.getByLabelText('Участники'), { target: { value: 'Анна' } })
  fireEvent.keyDown(screen.getByLabelText('Участники'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))

  await screen.findByText('Лимит авторазборов тарифа Free (3 в месяц) исчерпан.')
  const planBtn = screen.getByRole('button', { name: 'Настроить тариф' })
  fireEvent.click(planBtn)
  expect(navigate).toHaveBeenCalledWith('/team')
})
