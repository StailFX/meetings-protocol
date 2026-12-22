import { transition } from '@replica/ui'
import styled from '@emotion/styled'
import { resolveTheme } from './themePalette'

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

  &[data-published],
  &:has(.protocol-state[data-tone='ready']) {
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

  :where(p) {
    margin: 0;
  }

  .protocol-related-meta {
    margin-top: 2px;
    color: #6b5323;
    font-size: 0.82rem;
  }
`
