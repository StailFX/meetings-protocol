import {
  SkeletonCard,
  SkeletonCol,
  SkeletonFields,
  SkeletonGrid,
  SkeletonPanel,
  SkeletonRow,
  SkeletonShimmer,
} from '../styles/skeleton.styles'

export function ProtocolSkeleton() {
  return (
    <SkeletonPanel className="protocol-skeleton" role="status" aria-live="polite" aria-busy="true">
      <span className="protocol-sr-only">Загружаем протокол…</span>
      <SkeletonGrid className="protocol-skeleton-grid" aria-hidden="true">
        <SkeletonCol className="protocol-skeleton-col">
          <SkeletonCard className="protocol-skel-card">
            <SkeletonRow className="protocol-skel-row">
              <SkeletonShimmer className="protocol-skel-bar protocol-skel-title" $height="20px" $width="58%" />
              <SkeletonShimmer className="protocol-skel-pill" $height="24px" $width="112px" $radius="99px" />
            </SkeletonRow>
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-sub" $height="14px" $width="42%" />
            <SkeletonFields className="protocol-skel-fields">
              <SkeletonShimmer className="protocol-skel-input protocol-skel-wide" $height="42px" $radius="10px" $wide />
              <SkeletonShimmer className="protocol-skel-input" $height="42px" $radius="10px" />
              <SkeletonShimmer className="protocol-skel-input" $height="42px" $radius="10px" />
            </SkeletonFields>
          </SkeletonCard>
          <SkeletonCard className="protocol-skel-card">
            <SkeletonRow className="protocol-skel-row">
              <SkeletonShimmer className="protocol-skel-bar protocol-skel-title" $height="20px" $width="58%" />
              <SkeletonShimmer className="protocol-skel-pill" $height="24px" $width="112px" $radius="99px" />
            </SkeletonRow>
            <SkeletonFields className="protocol-skel-fields">
              <SkeletonShimmer className="protocol-skel-input protocol-skel-wide" $height="42px" $radius="10px" $wide />
              <SkeletonShimmer className="protocol-skel-input" $height="42px" $radius="10px" />
              <SkeletonShimmer className="protocol-skel-input" $height="42px" $radius="10px" />
            </SkeletonFields>
          </SkeletonCard>
        </SkeletonCol>
        <SkeletonCol className="protocol-skeleton-col">
          <SkeletonCard className="protocol-skel-card">
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-heading" $height="18px" $width="46%" />
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-line" $height="14px" $width="100%" />
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-line short" $height="14px" $width="72%" />
          </SkeletonCard>
          <SkeletonCard className="protocol-skel-card">
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-heading" $height="18px" $width="46%" />
            <SkeletonShimmer className="protocol-skel-bar protocol-skel-line" $height="14px" $width="100%" />
          </SkeletonCard>
        </SkeletonCol>
      </SkeletonGrid>
    </SkeletonPanel>
  )
}
