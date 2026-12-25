import styled from '@emotion/styled'
import { protocolShimmer } from './animations.styles'
import { ignoreTransientProps, protocolTone, resolveTheme } from './themePalette'

export const SkeletonPanel = styled.div``

export const SkeletonGrid = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1.85fr) minmax(270px, 1fr);
  gap: 20px;

  @container protocol (max-width: 800px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
`

export const SkeletonCol = styled.div`
  display: grid;
  gap: 16px;
  align-content: start;
`

export const SkeletonCard = styled.div`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid ${protocolTone.border.cardSoft};
  border-radius: 16px;
  padding: 20px;
  display: grid;
  gap: 12px;
`

export const SkeletonRow = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
`

export const SkeletonFields = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
`

export const SkeletonShimmer = styled('span', ignoreTransientProps)<{
  $height: string
  $width?: string
  $radius?: string
  $wide?: boolean
}>`
  display: block;
  height: ${({ $height }) => $height};
  width: ${({ $width }) => $width ?? '100%'};
  border-radius: ${({ $radius }) => $radius ?? '8px'};
  grid-column: ${({ $wide }) => ($wide ? '1 / -1' : 'auto')};
  background: linear-gradient(
    90deg,
    ${protocolTone.surface.shimmerBase} 25%,
    ${protocolTone.surface.shimmerPeak} 50%,
    ${protocolTone.surface.shimmerBase} 75%
  );
  background-size: 200% 100%;
  animation: ${protocolShimmer} 1.5s ease-in-out infinite;
`
