import { css } from '@emotion/react'
import { protocolTone } from './themePalette'

export const globalEditorStyles = css`
  /* Start Form & Active Protocol Columns */
  .replica-protocol .protocol-audio {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px 16px;
    padding: 16px;
    border-radius: 12px;
    background: ${protocolTone.surface.audio};
    color: ${protocolTone.ink.audio};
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
    color: ${protocolTone.ink.hint};
    border-top: 1px solid ${protocolTone.border.divider};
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
`
