import { css } from '@emotion/react'

export const globalResponsiveStyles = css`
  @container protocol (max-width: 840px) {
    .replica-protocol .protocol-nav {
      margin-left: 0;
    }
  }
  @media (min-width: 901px) and (min-height: 741px) {
    .replica-protocol article [role='dialog'][data-placement] {
      left: auto;
      right: 0;
    }
  }
  @media (max-width: 560px) {
    .replica-protocol
      :is(.protocol-audio, .protocol-start-actions, article footer, .protocol-publish-bar, .protocol-nav)
      > :is(button, a) {
      width: 100%;
      min-width: 0;
    }
    .replica-protocol #protocol-start-hint:empty {
      display: none;
    }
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
