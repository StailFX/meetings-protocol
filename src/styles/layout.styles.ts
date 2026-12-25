import { motion } from '@replica/ui'
import styled from '@emotion/styled'
import { protocolFadeIn } from './animations.styles'
import { ignoreTransientProps, protocolTone, resolveTheme } from './themePalette'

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
  background: ${protocolTone.surface.count};
  color: ${protocolTone.ink.count};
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
