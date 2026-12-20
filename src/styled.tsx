import { motion, transition } from '@replica/ui'
import { keyframes } from '@emotion/react'
import styled from '@emotion/styled'
import { resolveTheme } from './theme'

const waveHeights = [14, 26, 42, 24, 54, 76, 48, 32, 62, 92, 68, 38, 56, 80, 46, 28, 60, 40, 22, 34, 18]

const ignoreTransientProps = {
  shouldForwardProp: (prop: string) => prop !== 'as' && !prop.startsWith('$'),
}

export const protocolFadeIn = keyframes`
  from {
    opacity: 0.8;
  }
  to {
    opacity: 1;
  }
`

export const protocolWave = keyframes`
  0%, 100% {
    transform: scaleY(0.76);
    opacity: 0.72;
  }
  50% {
    transform: scaleY(1);
    opacity: 0.98;
  }
`

export const protocolShimmer = keyframes`
  0% {
    background-position: 200% 0;
  }
  100% {
    background-position: -200% 0;
  }
`

export const ProtocolSurface = styled('main', ignoreTransientProps)<{ $embedded?: boolean }>`
  background: ${({ theme, $embedded }) => ($embedded ? 'transparent' : resolveTheme(theme).bg)};
  color: ${({ theme }) => resolveTheme(theme).ink};
  font: 15px/1.55 ${({ theme }) => resolveTheme(theme).fontFamily};
  padding: ${({ $embedded }) => ($embedded ? '0' : 'clamp(14px, 3vw, 40px)')};
  -webkit-font-smoothing: antialiased;
`

export const ProtocolPage = styled('div', ignoreTransientProps)<{ $embedded?: boolean }>`
  max-width: ${({ $embedded }) => ($embedded ? 'none' : '1180px')};
  margin: 0 auto;
  container: protocol / inline-size;
`

export const HeroBanner = styled.header`
  position: relative;
  overflow: hidden;
  padding: 24px 32px;
  border-radius: 18px;
  background: linear-gradient(155deg, #0d332c 0%, #13463c 60%, #195549 100%);
  color: ${({ theme }) => resolveTheme(theme).surface};
  box-shadow: 0 4px 16px rgba(13, 51, 44, 0.08);

  &::before {
    content: '';
    position: absolute;
    inset: 0;
    background: radial-gradient(ellipse 58% 92% at 92% 8%, rgba(196, 232, 138, 0.22), transparent 68%);
    pointer-events: none;
  }

  p {
    margin: 0;
  }

  @media (max-width: 560px) {
    padding: 16px;
    border-radius: 15px;
  }
`

export const HeroBody = styled.div`
  position: relative;
  z-index: 1;
  max-width: calc(100% - 216px);

  @media (max-width: 560px) {
    max-width: 100%;
  }
`

export const HeroEyebrow = styled.p`
  text-transform: uppercase;
  letter-spacing: 0.12em;
  font-size: 11px;
  font-weight: 700;
  color: #c4e6b7;
  margin-bottom: 0.4rem !important;
`

export const HeroMeta = styled.p`
  margin-top: 8px !important;
  color: #d7ecdf;
  font-size: 14px;
  line-height: 1.45;
`

export const HeroAgentMeta = styled.p`
  margin-top: 4px !important;
  color: #b7dcc5;
  font-size: 12.5px;
  line-height: 1.4;
`

const HeroWaveTrack = styled.div`
  position: absolute;
  right: 3.5%;
  top: 10%;
  height: 80%;
  width: 22%;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  color: #b9df87;
  pointer-events: none;
  z-index: 1;

  @media (max-width: 560px) {
    display: none;
  }
`

const HeroWaveBar = styled.i`
  display: block;
  width: 4px;
  flex: 0 0 4px;
  border-radius: 99px;
  background: currentColor;
  transform-origin: center;
  animation: ${protocolWave} 1.8s ease-in-out 1;
  @media (prefers-reduced-motion: reduce) { animation: none; }
`

export function HeroWave() {
  return (
    <HeroWaveTrack className="protocol-wave" aria-hidden="true">
      {waveHeights.map((height, idx) => (
        <HeroWaveBar
          key={idx}
          style={{
            height: `${height}%`,
            animationDelay: `${(idx * 0.14).toFixed(2)}s`,
          }}
        />
      ))}
    </HeroWaveTrack>
  )
}

