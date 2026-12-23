import { css } from '@emotion/react'
import { protocolTheme } from './themePalette'

export const globalStatusStyles = css`
  /* Status Pills & Inline Callouts */
  .replica-protocol .protocol-state {
    display: inline-flex;
    align-items: center;
    border-radius: 99px;
    padding: 4px 12px;
    font-size: 0.77rem;
    font-weight: 650;
    line-height: 1.25;
    background: #fff0d6;
    color: #795214;
    border: 1px solid #f0d7a8;
    overflow-wrap: anywhere;
  }
  .replica-protocol .protocol-state[data-ready='true'],
  .replica-protocol .protocol-state[data-tone='ready'] {
    background: #e6f4d2;
    color: #274b23;
    border-color: #cbe3ab;
  }
  .replica-protocol .protocol-state[data-tone='published'] {
    background: ${protocolTheme.lime};
    color: #133b29;
    border-color: #b7e278;
  }
  .replica-protocol .protocol-state[data-tone='dirty'] {
    background: #e0f2ef;
    color: #114740;
    border-color: #b5ddd6;
  }
  .replica-protocol .protocol-state[data-tone='clarify'] {
    background: #fff0d6;
    color: #795214;
    border-color: #f0d7a8;
  }
  .replica-protocol .protocol-question {
    margin: 12px 0 0;
    padding: 12px 16px;
    border-radius: 10px;
    background: #fcf6e8;
    border-left: 3px solid ${protocolTheme.amber};
    color: #6b4912;
    font-size: 13px;
  }
  .replica-protocol .protocol-conflict {
    margin: 12px 0 0;
    padding: 12px 16px;
    border-radius: 10px;
    background: #fff2ec;
    border-left: 3px solid ${protocolTheme.coral};
    color: #6d2612;
    font-size: 0.86rem;
  }
`
