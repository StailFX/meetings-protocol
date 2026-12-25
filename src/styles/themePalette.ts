import '@emotion/react'
import { createMfeThemePalette } from '@replica/ui'

export const protocolTheme = createMfeThemePalette({
  colors: {
    pineHover: '#165247',
    bg: '#f6f7f1',
  },
  radii: {
    pill: '99px',
  },
})

export const protocolColors = protocolTheme.colors

export type ProtocolTheme = typeof protocolTheme

declare module '@emotion/react' {
  export interface Theme extends ProtocolTheme {}
}

export function resolveTheme(theme?: Partial<ProtocolTheme>): ProtocolTheme {
  if (!theme || !theme.pine) return protocolTheme
  return { ...protocolTheme, ...theme }
}

export { protocolTone } from './protocolTone'

export const ignoreTransientProps = {
  shouldForwardProp: (prop: string) => prop !== 'as' && !prop.startsWith('$'),
}