export const ActionBar = styled.nav`
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  min-width: 0;
  align-items: flex-end;
  justify-content: flex-start;
  width: max-content;
  max-width: 100%;
  margin-left: auto;

  @media (max-width: 700px) {
    width: 100%;
  }

  &:empty {
    display: none;
  }
`

export const AlertBanner = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  margin: 0 0 16px;
  padding: 12px 16px;
  border-radius: 12px;
  border: 1px solid #f0c9ba;
  border-left: 4px solid ${({ theme }) => resolveTheme(theme).coral};
  background: #fff3ed;
  color: #6d2612;
  font-size: 14px;
`

export const NoticeBanner = styled.p`
  margin: 0 0 16px;
  padding: 12px 16px;
  border-radius: 12px;
  border: 1px solid #cce3be;
  border-left: 4px solid #2b7548;
  background: #eff7e8;
  color: #173c2b;
  font-size: 14px;
  font-weight: 550;
  animation: ${protocolFadeIn} 0.24s cubic-bezier(0.22, 1, 0.36, 1) both;
`

export const FlagNoticeBanner = styled.p`
  margin: 0.25rem 0 0;
  padding: 12px 16px;
  border-radius: 10px;
  border: 1px solid #d5e2d2;
  border-left: 3px solid ${({ theme }) => resolveTheme(theme).pine};
  background: ${({ theme }) => resolveTheme(theme).surfaceSoft};
  color: ${({ theme }) => resolveTheme(theme).muted};
  font-size: 0.85rem;
  line-height: 1.45;
`

export const ProgressBox = styled.div`
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 12px 16px;
  border-radius: 12px;
  border: 1px solid #d5e2d2;
  background: ${({ theme }) => resolveTheme(theme).surfaceSoft};
  animation: ${protocolFadeIn} 0.2s cubic-bezier(0.22, 1, 0.36, 1) both;

  span {
    overflow-wrap: anywhere;
  }

  @media (prefers-reduced-motion: reduce) {
    animation: none !important;
  }
`

export const StartGrid = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(260px, 0.8fr);
  gap: 20px;
  align-items: start;
  animation: ${protocolFadeIn} ${motion.route} ${motion.easing} backwards;
  .rs-stage & { animation: none; }

  @container protocol (max-width: 840px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
`

export const FormPanel = styled.form`
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;

  textarea {
    resize: none;
  }

  width: 100%;
  min-width: 0;
  background: ${({ theme }) => resolveTheme(theme).surface};
  padding: 24px;
  border: 1px solid #d5dfd4;
  border-radius: 16px;
  box-shadow: 0 1px 2px rgba(16, 63, 54, 0.04), 0 8px 24px rgba(16, 63, 54, 0.04);

  @media (max-width: 560px) {
    padding: 16px;
  }
`

export const PanelCard = styled.section`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid #d5dfd4;
  border-radius: 16px;
  padding: 24px;
  box-shadow: 0 1px 2px rgba(16, 63, 54, 0.03), 0 6px 18px rgba(16, 63, 54, 0.035);

  @media (max-width: 560px) {
    padding: 16px;
  }
`

