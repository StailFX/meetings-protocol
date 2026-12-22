import { keyframes } from '@emotion/react'

export const protocolFadeIn = keyframes`
  from {
    opacity: 0.8;
  }
  to {
    opacity: 1;
  }
`

export const protocolWave = keyframes`
  0%, 100% {
    transform: scaleY(0.76);
    opacity: 0.72;
  }
  50% {
    transform: scaleY(1);
    opacity: 0.98;
  }
`

export const protocolShimmer = keyframes`
  0% {
    background-position: 200% 0;
  }
  100% {
    background-position: -200% 0;
  }
`
