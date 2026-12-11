/** @jest-environment jsdom */
const React = require('react')
Object.defineProperty(global, 'crypto', { value: require('node:crypto').webcrypto, configurable: true })
global.TextEncoder = require('node:util').TextEncoder
const { render, screen, within, fireEvent, waitFor } = require('@testing-library/react')
const LiveProtocol = require('../src/LiveProtocol').default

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
  history.replaceState(null, '', '/')
  global.fetch = jest.fn()
})
afterEach(() => {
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
