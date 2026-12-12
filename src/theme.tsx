import { useMemo, type ReactNode } from 'react'
import createCache, { type EmotionCache } from '@emotion/cache'
import { CacheProvider, Global, ThemeProvider, css } from '@emotion/react'

export const protocolColors = {
  pine: '#103f36',
  pineHover: '#165247',
  pineDeep: '#0a2b25',
  lime: '#d8f6a2',
  bg: '#f6f7f1',
  surface: '#ffffff',
  surfaceSoft: '#fafbf8',
  ink: '#172e29',
  muted: '#526961',
  coral: '#c94a3d',
  amber: '#c8841d',
} as const

export const protocolTheme = {
  ...protocolColors,
  colors: protocolColors,
  radii: {
    sm: '10px',
    md: '12px',
    lg: '15px',
    xl: '18px',
    pill: '99px',
  },
  fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  serifFamily: 'Georgia, "Times New Roman", serif',
} as const

export type ProtocolTheme = typeof protocolTheme

declare module '@emotion/react' {
  export interface Theme extends ProtocolTheme {}
}

export function resolveTheme(theme?: Partial<ProtocolTheme>): ProtocolTheme {
  if (!theme || !theme.pine) return protocolTheme
  return { ...protocolTheme, ...theme }
}

export function createProtocolEmotionCache(): EmotionCache {
  return createCache({ key: 'rp' })
}

