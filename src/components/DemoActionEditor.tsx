import { useId, useState } from 'react'
import { DatePicker, Disclosure, Select, TextField } from '@replica/ui'
import {
  clarifications,
  demoClarificationFor,
  demoOrigin,
  demoParticipants,
  findDemoSegment,
  type DemoProposal,
} from '../model/demoFixture'
import { ActionCard, QuoteBox } from '../styled'

export function DemoEvidence({ segmentId }: { segmentId: string }) {
  const segment = findDemoSegment(segmentId)
  if (!segment) return <p>Источник недоступен</p>
  return (
    <Disclosure variant="plain" summary={`Исходная реплика · ${segment.speaker}`}>
      <QuoteBox className="protocol-quote-box">
        <blockquote>{segment.text}</blockquote>
      </QuoteBox>
    </Disclosure>
  )
}

export function DemoActionEditor({ proposal }: { proposal: DemoProposal }) {
  const id = useId()
  const [title, setTitle] = useState(proposal.title)
  const [assignee, setAssignee] = useState(proposal.assignee ?? '')
  const [dueDate, setDueDate] = useState(proposal.dueDate ?? '')
  const ready = Boolean(title.trim() && assignee && dueDate)
  const clarification = clarifications.find((item) => item.actionId === proposal.id)
  const question = demoClarificationFor(assignee, dueDate, clarification?.question)

  return (
    <ActionCard aria-labelledby={id + '-heading'}>
      <header>
        <h3 id={id + '-heading'}>{title.trim() || 'Поручение без названия'}</h3>
        <span className="protocol-state" data-ready={ready} data-tone={ready ? 'ready' : 'clarify'} role="status">
          {ready ? 'Готово к проверке' : 'Требует уточнения'}
        </span>
      </header>
      {question && <p className="protocol-question">{question}</p>}
      <div className="protocol-fields">
        <TextField
          className="protocol-title"
          label="Формулировка"
          hint={demoOrigin(title, proposal.title)}
          value={title}
          onValueChange={setTitle}
        />
        <Select
          label="Исполнитель"
          hint={demoOrigin(assignee, proposal.assignee)}
          value={assignee}
          onChange={setAssignee}
          options={[
            { value: '', label: 'Выбрать участника' },
            ...demoParticipants.map((value) => ({ value, label: value })),
          ]}
        />
        <DatePicker
          label="Срок"
          hint={demoOrigin(dueDate, proposal.dueDate)}
          value={dueDate}
          onChange={(v) => setDueDate(v ?? '')}
          clearable
        />
      </div>
      <DemoEvidence segmentId={proposal.segmentId} />
    </ActionCard>
  )
}
