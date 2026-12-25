/** @jest-environment jsdom */
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import standalone, { mount, unmount } from '../src/entry'

afterEach(() => {
  act(() => unmount())
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
  Reflect.deleteProperty(globalThis, 'fetch')
})

test('standalone hosts can edit a demo independently, isolate useId prefixes, and dispose one without disturbing the other', async () => {
  const protocol = await import('../src/entry')
  // RemoteSlot rejects incompatible exports before it can call mount.
  expect(protocol).toMatchObject({ contractVersion: 1, mount: expect.any(Function) })
  history.replaceState(null, '', '/protocols?demo=1')
  const first = document.body.appendChild(document.createElement('div'))
  const second = document.body.appendChild(document.createElement('div'))
  const hosts: { unmount(): void }[] = []
  act(() => {
    hosts.push(protocol.mount(first, { embedded: false }), protocol.mount(second, { embedded: false }))
  })
  const heading = within(first).getByRole('heading', { name: 'Отправить клиенту обновлённую смету' })
  expect(heading.id).toContain('replica-protocol-')
  const original = 'Отправить клиенту обновлённую смету'
  const title = within(first).getByDisplayValue(original)
  fireEvent.change(title, { target: { value: 'Согласовать договор' } })
  expect(within(first).getByDisplayValue('Согласовать договор')).toBe(title)
  expect(within(second).getByDisplayValue(original)).toBeTruthy()
  expect(within(second).queryByDisplayValue('Согласовать договор')).toBeNull()
  act(() => hosts[0].unmount())
  expect(within(first).queryByDisplayValue('Согласовать договор')).toBeNull()
  expect(within(second).getByRole('link', { name: 'Вернуться к протоколу' }).getAttribute('href')).toBe('/protocols')
  act(() => hosts[1].unmount())
  expect(within(second).queryByRole('link', { name: 'Вернуться к протоколу' })).toBeNull()
})

test('embedded mount ignores ?demo=1 and sanitizes unsafe context.apiBaseUrl', async () => {
  const fetchMock = jest.fn(async (url: string) => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () =>
      JSON.stringify(
        url.includes('/runs/run-safe')
          ? {
              runId: 'run-safe',
              meetingId: 'm-safe',
              sourceRevisionId: 'rev1',
              revision: 1,
              mode: 'manual',
              meetingDate: '2026-12-11',
              timeZone: 'Europe/Moscow',
              participants: ['Анна'],
              segments: [],
              actions: [],
              decisions: [],
              openQuestions: [],
            }
          : { ok: true },
      ),
  }))
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetchMock })
  history.replaceState(null, '', '/protocols?demo=1')
  const host = document.body.appendChild(document.createElement('div'))
  let handle!: { unmount(): void }
  await act(async () => {
    handle = mount(host, {
      embedded: true,
      route: '/protocols/run-safe',
      auth: { role: 'owner' },
      apiBaseUrl: 'https://evil.example/api',
    })
  })
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  expect(within(host).queryByRole('link', { name: 'Вернуться к протоколу' })).toBeNull()
  expect(within(host).queryByDisplayValue('Отправить клиенту обновлённую смету')).toBeNull()
  expect(fetchMock).toHaveBeenCalledWith('/api/runs/run-safe', expect.any(Object))
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('evil.example'))).toBe(false)
  act(() => handle.unmount())
})

test('standalone replacement survives a late async BroJS runtime response and can be unmounted', async () => {
  let resolveVm!: (vm: unknown) => void
  const importMock = jest.fn(() => new Promise((r) => { resolveVm = r }))
  ;(window as Window & { System?: { import?: (url: string) => Promise<unknown> } }).System = { import: importMock }
  try {
    history.replaceState(null, '', '/protocols?demo=1')
    const host = document.body.appendChild(document.createElement('div'))
    await act(async () => {
      mount(standalone.default, host)
      mount(() => <button>Далее</button>, host)
    })
    expect(importMock).toHaveBeenCalledTimes(1)
    await act(async () => {
      resolveVm({ getConfigValue: () => 'https://replica.readmepls.ru/api' })
      await Promise.resolve()
    })
    expect(within(host).getByRole('button', { name: 'Далее' })).toBeTruthy()
    expect(within(host).queryByRole('article')).toBeNull()
    act(() => unmount())
    expect(within(host).queryByRole('button', { name: 'Далее' })).toBeNull()
  } finally {
    delete (window as Window & { System?: unknown }).System
  }
})

test('revisiting the demo after unmount resets local edits cleanly', async () => {
  history.replaceState(null, '', '/protocols?demo=1')
  const host = document.body.appendChild(document.createElement('div'))
  const original = 'Отправить клиенту обновлённую смету'

  await act(async () => { mount(standalone.default, host) })
  const title = within(host).getByDisplayValue(original)
  fireEvent.change(title, { target: { value: 'Черновик прошлой сессии' } })
  expect(within(host).getByDisplayValue('Черновик прошлой сессии')).toBeTruthy()
  act(() => unmount())
  expect(within(host).queryByRole('main')).toBeNull()

  await act(async () => { mount(standalone.default, host) })
  expect(within(host).getByDisplayValue(original)).toBeTruthy()
  expect(within(host).queryByDisplayValue('Черновик прошлой сессии')).toBeNull()
  act(() => unmount())
})
