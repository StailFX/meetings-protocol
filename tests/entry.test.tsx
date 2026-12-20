/** @jest-environment jsdom */
import { act, fireEvent, within } from '@testing-library/react'
import standalone, { mount, unmount } from '../src/entry'

afterEach(() => {
  act(() => unmount())
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
})

test('embedded hosts can edit a demo independently and dispose one without disturbing the other', async () => {
  const protocol = await import('../src/entry')
  // RemoteSlot rejects incompatible exports before it can call mount.
  expect(protocol).toMatchObject({ contractVersion: 1, mount: expect.any(Function) })
  history.replaceState(null, '', '/protocols?demo=1')
  const first = document.body.appendChild(document.createElement('div'))
  const second = document.body.appendChild(document.createElement('div'))
  const hosts: { unmount(): void }[] = []
  act(() => {
    hosts.push(protocol.mount(first, { embedded: true }), protocol.mount(second, { embedded: true }))
  })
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

test('standalone replacement survives a late runtime response and can be unmounted', async () => {
  history.replaceState(null, '', '/protocols?demo=1')
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => {
    mount(standalone.default, host)
    mount(() => <button>Далее</button>, host)
  })
  expect(within(host).getByRole('button', { name: 'Далее' })).toBeTruthy()
  expect(within(host).queryByRole('article')).toBeNull()
  act(() => unmount())
  expect(within(host).queryByRole('button', { name: 'Далее' })).toBeNull()
})

test('revisiting the demo remains usable after unmount', async () => {
  history.replaceState(null, '', '/protocols?demo=1')
  const host = document.body.appendChild(document.createElement('div'))
  for (let visit = 0; visit < 3; visit++) {
    await act(async () => { mount(standalone.default, host) })
    expect(within(host).getByRole('main')).toBeTruthy()
    expect(within(host).getAllByLabelText('Формулировка').length).toBeGreaterThan(0)
    act(() => unmount())
    expect(within(host).queryByRole('main')).toBeNull()
  }
})
