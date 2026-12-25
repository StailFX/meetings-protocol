import { css } from '@emotion/react'
import { protocolTheme, protocolTone } from './themePalette'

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
    background: ${protocolTone.status.clarify.bg};
    color: ${protocolTone.status.clarify.ink};
    border: 1px solid ${protocolTone.status.clarify.border};
    overflow-wrap: anywhere;
  }
  .replica-protocol .protocol-state[data-ready='true'],
  .replica-protocol .protocol-state[data-tone='ready'] {
    background: ${protocolTone.status.ready.bg};
    color: ${protocolTone.status.ready.ink};
    border-color: ${protocolTone.status.ready.border};
  }
  .replica-protocol .protocol-state[data-tone='published'] {
    background: ${protocolTheme.lime};
    color: ${protocolTone.status.published.pillInk};
    border-color: ${protocolTone.status.published.pillBorder};
  }
  .replica-protocol .protocol-state[data-tone='dirty'] {
    background: ${protocolTone.status.dirty.bg};
    color: ${protocolTone.status.dirty.ink};
    border-color: ${protocolTone.status.dirty.border};
  }
  .replica-protocol .protocol-state[data-tone='clarify'] {
    background: ${protocolTone.status.clarify.bg};
    color: ${protocolTone.status.clarify.ink};
    border-color: ${protocolTone.status.clarify.border};
  }
  .replica-protocol .protocol-question {
    margin: 12px 0 0;
    padding: 12px 16px;
    border-radius: 10px;
    background: ${protocolTone.status.question.bg};
    border-left: 3px solid ${protocolTheme.amber};
    color: ${protocolTone.status.question.ink};
    font-size: 13px;
  }
  .replica-protocol .protocol-conflict {
    margin: 12px 0 0;
    padding: 12px 16px;
    border-radius: 10px;
    background: ${protocolTone.status.danger.altBg};
    border-left: 3px solid ${protocolTheme.coral};
    color: ${protocolTone.status.danger.ink};
    font-size: 0.86rem;
  }
`
