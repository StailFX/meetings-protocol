import { css } from '@emotion/react'
import { protocolTheme } from './themePalette'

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
    border: 1px solid #e2eae0;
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
    background: #f1f6ee;
    border-color: #b7cbbd;
    box-shadow: 0 3px 10px rgba(16, 63, 54, 0.06);
  }
  .replica-protocol .protocol-recent-title {
    font-weight: 620;
    font-size: 14px;
    color: #132c26;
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
    background: #e6f2d8;
    color: #294c26;
    font-weight: 650;
    font-size: 0.74rem;
    font-variant-numeric: tabular-nums;
  }
  .replica-protocol .protocol-steps {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 16px;
  }
  .replica-protocol .protocol-steps li {
    display: grid;
    grid-template-columns: 30px minmax(0, 1fr);
    gap: 12px;
    align-items: start;
  }
  .replica-protocol .protocol-step-num {
    display: inline-grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    background: #eaf3df;
    color: #16483d;
    font-size: 0.76rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .replica-protocol .protocol-steps strong {
    display: block;
    font-size: 14px;
    font-weight: 640;
    color: #142f29;
    margin-bottom: 4px;
  }
  .replica-protocol .protocol-steps p {
    margin: 0;
    font-size: 0.83rem;
    line-height: 1.45;
    color: ${protocolTheme.muted};
  }
  .replica-protocol .protocol-empty {
    margin: 0;
    padding: 14px 16px;
    border-radius: 12px;
    border: 1px dashed #cdd9ce;
    background: ${protocolTheme.surfaceSoft};
    color: ${protocolTheme.muted};
    font-size: 14px;
  }
`
