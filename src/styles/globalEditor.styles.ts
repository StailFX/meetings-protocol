import { css } from '@emotion/react'
import { protocolTheme } from './themePalette'

export const globalEditorStyles = css`
  /* Start Form & Active Protocol Columns */
  .replica-protocol .protocol-audio {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px 16px;
    padding: 16px;
    border-radius: 12px;
    background: #edf6ef;
    color: #295547;
    font-size: 14px;
  }
  .replica-protocol #protocol-audio-hint {
    flex: 1 1 220px;
  }
  .replica-protocol .protocol-start .protocol-fields {
    margin: 0;
  }
  .replica-protocol .protocol-start-actions {
    flex-wrap: wrap;
    font-size: 13px;
    color: #466157;
    border-top: 1px solid #dfeae2;
    padding-top: 16px;
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .replica-protocol .protocol-start-actions > button {
    min-width: 190px;
  }
  .replica-protocol #protocol-start-hint {
    flex: 1 1 210px;
    min-height: 1.55em;
  }
  .replica-protocol .protocol-actions-col,
  .replica-protocol .protocol-sidebar {
    min-width: 0;
  }
  .replica-protocol .protocol-sidebar {
    position: sticky;
    top: 20px;
    display: grid;
    gap: 20px;
  }
  .rp-embedded .protocol-sidebar {
    top: 88px;
  }

  /* Status Pills, Inline Callouts & Form Controls */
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
    border-left: 3px solid #8eb086;
    font-family: ${protocolTheme.serifFamily};
    font-style: italic;
    font-size: 1.04rem;
    line-height: 1.48;
    color: #244636;
    overflow-wrap: anywhere;
  }
  .replica-protocol .protocol-source-jump {
    margin: 0.65rem 0 0;
  }
  .replica-protocol .protocol-publish-hint {
    font-size: 0.86rem;
    font-weight: 600;
    color: #466157;
  }
`
