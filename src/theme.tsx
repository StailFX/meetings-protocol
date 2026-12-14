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
    font-size: clamp(30px, 4vw, 44px);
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

  .replica-protocol .protocol-picker {
    width: 300px;
    max-width: 100%;
    grid-template-columns: minmax(0, 1fr);
  }
  .replica-protocol .protocol-picker [role='listbox'] {
    width: 100%;
    overflow-wrap: anywhere;
  }
  @container protocol (max-width: 840px) {
    .replica-protocol .protocol-nav {
      margin-left: 0;
    }
  }
  .replica-protocol .protocol-nav:has([aria-expanded='true']),
  .replica-protocol article:has([aria-haspopup][aria-expanded='true']) {
    position: relative;
    z-index: 3;
  }
  .replica-protocol .protocol-fields > * {
    min-width: 0;
  }
  .replica-protocol fieldset.protocol-fields [role='combobox'] > [id$='-value'] {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .replica-protocol [role='dialog'] {
    max-width: calc(100vw - 24px);
  }
  @media (max-width: 480px) {
    .replica-protocol [role='dialog'][data-placement] {
      left: 50%;
      translate: -50% 0;
    }
  }
  @media (min-width: 701px) {
    .replica-protocol article [role='dialog'][data-placement] {
      left: auto;
      right: 0;
    }
  }
  .replica-protocol .protocol-retry-box {
    margin-top: 16px;
  }

  /* Start Form Details */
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
  .replica-protocol .protocol-lead {
    margin: 8px 0 0;
    color: ${protocolTheme.muted};
    font-size: 14px;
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
  @media (max-width: 560px) {
    .replica-protocol :is(.protocol-audio, .protocol-start-actions, article footer, .protocol-publish-bar, .protocol-nav) > button {
      width: 100%;
      min-width: 0;
    }
    .replica-protocol #protocol-start-hint:empty {
      display: none;
    }
  }

  /* Side Guide & Recent Meetings */
  .replica-protocol .protocol-guide {
    display: grid;
    gap: 20px;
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
  .replica-protocol .protocol-recent-list li {
    min-width: 0;
  }
  .replica-protocol .protocol-recent-item {
    width: 100%;
    min-height: 0;
    padding: 12px;
    border-radius: 11px;
    border: 1px solid #e2eae0;
    background: ${protocolTheme.surfaceSoft};
    color: ${protocolTheme.ink};
    text-align: left;
    white-space: normal;
    line-height: 1.4;
    transition: background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
  }
  .replica-protocol .protocol-recent-item > span {
    display: grid;
    width: 100%;
    min-width: 0;
    gap: 8px;
  }
  .replica-protocol .protocol-recent-item:hover:not([aria-disabled='true']) {
    background: #f1f6ee;
    border-color: #b7cbbd;
    box-shadow: 0 3px 10px rgba(16, 63, 54, 0.06);
  }
  .replica-protocol .protocol-recent-title {
    font-weight: 620;
    font-size: 14px;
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
    background: #eaf3df;
    color: #16483d;
    font-size: 0.76rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .replica-protocol .protocol-steps strong {
    display: block;
    font-size: 14px;
    font-weight: 640;
    color: #142f29;
    margin-bottom: 4px;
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
  .rp-embedded .protocol-sidebar {
    top: 88px;
  }
  .replica-protocol .protocol-empty {
    margin: 0;
    padding: 14px 16px;
    border-radius: 12px;
    border: 1px dashed #cdd9ce;
    background: ${protocolTheme.surfaceSoft};
    color: ${protocolTheme.muted};
    font-size: 14px;
  }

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

  /* Form Controls */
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

  /* Responsive Breakpoints */
  @media (max-width: 900px) {
    .rp-embedded .protocol-sidebar {
      position: static;
    }
  }
  @container protocol (max-width: 800px) {
    .replica-protocol .protocol-sidebar {
      position: static;
    }
  }
  @media (max-width: 700px) {
    .replica-protocol .protocol-start input[enterkeyhint='enter'] {
      min-height: 44px;
    }
    .replica-protocol .protocol-fields :is(input, textarea),
    .replica-protocol .protocol-start :is(input, textarea) {
      font-size: 16px;
    }
    .replica-protocol .protocol-guide,
    .replica-protocol .protocol-sidebar {
      gap: 16px;
    }
    .replica-protocol .protocol-page-head,
    .replica-protocol .protocol-meeting {
      margin-bottom: 16px;
    }
    .replica-protocol .protocol-fields,
    .replica-protocol .protocol-skel-fields {
      grid-template-columns: 1fr;
      gap: 16px;
    }
    .replica-protocol .protocol-picker {
      width: 100%;
      flex-direction: column;
      align-items: stretch;
      gap: 8px;
    }
  }

  /* Reduced Motion */
  @media (prefers-reduced-motion: reduce) {
    .replica-protocol [data-placement],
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
