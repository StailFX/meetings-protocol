import { css } from '@emotion/react'
import { protocolTheme, protocolTone } from './themePalette'

export const globalCardsStyles = css`
  /* Side Guide & Recent Meetings */
  .replica-protocol .protocol-guide {
    display: grid;
    gap: 20px;
    align-content: start;
    min-width: 0;
  }
  .replica-protocol .protocol-recent-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .replica-protocol .protocol-recent-list li {
    min-width: 0;
  }
  .replica-protocol .protocol-recent-item {
    width: 100%;
    min-height: 0;
    padding: 12px;
    border-radius: 11px;
    border: 1px solid ${protocolTone.border.cardSubtle};
    background: ${protocolTheme.surfaceSoft};
    color: ${protocolTheme.ink};
    text-align: left;
    white-space: normal;
    line-height: 1.4;
    transition: background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
  }
  .replica-protocol .protocol-recent-item > span {
    display: grid;
    width: 100%;
    min-width: 0;
    gap: 8px;
  }
  .replica-protocol .protocol-recent-item:hover:not([aria-disabled='true']) {
    background: ${protocolTone.surface.hover};
    border-color: ${protocolTone.border.recentHover};
    box-shadow: 0 3px 10px rgba(16, 63, 54, 0.06);
  }
  .replica-protocol .protocol-recent-title {
    font-weight: 620;
    font-size: 14px;
    color: ${protocolTone.ink.heading};
    overflow-wrap: anywhere;
  }
  .replica-protocol .protocol-recent-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 0.8rem;
    color: ${protocolTheme.muted};
  }
  .replica-protocol .protocol-recent-badge {
    padding: 1px 7px;
    border-radius: 99px;
    background: ${protocolTone.status.recent.bg};
    color: ${protocolTone.status.recent.ink};
    font-weight: 650;
    font-size: 0.74rem;
    font-variant-numeric: tabular-nums;
  }
`
