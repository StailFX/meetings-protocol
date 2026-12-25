import styled from '@emotion/styled'
import { protocolWave } from './animations.styles'
import { protocolTone } from './themePalette'

const waveHeights = [14, 26, 42, 24, 54, 76, 48, 32, 62, 92, 68, 38, 56, 80, 46, 28, 60, 40, 22, 34, 18]

const HeroWaveTrack = styled.div`
  position: absolute;
  right: 3.5%;
  top: 10%;
  height: 80%;
  width: 22%;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  color: ${protocolTone.accent.heroWave};
  pointer-events: none;
  z-index: 1;

  @media (max-width: 560px) {
    display: none;
  }
`

const HeroWaveBar = styled.i`
  display: block;
  width: 4px;
  flex: 0 0 4px;
  border-radius: 99px;
  background: currentColor;
  transform-origin: center;
  animation: ${protocolWave} 1.8s ease-in-out 1;
  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`

export function HeroWave() {
  return (
    <HeroWaveTrack className="protocol-wave" aria-hidden="true">
      {waveHeights.map((height, idx) => (
        <HeroWaveBar
          key={idx}
          style={{
            height: `${height}%`,
            animationDelay: `${(idx * 0.14).toFixed(2)}s`,
          }}
        />
      ))}
    </HeroWaveTrack>
  )
}
