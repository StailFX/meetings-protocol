import { css } from '@emotion/react'
import { protocolTheme, protocolTone } from './themePalette'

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
    color: ${protocolTone.ink.heading};
  }
  .replica-protocol h3 {
    margin: 0;
    font-size: 17px;
    font-weight: 650;
    letter-spacing: -0.02em;
    line-height: 1.32;
    color: ${protocolTone.ink.heading};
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
`
