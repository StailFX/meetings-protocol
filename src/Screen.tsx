import { DatePicker, Disclosure, Select, TextField } from '@replica/ui'
import { useId, useState } from 'react'
import {
  clarifications,
  decisions,
  demoClarificationFor,
  demoOrigin,
  demoParticipants,
  findDemoSegment,
  openQuestions,
  proposedActions,
  type DemoProposal,
} from './protocol/demoFixture'
import {
  ActionCard,
  CountBadge,
  HeroBanner,
  HeroBody,
  HeroEyebrow,
  HeroMeta,
  HeroWave,
  ProtocolLayout,
  ProtocolPage,
  ProtocolSurface,
  QuoteBox,
  SectionHead,
  SidebarNoteCard,
} from './styled'

function Evidence({ segmentId }: { segmentId: string }) {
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

function ActionEditor({ proposal }: { proposal: DemoProposal }) {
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
        <TextField className="protocol-title" label="Формулировка" hint={demoOrigin(title, proposal.title)} value={title} onValueChange={setTitle} />
        <Select
          label="Исполнитель"
          hint={demoOrigin(assignee, proposal.assignee)}
          value={assignee}
          onChange={setAssignee}
          options={[{ value: '', label: 'Выбрать участника' }, ...demoParticipants.map((value) => ({ value, label: value }))]}
        />
        <DatePicker label="Срок" hint={demoOrigin(dueDate, proposal.dueDate)} value={dueDate} onChange={(v) => setDueDate(v ?? '')} clearable />
      </div>
      <Evidence segmentId={proposal.segmentId} />
    </ActionCard>
  )
}

export default function Screen() {
  return (
    <ProtocolSurface className="replica-protocol">
      <ProtocolPage className="protocol-page">
        <HeroBanner className="protocol-intro">
          <HeroBody className="protocol-intro-body">
            <HeroEyebrow className="protocol-eyebrow">Демонстрационная встреча · 9 декабря 2026</HeroEyebrow>
            <h1>Протокол встречи</h1>
            <HeroMeta className="protocol-meta">Планёрка по запуску сайта</HeroMeta>
          </HeroBody>
          <HeroWave />
        </HeroBanner>
        <p className="protocol-demo-note">
          Проверьте поручения по исходным репликам. Правки черновика действуют до закрытия или обновления экрана.
        </p>
        <ProtocolLayout className="protocol-layout">
          <section className="protocol-actions-col">
            <SectionHead className="protocol-section-head">
              <h2>Поручения</h2>
              <CountBadge className="protocol-count">{proposedActions.length}</CountBadge>
            </SectionHead>
            {proposedActions.map((proposal) => (
              <ActionEditor key={proposal.id} proposal={proposal} />
            ))}
          </section>
          <aside className="protocol-sidebar">
            {[
              { heading: 'Решения', rows: decisions },
              { heading: 'Открытые вопросы', rows: openQuestions },
            ].map(({ heading, rows }) => (
              <section key={heading} className="protocol-side-group">
                <SectionHead className="protocol-section-head">
                  <h2>{heading}</h2>
                  <CountBadge className="protocol-count">{rows.length}</CountBadge>
                </SectionHead>
                {rows.map((item) => (
                  <SidebarNoteCard key={item.segmentId} className="protocol-note">
                    <p>{item.text}</p>
                    <Evidence segmentId={item.segmentId} />
                  </SidebarNoteCard>
                ))}
              </section>
            ))}
          </aside>
        </ProtocolLayout>
      </ProtocolPage>
    </ProtocolSurface>
  )
}
