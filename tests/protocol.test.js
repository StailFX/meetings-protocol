/** @jest-environment jsdom */
const React = require('react')
const { render, screen, within, fireEvent } = require('@testing-library/react')
const Screen = require('../src/Screen').default
const sample = require('../fixtures/gigachat_sample.json')

test('a fixture draft shows both actions, their evidence, the decision and the open question', () => {
  render(React.createElement(Screen))
  const cards = screen.getAllByRole('article')
  expect(cards).toHaveLength(2)
  expect(within(cards[0]).getByLabelText('Исполнитель').value).toBe('Анна')
  expect(within(cards[0]).getByLabelText('Срок').value).toBe('2026-12-11')
  for (const [index, proposal] of sample.expectedAnalysis.proposedActions.entries()) {
    const source = sample.segments.find(segment => segment.id === proposal.segmentId)
    expect(within(cards[index]).getByText(source.text)).toBeTruthy()
  }
  expect(screen.getByText(sample.expectedAnalysis.decisions[0].text)).toBeTruthy()
  expect(screen.getByText(sample.expectedAnalysis.openQuestions[0].text)).toBeTruthy()
})

test('clarifying one proposal preserves its quote and leaves the other proposal intact', () => {
  render(React.createElement(Screen))
  const [first, second] = screen.getAllByRole('article').map(el => within(el))
  expect(second.getByLabelText('Исполнитель').value).toBe('')
  expect(second.getByLabelText('Срок').value).toBe('')
  expect(second.getByText(sample.expectedAnalysis.clarifications[0].question)).toBeTruthy()
  fireEvent.change(second.getByLabelText('Исполнитель'), { target: { value: 'Олег' } })
  expect(second.getByText('Требует уточнения')).toBeTruthy()
  expect(second.getByText('К какому сроку нужно выполнить поручение?')).toBeTruthy()
  fireEvent.change(second.getByLabelText('Срок'), { target: { value: '2026-12-15' } })
  expect(second.getByText('Готово к проверке')).toBeTruthy()
  expect(second.getAllByText('Введено редактором')).toHaveLength(2)
  expect(first.getByLabelText('Исполнитель').value).toBe('Анна')
  expect(first.getByLabelText('Срок').value).toBe('2026-12-11')
  expect(second.getByText(sample.segments[1].text)).toBeTruthy()
  fireEvent.change(second.getByLabelText('Формулировка'), { target: { value: '  ' } })
  expect(second.getByText('Требует уточнения')).toBeTruthy()
})

test('entering a date first keeps the assignee question until the editor answers it', () => {
  render(React.createElement(Screen))
  const card = within(screen.getAllByRole('article')[1])
  fireEvent.change(card.getByLabelText('Срок'), { target: { value: '2026-12-15' } })
  expect(card.getByText('Кто возьмёт это поручение?')).toBeTruthy()
  fireEvent.change(card.getByLabelText('Исполнитель'), { target: { value: 'Анна' } })
  expect(card.queryByText('Кто возьмёт это поручение?')).toBeNull()
  expect(card.getByText('Готово к проверке')).toBeTruthy()
})