export const ProtocolLayout = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1.85fr) minmax(270px, 1fr);
  gap: 20px;
  align-items: start;
  animation: ${protocolFadeIn} ${motion.route} ${motion.easing} backwards;
  .rs-stage & { animation: none; }

  @container protocol (max-width: 800px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
`

export const ActionCard = styled.article`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid #d5dfd4;
  border-radius: 16px;
  padding: 20px;
  box-shadow: 0 1px 2px rgba(16, 63, 54, 0.04), 0 6px 18px rgba(16, 63, 54, 0.035);
  transition: ${transition(['border-color', 'box-shadow'], 'fast')};
  content-visibility: auto;
  contain-intrinsic-size: auto 240px;

  &:focus-within,
  &:has([aria-expanded='true']) {
    content-visibility: visible;
  }

  & + & {
    margin-top: 16px;
  }

  &:focus-within,
  &:hover {
    border-color: #8ab3a4;
    box-shadow: 0 2px 6px rgba(16, 63, 54, 0.06), 0 12px 26px rgba(16, 63, 54, 0.06);
  }

  &[data-published], &:has(.protocol-state[data-tone='ready']) {
    background-image: linear-gradient(to right, #388462 4px, transparent 4px);
  }

  &[data-source] {
    border-color: #145144;
    box-shadow: 0 0 0 3px rgba(20, 81, 68, 0.12), 0 8px 22px rgba(16, 63, 54, 0.08);
  }

  &[data-published='true'] {
    background-color: #fcfdf9;
    border-color: #cbe0c5;
  }

  header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
  }

  footer {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px 20px;
    margin: 16px 0 0;
    padding-top: 16px;
    border-top: 1px solid #edf2ea;
  }

  @media (max-width: 560px) {
    padding: 16px;
  }
`

export const SidebarNoteCard = styled.div`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid #d5dfd4;
  border-radius: 16px;
  padding: 20px;
  box-shadow: 0 1px 2px rgba(16, 63, 54, 0.04), 0 6px 18px rgba(16, 63, 54, 0.035);
  display: grid;
  gap: 12px;
  min-width: 0;

  & + & {
    margin-top: 16px;
  }

  > p {
    margin: 0;
    font-size: 0.94rem;
    color: #1a352f;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  @media (max-width: 560px) {
    padding: 16px;
  }
`

export const QuoteBox = styled.div`
  margin-top: 8px;
  padding: 16px;
  border-radius: 12px;
  background: #f1f5e9;
  border: 1px solid #e0e9d4;
`

export const ClarificationHint = styled.p`
  margin: 4px 0 12px;
  color: ${({ theme }) => resolveTheme(theme).muted};
  font-size: 0.86rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
`

export const RelatedTaskBanner = styled.div`
  margin: 0 0 14px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid #d9d2b0;
  border-left: 4px solid #9a6b16;
  background: #fcf8eb;
  color: #3d2c0a;
  font-size: 0.88rem;
  line-height: 1.45;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  min-width: 0;

  > div {
    min-width: 0;
    flex: 1 1 220px;
    overflow-wrap: anywhere;
  }

  p {
    margin: 0;
  }

  .protocol-related-meta {
    margin-top: 2px;
    color: #6b5323;
    font-size: 0.82rem;
  }
`

export const SectionHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  margin: 0 0 16px;
`

export const CountBadge = styled.span`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  min-height: 24px;
  white-space: nowrap;
  padding: 2px 8px;
  border-radius: 99px;
  background: #eaf0e4;
  color: #3f5a50;
  font-size: 0.76rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
`

export const PublishBar = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 16px;
`

const SkeletonGrid = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1.85fr) minmax(270px, 1fr);
  gap: 20px;

  @container protocol (max-width: 800px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
`

const SkeletonCol = styled.div`
  display: grid;
  gap: 16px;
  align-content: start;
`

const SkeletonCard = styled.div`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid #dde5dc;
  border-radius: 16px;
  padding: 20px;
  display: grid;
  gap: 12px;
`

const SkeletonRow = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
`

const SkeletonFields = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
`

const SkeletonShimmer = styled('span', ignoreTransientProps)<{
  $height: string
  $width?: string
  $radius?: string
  $wide?: boolean
}>`
  display: block;
  height: ${({ $height }) => $height};
  width: ${({ $width }) => $width ?? '100%'};
  border-radius: ${({ $radius }) => $radius ?? '8px'};
  grid-column: ${({ $wide }) => ($wide ? '1 / -1' : 'auto')};
  background: linear-gradient(90deg, #eef2eb 25%, #e2eadc 50%, #eef2eb 75%);
  background-size: 200% 100%;
  animation: ${protocolShimmer} 1.5s ease-in-out infinite;
`

export const RegistrySection = styled.section`
  display: grid;
  gap: 16px;
`

export const RegistryToolbar = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;

  > :last-child {
    flex: 0 1 280px;
    min-width: min(100%, 240px);
  }
`

export const FilterPills = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;

  button {
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid #d2ddd0;
    background: #fff;
    color: #31443c;
    cursor: pointer;
    transition: background ${motion.fast} ${motion.easing},
      border-color ${motion.fast} ${motion.easing},
      color ${motion.fast} ${motion.easing};
  }

  button[aria-pressed='true'] {
    background: #13463c;
    border-color: #13463c;
    color: #f6faf6;
  }

  button:focus-visible {
    outline: 2px solid #2b7548;
    outline-offset: 2px;
  }
`

export const RegistryList = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr));
  gap: 14px;
