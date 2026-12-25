import { css } from '@emotion/react'
import { protocolTheme, protocolTone } from './themePalette'

export const globalStepsStyles = css`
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
    background: ${protocolTone.surface.step};
    color: ${protocolTone.ink.step};
    font-size: 0.76rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .replica-protocol .protocol-steps strong {
    display: block;
    font-size: 14px;
    font-weight: 640;
    color: ${protocolTone.ink.strong};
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
    border: 1px dashed ${protocolTone.border.empty};
    background: ${protocolTheme.surfaceSoft};
    color: ${protocolTheme.muted};
    font-size: 14px;
  }
`
