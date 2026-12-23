import { decisions, openQuestions, proposedActions } from '../model/demoFixture'
import {
  CountBadge,
  HeroBanner,
  HeroBody,
  HeroEyebrow,
  HeroMeta,
  HeroWave,
  ProtocolLayout,
  ProtocolPage,
  ProtocolSurface,
  SectionHead,
  SidebarNoteCard,
} from '../styled'
import { DemoActionEditor, DemoEvidence } from './DemoActionEditor'

export function DemoProtocolScreen() {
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
              <DemoActionEditor key={proposal.id} proposal={proposal} />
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
                    <DemoEvidence segmentId={item.segmentId} />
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
