import styled from '@emotion/styled'
import { resolveTheme } from './themePalette'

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

  :where(p) {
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

  && {
    margin: 0 0 0.4rem;
  }
`

export const HeroMeta = styled.p`
  color: #d7ecdf;
  font-size: 14px;
  line-height: 1.45;

  && {
    margin: 8px 0 0;
  }
`

export const HeroAgentMeta = styled.p`
  color: #b7dcc5;
  font-size: 12.5px;
  line-height: 1.4;

  && {
    margin: 4px 0 0;
  }
`

export const HeroActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
`
