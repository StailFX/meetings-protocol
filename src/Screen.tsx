import { useId, useState } from 'react'
import sample from '../fixtures/gigachat_sample.json'

const { decisions, proposedActions, openQuestions, clarifications } = sample.expectedAnalysis
const participants = [...new Set(sample.segments.map(segment => segment.speaker))]
type Proposal = (typeof proposedActions)[number]
const waveHeights = [14, 26, 42, 24, 54, 76, 48, 32, 62, 92, 68, 38, 56, 80, 46, 28, 60, 40, 22, 34, 18]

function Evidence({ segmentId }: { segmentId: string }) {
  const segment = sample.segments.find(item => item.id === segmentId)
  if (!segment) return <p>Источник недоступен</p>
  return (
    <details>
      <summary>Исходная реплика · {segment.speaker}</summary>
      <div className="protocol-quote-box">
        <blockquote>{segment.text}</blockquote>
      </div>
    </details>
  )
}

function origin(value: string, initial: string | null) {
  if (!value.trim()) return 'Нужно уточнить'
  return value === initial ? 'Из реплики' : 'Введено редактором'
}

function clarificationFor(assignee: string, dueDate: string, original?: string) {
  if (!assignee && !dueDate) return original ?? 'Кто возьмёт это поручение и к какому сроку?'
  if (!assignee) return 'Кто возьмёт это поручение?'
  if (!dueDate) return 'К какому сроку нужно выполнить поручение?'
  return null
}

function ActionEditor({ proposal }: { proposal: Proposal }) {
  const id = useId()
  const [title, setTitle] = useState(proposal.title)
  const [assignee, setAssignee] = useState(proposal.assignee ?? '')
  const [dueDate, setDueDate] = useState(proposal.dueDate ?? '')
  const ready = Boolean(title.trim() && assignee && dueDate)
  const clarification = clarifications.find(item => item.actionId === proposal.id)

  const question = clarificationFor(assignee, dueDate, clarification?.question)

  return (
    <article aria-labelledby={id + '-heading'}>
      <header>
        <h3 id={id + '-heading'}>{title.trim() || 'Поручение без названия'}</h3>
        <span
          className="protocol-state"
          data-ready={ready}
          data-tone={ready ? 'ready' : 'clarify'}
          role="status"
        >
          {ready ? 'Готово к проверке' : 'Требует уточнения'}
        </span>
      </header>
      {question && <p className="protocol-question">{question}</p>}
      <div className="protocol-fields">
        <div className="protocol-title">
          <label htmlFor={id + '-title'}>Формулировка</label>
          <input id={id + '-title'} value={title} onChange={event => setTitle(event.target.value)} />
          <small>{origin(title, proposal.title)}</small>
        </div>
        <div>
          <label htmlFor={id + '-assignee'}>Исполнитель</label>
          <select id={id + '-assignee'} value={assignee} onChange={event => setAssignee(event.target.value)}>
            <option value="">Выбрать участника</option>
            {participants.map(person => <option key={person}>{person}</option>)}
          </select>
          <small>{origin(assignee, proposal.assignee)}</small>
        </div>
        <div>
          <label htmlFor={id + '-due'}>Срок</label>
          <input type="date" id={id + '-due'} value={dueDate} onChange={event => setDueDate(event.target.value)} />
          <small>{origin(dueDate, proposal.dueDate)}</small>
        </div>
      </div>
      <Evidence segmentId={proposal.segmentId} />
    </article>
  )
}

export default function Screen() {
  return (
    <main className="replica-protocol">
      <div className="protocol-page">
        <header className="protocol-intro">
          <div className="protocol-intro-body">
            <p className="protocol-eyebrow">Демонстрационная встреча · 9 декабря 2026</p>
            <h1>Протокол встречи</h1>
            <p className="protocol-meta">Планёрка по запуску сайта</p>
          </div>
          <div className="protocol-wave" aria-hidden="true">
            {waveHeights.map((height, idx) => (
              <i key={idx} style={{ height: `${height}%`, animationDelay: `${(idx * 0.14).toFixed(2)}s` }} />
            ))}
          </div>
        </header>
        <p className="protocol-demo-note">
          Проверьте поручения по исходным репликам. Правки черновика действуют до закрытия или обновления экрана.
        </p>
        <div className="protocol-layout">
          <section className="protocol-actions-col">
            <div className="protocol-section-head">
              <h2>Поручения</h2>
              <span className="protocol-count">{proposedActions.length}</span>
            </div>
            {proposedActions.map(proposal => <ActionEditor key={proposal.id} proposal={proposal} />)}
          </section>
          <aside className="protocol-sidebar">
            {[{ heading: 'Решения', rows: decisions }, { heading: 'Открытые вопросы', rows: openQuestions }].map(({ heading, rows }) => (
              <section key={heading} className="protocol-side-group">
                <div className="protocol-section-head">
                  <h2>{heading}</h2>
                  <span className="protocol-count">{rows.length}</span>
                </div>
                {rows.map(item => (
                  <div key={item.segmentId} className="protocol-note">
                    <p>{item.text}</p>
                    <Evidence segmentId={item.segmentId} />
                  </div>
                ))}
              </section>
            ))}
          </aside>
        </div>
      </div>
    </main>
  )
}
