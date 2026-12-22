import { css } from '@emotion/react'
import { protocolTheme } from './themePalette'

export const globalBaseStyles = css`
  .replica-protocol *,
  .replica-protocol *::before,
  .replica-protocol *::after,
  .replica-protocol {
    box-sizing: border-box;
  }

  /* Headings & Section Copy */
  .replica-protocol .protocol-page-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 16px 20px;
    margin-bottom: 20px;
  }
  .replica-protocol .protocol-heading {
    flex: 1 1 360px;
    min-width: 0;
  }
  .replica-protocol .protocol-heading .protocol-eyebrow {
    margin: 0 0 8px;
    font-size: 11px;
    font-weight: 700;
    line-height: 1.4;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: ${protocolTheme.muted};
  }
  .replica-protocol h1 {
    margin: 0;
    font-size: var(--replica-page-title, clamp(26px, 2.5vw, 32px));
    font-weight: 700;
    letter-spacing: -0.045em;
    line-height: 1.12;
    overflow-wrap: anywhere;
  }
  .replica-protocol .protocol-meeting {
    margin-bottom: 20px;
  }
  .replica-protocol .protocol-meeting h2 {
    margin: 0;
    font-size: clamp(24px, 3vw, 36px);
    font-weight: 700;
    letter-spacing: -0.04em;
    line-height: 1.15;
    overflow-wrap: anywhere;
    color: inherit;
  }
  .replica-protocol :is(.protocol-section-head, .protocol-start-head) h2 {
    font-size: 20px;
    line-height: 1.25;
    font-weight: 700;
    letter-spacing: -0.03em;
    margin: 0;
    color: #132c26;
  }
  .replica-protocol h3 {
    margin: 0;
    font-size: 17px;
    font-weight: 650;
    letter-spacing: -0.02em;
    line-height: 1.32;
    color: #132c26;
    overflow-wrap: anywhere;
  }
  .replica-protocol .protocol-demo-note {
    margin: 16px 0 20px;
    color: ${protocolTheme.muted};
    font-size: 14px;
  }
  .replica-protocol .protocol-lead {
    margin: 8px 0 0;
    color: ${protocolTheme.muted};
    font-size: 14px;
  }
  .replica-protocol .protocol-picker {
    width: 340px;
    max-width: 100%;
    grid-template-columns: minmax(0, 1fr);
  }
  .replica-protocol .protocol-picker [role='combobox'] > span:first-of-type {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .replica-protocol .protocol-picker [role='listbox'] {
    width: 100%;
    overflow-wrap: anywhere;
  }
  .replica-protocol .protocol-nav:has([aria-expanded='true']),
  .replica-protocol article:has([aria-haspopup][aria-expanded='true']) {
    position: relative;
    z-index: 3;
  }
  .replica-protocol .protocol-retry-box {
    margin-top: 16px;
  }
  .replica-protocol .protocol-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    overflow-wrap: anywhere;
    border: 0;
  }
`
