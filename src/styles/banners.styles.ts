import styled from '@emotion/styled'
import { protocolFadeIn } from './animations.styles'
import { resolveTheme } from './themePalette'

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
