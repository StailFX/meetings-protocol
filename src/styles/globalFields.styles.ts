import { css } from '@emotion/react'
import { protocolTheme, protocolTone } from './themePalette'

export const globalFieldsStyles = css`
  /* Form Fields, Quotes & Publish Hint */
  .replica-protocol fieldset {
    border: 0;
    padding: 0;
    min-width: 0;
  }
  .replica-protocol .protocol-fields {
    min-width: 0;
    padding: 0;
    border: 0;
    align-items: start;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    margin: 16px 0;
  }
  .replica-protocol .protocol-fields > * {
    min-width: 0;
  }
  .replica-protocol .protocol-title {
    grid-column: 1 / -1;
  }
  .replica-protocol blockquote {
    margin: 0;
    padding-left: 0.95rem;
    border-left: 3px solid ${protocolTone.border.quoteRule};
    font-family: ${protocolTheme.serifFamily};
    font-style: italic;
    font-size: 1.04rem;
    line-height: 1.48;
    color: ${protocolTone.ink.quote};
    overflow-wrap: anywhere;
  }
  .replica-protocol .protocol-source-jump {
    margin: 0.65rem 0 0;
  }
  .replica-protocol .protocol-publish-hint {
    font-size: 0.86rem;
    font-weight: 600;
    color: ${protocolTone.ink.hint};
  }
`
