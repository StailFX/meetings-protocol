import { css } from '@emotion/react'

export const globalControlsStyles = css`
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
