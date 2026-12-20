/** @jest-environment jsdom */
import { act, fireEvent, within } from '@testing-library/react'
import standalone, { mount, unmount } from '../src/entry'

afterEach(() => {
  act(() => unmount())
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
})

test('embedded hosts can edit a demo independently and dispose one without disturbing the other', () => {
  history.replaceState(null, '', '/protocols?demo=1')
  const first = document.body.appendChild(document.createElement('div'))
  const second = document.body.appendChild(document.createElement('div'))
  const hosts: { unmount(): void }[] = []
  act(() => {
    hosts.push(mount(first, { embedded: true }), mount(second, { embedded: true }))
  })
  const title = within(first).getAllByLabelText('Формулировка')[0]
  fireEvent.change(title, { target: { value: 'Согласовать договор' } })
  expect(within(first).getByDisplayValue('Согласовать договор')).toBe(title)
  expect(within(second).queryByDisplayValue('Согласовать договор')).toBeNull()
  act(() => hosts[0].unmount())
  expect(first.childElementCount).toBe(0)
  expect(within(second).getByRole('link', { name: 'Вернуться к протоколу' }).getAttribute('href')).toBe('/protocols')
  act(() => hosts[1].unmount())
  expect(second.childElementCount).toBe(0)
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
  expect(host.childElementCount).toBe(0)
})

test('revisiting the demo does not accumulate stylesheets after unmount', async () => {
  history.replaceState(null, '', '/protocols?demo=1')
  const host = document.body.appendChild(document.createElement('div'))
  const remainingStyles: number[] = []
  for (let visit = 0; visit < 3; visit++) {
    await act(async () => { mount(standalone.default, host) })
    expect(within(host).getByRole('main')).toBeTruthy()
    expect(within(host).getAllByLabelText('Формулировка').length).toBeGreaterThan(0)
    act(() => unmount())
    expect(host.childElementCount).toBe(0)
    remainingStyles.push(document.styleSheets.length)
  }
  expect(new Set(remainingStyles).size).toBe(1)
})
