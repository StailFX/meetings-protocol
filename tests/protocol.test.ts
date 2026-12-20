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

test('a fixture draft shows both actions, their evidence, the decision and the open question', () => {
  render(React.createElement(Screen))
  const cards = screen.getAllByRole('article')
  expect(cards).toHaveLength(2)
  expect(within(cards[0]).getByLabelText('Исполнитель').textContent).toBe('Анна')
  expect(within(cards[0]).getByLabelText('Срок').textContent).toBe('11 декабря 2026')
  for (const [index, proposal] of sample.expectedAnalysis.proposedActions.entries()) {
    const source = sample.segments.find(segment => segment.id === proposal.segmentId)
    if (!source) throw new Error(`Missing fixture segment ${proposal.segmentId}`)
    expect(within(cards[index]).getByText(source.text)).toBeTruthy()
  }
  expect(screen.getByText(sample.expectedAnalysis.decisions[0].text)).toBeTruthy()
  expect(screen.getByText(sample.expectedAnalysis.openQuestions[0].text)).toBeTruthy()
})

test('clarifying one proposal preserves its quote and leaves the other proposal intact', () => {
  render(React.createElement(Screen))
  const [first, second] = screen.getAllByRole('article').map(el => within(el))
  expect(second.getByLabelText('Исполнитель').textContent).toBe('Выбрать участника')
  expect(second.getByLabelText('Срок').textContent).toBe('Выберите дату')
  expect(second.getByText(sample.expectedAnalysis.clarifications[0].question)).toBeTruthy()
  fireEvent.click(second.getByLabelText('Исполнитель'))
  fireEvent.click(screen.getByRole('option', { name: /Олег/ }))
  expect(second.getByText('Требует уточнения')).toBeTruthy()
  expect(second.getByText('К какому сроку нужно выполнить поручение?')).toBeTruthy()
  fireEvent.click(second.getByLabelText('Срок'))
  fireEvent.click(screen.getByRole('gridcell', { name: /15 декабря 2026/ }))
  expect(second.getByText('Готово к проверке')).toBeTruthy()
  expect(second.getAllByText('Введено редактором')).toHaveLength(2)
  expect(first.getByLabelText('Исполнитель').textContent).toBe('Анна')
  expect(first.getByLabelText('Срок').textContent).toBe('11 декабря 2026')
  expect(second.getByText(sample.segments[1].text)).toBeTruthy()
  fireEvent.change(second.getByLabelText('Формулировка'), { target: { value: '  ' } })
  expect(second.getByText('Требует уточнения')).toBeTruthy()
})

test('entering a date first keeps the assignee question until the editor answers it', () => {
  render(React.createElement(Screen))
  const card = within(screen.getAllByRole('article')[1])
  fireEvent.click(card.getByLabelText('Срок'))
  fireEvent.click(screen.getByRole('gridcell', { name: /15 декабря 2026/ }))
  expect(card.getByText('Кто возьмёт это поручение?')).toBeTruthy()
  fireEvent.click(card.getByLabelText('Исполнитель'))
  fireEvent.click(screen.getByRole('option', { name: /Анна/ }))
  expect(card.queryByText('Кто возьмёт это поручение?')).toBeNull()
  expect(card.getByText('Готово к проверке')).toBeTruthy()
})