`

export const RegistryCard = styled.li`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid #dde5dc;
  border-radius: 16px;
  padding: 18px 20px;
  display: grid;
  gap: 10px;
  align-content: space-between;
  transition: border-color ${motion.fast} ${motion.easing},
    box-shadow ${motion.fast} ${motion.easing};

  &:hover {
    border-color: #b7ccb7;
    box-shadow: 0 4px 14px rgba(13, 51, 44, 0.06);
  }

  h3 {
    margin: 0;
    font-size: 16px;
    line-height: 1.35;
    color: ${({ theme }) => resolveTheme(theme).ink};
  }
`

export const StatusPill = styled('span', ignoreTransientProps)<{ $tone: 'review' | 'published' | 'muted' }>`
  display: inline-flex;
  align-items: center;
  width: fit-content;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  background: ${({ $tone }) => ($tone === 'published' ? '#eaf5e4' : $tone === 'review' ? '#fff4e5' : '#eff2ef')};
  color: ${({ $tone }) => ($tone === 'published' ? '#1c5c39' : $tone === 'review' ? '#8c4a08' : '#4a5c54')};
  border: 1px solid ${({ $tone }) => ($tone === 'published' ? '#c8e4bc' : $tone === 'review' ? '#f3d4aa' : '#dbe2db')};
`

export const InlineFormCard = styled.form`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid #c9dac9;
  border-radius: 16px;
  padding: 18px 20px;
  display: grid;
  gap: 12px;
  margin-bottom: 14px;
`

export const InlineFormActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
`

export const DismissedSection = styled.div`
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px dashed #d7e1d6;
`

export const DismissedRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid #e2e9e1;
  background: #f8faf7;
  margin-top: 8px;

  strong {
    display: block;
    font-size: 14px;
    color: #3a4c45;
    text-decoration: line-through;
  }

  p {
    margin: 4px 0 0;
    font-size: 12.5px;
    color: #5b6d66;
  }
`

export const NoteActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
`

export const HeroActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
`

export const SkeletonPanel = styled.div``

export function ProtocolSkeleton() {
  return (
    <SkeletonPanel className="protocol-skeleton" role="status" aria-live="polite" aria-busy="true">
      <span className="protocol-sr-only">Загружаем протокол…</span>
      <SkeletonGrid className="protocol-skeleton-grid" aria-hidden="true">
        <SkeletonCol className="protocol-skeleton-col">
          <SkeletonCard className="protocol-skel-card">
            <SkeletonRow className="protocol-skel-row">
              <SkeletonShimmer className="protocol-skel-bar protocol-skel-title" $height="20px" $width="58%" />
              <SkeletonShimmer className="protocol-skel-pill" $height="24px" $width="112px" $radius="99px" />
            </SkeletonRow>
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-sub" $height="14px" $width="42%" />
            <SkeletonFields className="protocol-skel-fields">
              <SkeletonShimmer className="protocol-skel-input protocol-skel-wide" $height="42px" $radius="10px" $wide />
              <SkeletonShimmer className="protocol-skel-input" $height="42px" $radius="10px" />
              <SkeletonShimmer className="protocol-skel-input" $height="42px" $radius="10px" />
            </SkeletonFields>
          </SkeletonCard>
          <SkeletonCard className="protocol-skel-card">
            <SkeletonRow className="protocol-skel-row">
              <SkeletonShimmer className="protocol-skel-bar protocol-skel-title" $height="20px" $width="58%" />
              <SkeletonShimmer className="protocol-skel-pill" $height="24px" $width="112px" $radius="99px" />
            </SkeletonRow>
            <SkeletonFields className="protocol-skel-fields">
              <SkeletonShimmer className="protocol-skel-input protocol-skel-wide" $height="42px" $radius="10px" $wide />
              <SkeletonShimmer className="protocol-skel-input" $height="42px" $radius="10px" />
              <SkeletonShimmer className="protocol-skel-input" $height="42px" $radius="10px" />
            </SkeletonFields>
          </SkeletonCard>
        </SkeletonCol>
        <SkeletonCol className="protocol-skeleton-col">
          <SkeletonCard className="protocol-skel-card">
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-heading" $height="18px" $width="46%" />
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-line" $height="14px" $width="100%" />
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-line short" $height="14px" $width="72%" />
          </SkeletonCard>
          <SkeletonCard className="protocol-skel-card">
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-heading" $height="18px" $width="46%" />
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-line" $height="14px" $width="100%" />
          </SkeletonCard>
        </SkeletonCol>
      </SkeletonGrid>
    </SkeletonPanel>
  )
}