export const protocolGlobalStyles = css`
  .replica-protocol *,
  .replica-protocol *::before,
  .replica-protocol *::after,
  .replica-protocol {
    box-sizing: border-box;
  }

  /* Headings & Section Copy */
  .replica-protocol h1 {
    margin: 4px 0 0;
    font-size: clamp(1.75rem, 3vw, 2.55rem);
    font-weight: 680;
    letter-spacing: -0.04em;
    line-height: 1.1;
    overflow-wrap: anywhere;
  }
  .replica-protocol h2 {
    font-size: 1.2rem;
    font-weight: 680;
    letter-spacing: -0.03em;
    margin: 0;
    color: #132c26;
  }
  .replica-protocol h3 {
    margin: 0;
    font-size: 1.06rem;
    font-weight: 650;
    letter-spacing: -0.02em;
    line-height: 1.32;
    color: #132c26;
    overflow-wrap: anywhere;
  }
  .replica-protocol .protocol-demo-note {
    margin: 1rem 0 1.25rem;
    color: ${protocolTheme.muted};
    font-size: 0.92rem;
  }

  /* Toolbar Links & Picker */
  .replica-protocol .protocol-nav-link {
    display: inline-flex;
    align-items: center;
    min-height: 40px;
    padding: 0.45rem 0.85rem;
    border-radius: 10px;
    color: ${protocolTheme.pine};
    background: ${protocolTheme.surface};
    border: 1.5px solid #d5dfd4;
    font-weight: 600;
    font-size: 0.88rem;
    text-decoration: none;
    transition: background-color 0.16s ease, border-color 0.16s ease, transform 0.14s ease, box-shadow 0.16s ease;
  }
  .replica-protocol .protocol-nav-link:hover {
    background: #f1f6ef;
    border-color: #b4c7bc;
    transform: translateY(-1px);
    box-shadow: 0 3px 10px rgba(16, 63, 54, 0.07);
  }
  .replica-protocol .protocol-nav-link:active {
    transform: scale(0.985);
  }
  .replica-protocol .protocol-picker {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin-left: auto;
    font-size: 0.85rem;
    font-weight: 550;
    color: #4d655c;
  }
  .replica-protocol .protocol-picker span {
    white-space: nowrap;
  }
  .replica-protocol .protocol-picker select {
    width: auto;
    min-width: 210px;
    max-width: 300px;
    min-height: 40px;
    margin-top: 0;
    padding-top: 0.45rem;
    padding-bottom: 0.45rem;
    background-color: ${protocolTheme.surface};
  }
  .replica-protocol .protocol-retry-box {
    margin-top: 1rem;
  }

  /* Start Form Details */
  .replica-protocol .protocol-start-head {
    margin-bottom: 1.25rem;
  }
  .replica-protocol .protocol-lead {
    margin: 0.35rem 0 0;
    color: ${protocolTheme.muted};
    font-size: 0.92rem;
  }
  .replica-protocol .protocol-meeting-title,
  .replica-protocol .protocol-transcript-field {
    margin-bottom: 1rem;
  }
  .replica-protocol .protocol-start-actions {
    margin-top: 1.25rem;
    display: flex;
    align-items: center;
    gap: 0.85rem;
  }

  /* Side Guide & Recent Meetings */
  .replica-protocol .protocol-guide {
    display: grid;
    gap: 16px;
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
  .replica-protocol .protocol-recent-item {
    width: 100%;
    min-height: 0;
    padding: 11px 13px;
    border-radius: 11px;
    border: 1px solid #e2eae0;
    background: ${protocolTheme.surfaceSoft};
    color: ${protocolTheme.ink};
    text-align: left;
    display: grid;
    gap: 4px;
    transition: background-color 0.16s ease, border-color 0.16s ease, transform 0.14s ease, box-shadow 0.16s ease;
  }
  .replica-protocol .protocol-recent-item:hover:not(:disabled) {
    background: #f1f6ee;
    border-color: #b7cbbd;
    transform: translateY(-1px);
    box-shadow: 0 3px 10px rgba(16, 63, 54, 0.06);
  }
  .replica-protocol .protocol-recent-title {
    font-weight: 620;
    font-size: 0.92rem;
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
    gap: 14px;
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
    font-size: 0.9rem;
    font-weight: 640;
    color: #142f29;
    margin-bottom: 2px;
  }
  .replica-protocol .protocol-steps p {
    margin: 0;
    font-size: 0.83rem;
    line-height: 1.45;
    color: ${protocolTheme.muted};
  }

  /* Active Protocol Columns */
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
  .replica-protocol .protocol-empty {
    margin: 0 0 12px;
    padding: 14px 16px;
    border-radius: 12px;
    border: 1px dashed #cdd9ce;
    background: ${protocolTheme.surfaceSoft};
    color: ${protocolTheme.muted};
    font-size: 0.9rem;
  }

  /* Status Pills & Inline Callouts */
  .replica-protocol .protocol-state {
    display: inline-flex;
    align-items: center;
    border-radius: 99px;
    padding: 0.24rem 0.72rem;
    font-size: 0.77rem;
    font-weight: 650;
    line-height: 1.25;
    background: #fff0d6;
    color: #795214;
    border: 1px solid #f0d7a8;
    white-space: nowrap;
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
    margin: 0.75rem 0 0;
    padding: 0.58rem 0.85rem;
    border-radius: 10px;
    background: #fcf6e8;
    border-left: 3px solid ${protocolTheme.amber};
    color: #6b4912;
    font-size: 0.88rem;
  }
  .replica-protocol .protocol-conflict {
    margin: 0.75rem 0 0;
    padding: 0.65rem 0.85rem;
    border-radius: 10px;
    background: #fff2ec;
    border-left: 3px solid ${protocolTheme.coral};
    color: #6d2612;
    font-size: 0.86rem;
  }

  /* Form Controls */
  .replica-protocol fieldset {
    border: 0;
    padding: 0;
    min-width: 0;
  }
  .replica-protocol .protocol-fields {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.95rem 1rem;
    margin: 1rem 0;
  }
  .replica-protocol .protocol-title {
    grid-column: 1 / -1;
  }
  .replica-protocol label {
    display: block;
    font-size: 0.84rem;
    font-weight: 600;
    color: #355047;
  }
  .replica-protocol small {
    display: block;
    font-size: 0.77rem;
    font-weight: 450;
    color: #5b726a;
    margin-top: 0.3rem;
  }
  .replica-protocol input:not([type='checkbox']),
  .replica-protocol select,
  .replica-protocol textarea {
    display: block;
    width: 100%;
    min-width: 0;
    margin-top: 0.36rem;
    color: ${protocolTheme.ink};
    background-color: ${protocolTheme.surfaceSoft};
    font: inherit;
    font-size: 0.95rem;
    font-weight: 450;
    border: 1.5px solid #cfd9d2;
    border-radius: 10px;
    transition: background-color 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
  }
  .replica-protocol input:not([type='checkbox']),
  .replica-protocol select {
    min-height: 42px;
    padding: 0.52rem 0.78rem;
  }
  .replica-protocol input[type='date'] {
    font-variant-numeric: tabular-nums;
  }
  .replica-protocol select {
    appearance: none;
    -webkit-appearance: none;
    padding-right: 2.35rem;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23103f36' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 0.75rem center;
    background-size: 16px 16px;
    cursor: pointer;
  }
  .replica-protocol textarea {
    resize: vertical;
    min-height: 9.5rem;
    padding: 0.72rem 0.85rem;
    line-height: 1.55;
  }
  .replica-protocol input:not([type='checkbox'])::placeholder,
  .replica-protocol textarea::placeholder {
    color: #82968e;
  }
  .replica-protocol input:not([type='checkbox']):hover:not(:disabled),
  .replica-protocol select:hover:not(:disabled),
  .replica-protocol textarea:hover:not(:disabled) {
    border-color: #a8bbb1;
    background-color: ${protocolTheme.surface};
  }
  .replica-protocol input:not([type='checkbox']):focus,
  .replica-protocol select:focus,
  .replica-protocol textarea:focus {
    outline: none;
    background-color: ${protocolTheme.surface};
    border-color: #145144;
    box-shadow: 0 0 0 3.5px rgba(16, 63, 54, 0.12);
  }
  .replica-protocol input:disabled,
  .replica-protocol select:disabled,
  .replica-protocol textarea:disabled {
    background-color: #f2f4ef;
    color: #657971;
    cursor: not-allowed;
  }
  .replica-protocol :focus-visible {
    outline: 2.5px solid #1b6554;
    outline-offset: 2px;
  }
  .replica-protocol input:not([type='checkbox']):focus-visible,
  .replica-protocol select:focus-visible,
  .replica-protocol textarea:focus-visible {
    outline: none;
    border-color: #145144;
    box-shadow: 0 0 0 3.5px rgba(16, 63, 54, 0.16);
  }

  /* Editorial Quotes & Details */
  .replica-protocol details {
    margin-top: 0.8rem;
  }
  .replica-protocol summary {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.86rem;
    font-weight: 620;
    color: #145144;
    cursor: pointer;
    user-select: none;
    padding: 0.2rem 0;
    transition: color 0.15s ease;
  }
  .replica-protocol summary:hover {
    color: #0b342b;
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

  /* Buttons & Card Controls */
  .replica-protocol button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    min-height: 40px;
    padding: 0.52rem 1rem;
    font: inherit;
    font-size: 0.9rem;
    font-weight: 620;
    color: ${protocolTheme.pine};
    background: ${protocolTheme.surface};
    border: 1.5px solid #cfd9d2;
    border-radius: 10px;
    cursor: pointer;
    touch-action: manipulation;
    transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease, transform 0.12s ease,
      box-shadow 0.16s ease;
  }
  .replica-protocol button:hover:not(:disabled) {
    background: #f2f7f1;
    border-color: #a9bfb3;
    transform: translateY(-1px);
    box-shadow: 0 3px 10px rgba(16, 63, 54, 0.08);
  }
  .replica-protocol button:active:not(:disabled) {
    transform: scale(0.985);
  }
  .replica-protocol button.protocol-primary {
    color: ${protocolTheme.surface};
    background: ${protocolTheme.pine};
    border-color: ${protocolTheme.pine};
    padding: 0.62rem 1.35rem;
    box-shadow: 0 2px 6px rgba(16, 63, 54, 0.18);
  }
  .replica-protocol button.protocol-primary:hover:not(:disabled) {
    background: ${protocolTheme.pineHover};
    border-color: ${protocolTheme.pineHover};
    box-shadow: 0 5px 16px rgba(16, 63, 54, 0.24);
  }
  .replica-protocol button.protocol-link-btn {
    border: 0;
    padding: 0;
    min-height: 0;
    background: transparent;
    color: ${protocolTheme.pine};
    text-decoration: underline;
    text-underline-offset: 3px;
    font-weight: 620;
    font-size: 0.86rem;
    box-shadow: none;
  }
  .replica-protocol button.protocol-link-btn:hover:not(:disabled) {
    background: transparent;
    color: ${protocolTheme.pineDeep};
    transform: none;
    box-shadow: none;
  }
  .replica-protocol button:disabled {
    opacity: 0.52;
    cursor: not-allowed;
    transform: none;
    box-shadow: none;
  }
  .replica-protocol .protocol-select {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.88rem;
    font-weight: 560;
    color: #244039;
    cursor: pointer;
  }
  .replica-protocol input[type='checkbox'] {
    width: 1.15rem;
    height: 1.15rem;
    margin: 0;
    accent-color: ${protocolTheme.pine};
    cursor: pointer;
  }
  .replica-protocol .protocol-publish-hint {
    font-size: 0.86rem;
    font-weight: 600;
    color: #466157;
  }
  .replica-protocol .protocol-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  /* Responsive Breakpoints */
  @media (max-width: 920px) {
    .replica-protocol .protocol-sidebar {
      position: static;
    }
  }
  @media (max-width: 700px) {
    .replica-protocol .protocol-fields,
    .replica-protocol .protocol-skel-fields {
      grid-template-columns: 1fr;
      gap: 0.75rem;
    }
    .replica-protocol input:not([type='checkbox']),
    .replica-protocol select,
    .replica-protocol textarea {
      font-size: 16px;
    }
    .replica-protocol button {
      min-height: 44px;
    }
    .replica-protocol .protocol-picker {
      margin-left: 0;
      width: 100%;
      flex-direction: column;
      align-items: stretch;
      gap: 0.35rem;
    }
    .replica-protocol .protocol-picker select {
      max-width: none;
      min-width: 0;
      width: 100%;
    }
  }

  /* Reduced Motion */
  @media (prefers-reduced-motion: reduce) {
    .replica-protocol .protocol-start-grid,
    .replica-protocol .protocol-layout,
    .replica-protocol article,
    .replica-protocol .protocol-note,
    .replica-protocol .protocol-notice,
    .replica-protocol .protocol-wave i,
    .replica-protocol .protocol-skel-bar,
    .replica-protocol .protocol-skel-pill,
    .replica-protocol .protocol-skel-input {
      animation: none !important;
    }
    .replica-protocol button,
    .replica-protocol .protocol-nav-link,
    .replica-protocol .protocol-recent-item,
    .replica-protocol article,
    .replica-protocol input,
    .replica-protocol select,
    .replica-protocol textarea {
      transition: none !important;
    }
    .replica-protocol button:hover,
    .replica-protocol button:active,
    .replica-protocol .protocol-nav-link:hover,
    .replica-protocol .protocol-nav-link:active,
    .replica-protocol .protocol-recent-item:hover,
    .replica-protocol article:hover {
      transform: none !important;
    }
  }
`

export function ProtocolEmotionProvider({
  children,
  cache,
}: {
  children: ReactNode
  cache?: EmotionCache
}) {
  const activeCache = useMemo(() => cache ?? createProtocolEmotionCache(), [cache])
  return (
    <CacheProvider value={activeCache}>
      <ThemeProvider theme={protocolTheme}>
        <Global styles={protocolGlobalStyles} />
        {children}
      </ThemeProvider>
    </CacheProvider>
  )
}
