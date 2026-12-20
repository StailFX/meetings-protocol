/** @jest-environment jsdom */
import React from 'react'
import { render, screen, within, fireEvent } from '@testing-library/react'
import Screen from '../src/Screen'
import sample from '../fixtures/gigachat_sample.json'

beforeEach(() => {
  jest.useFakeTimers()
  jest.setSystemTime(new Date('2026-12-11T12:00:00Z'))
})
afterEach(() => { jest.useRealTimers() })

const estimate = 'Отправить клиенту обновлённую смету'
const banners = 'Запросить у клиента исходники баннеров'

function proposalCard(name: string) {
  return within(screen.getByRole('article', { name }))
}

test('each proposal shows the corresponding source quote', () => {
  render(React.createElement(Screen))
  expect(screen.getAllByRole('article')).toHaveLength(sample.expectedAnalysis.proposedActions.length)
  for (const proposal of sample.expectedAnalysis.proposedActions) {
    const source = sample.segments.find(segment => segment.id === proposal.segmentId)
    if (!source) throw new Error(`Missing fixture segment ${proposal.segmentId}`)
    expect(proposalCard(proposal.title).getByText(source.text)).toBeTruthy()
  }
})

test('the draft includes decisions and open questions', () => {
  render(React.createElement(Screen))
  for (const item of [...sample.expectedAnalysis.decisions, ...sample.expectedAnalysis.openQuestions]) {
    expect(screen.getByText(item.text)).toBeTruthy()
  }
})

test('clearing a ready title requires clarification until a replacement is entered', () => {
  render(React.createElement(Screen))
  const card = proposalCard(estimate)
  const title = card.getByLabelText('Формулировка')
  expect(card.getByRole('status').textContent).toBe('Готово к проверке')
  fireEvent.change(title, { target: { value: '  ' } })
  expect(card.getByRole('heading').textContent).toBe('Поручение без названия')
  expect(card.getByRole('status').textContent).toBe('Требует уточнения')
  fireEvent.change(title, { target: { value: 'Отправить смету сегодня' } })
  expect(card.getByRole('heading').textContent).toBe('Отправить смету сегодня')
  expect(card.getByRole('status').textContent).toBe('Готово к проверке')
  expect(proposalCard(banners).getByRole('status').textContent).toBe('Требует уточнения')
})

test('clarifying one proposal preserves its quote and leaves the other proposal intact', () => {
  render(React.createElement(Screen))
  const first = proposalCard(estimate)
  const second = proposalCard(banners)
  const quote = second.getByText(/Ещё договорились запросить/).textContent!
  expect(second.getByLabelText('Исполнитель').textContent).toBe('Выбрать участника')
  expect(second.getByLabelText('Срок').textContent).toBe('Выберите дату')
  expect(second.getByText(sample.expectedAnalysis.clarifications[0].question)).toBeTruthy()
  fireEvent.click(second.getByLabelText('Исполнитель'))
  fireEvent.click(screen.getByRole('option', { name: /Олег/ }))
  expect(second.getByLabelText('Исполнитель').textContent).toBe('Олег')
  expect(second.getByText('Введено редактором')).toBeTruthy()
  expect(second.getByText('Требует уточнения')).toBeTruthy()
  expect(second.getByText('К какому сроку нужно выполнить поручение?')).toBeTruthy()
  fireEvent.click(second.getByLabelText('Срок'))
  fireEvent.click(screen.getByRole('gridcell', { name: /15 декабря 2026/ }))
  expect(second.getByText('Готово к проверке')).toBeTruthy()
  expect(second.getByLabelText('Срок').textContent).toBe('15 декабря 2026')
  expect(first.getByLabelText('Исполнитель').textContent).toBe('Анна')
  expect(first.getByLabelText('Срок').textContent).toBe('11 декабря 2026')
  expect(second.getByText(quote)).toBeTruthy()
})

test('entering a date first keeps the assignee question until the editor answers it', () => {
  render(React.createElement(Screen))
  const card = proposalCard(banners)
  fireEvent.click(card.getByLabelText('Срок'))
  fireEvent.click(screen.getByRole('gridcell', { name: /15 декабря 2026/ }))
  expect(card.getByText('Введено редактором')).toBeTruthy()
  expect(card.getByText('Кто возьмёт это поручение?')).toBeTruthy()
  fireEvent.click(card.getByLabelText('Исполнитель'))
  fireEvent.click(screen.getByRole('option', { name: /Анна/ }))
  expect(card.queryByText('Кто возьмёт это поручение?')).toBeNull()
  expect(card.getByText('Готово к проверке')).toBeTruthy()
})
