import { createContext, useContext, useMemo, type ReactNode } from 'react'
import createCache, { type EmotionCache } from '@emotion/cache'
import { CacheProvider, Global, ThemeProvider, css } from '@emotion/react'
import { globalBaseStyles } from './styles/globalBase.styles'
import { globalCardsStyles } from './styles/globalCards.styles'
import { globalEditorStyles } from './styles/globalEditor.styles'
import { globalResponsiveStyles } from './styles/globalResponsive.styles'
import { protocolColors, protocolTheme, resolveTheme, type ProtocolTheme } from './styles/themePalette'

export { protocolColors, protocolTheme, resolveTheme }
export type { ProtocolTheme }

let browserProtocolCache: EmotionCache | undefined

export function createProtocolEmotionCache(): EmotionCache {
  return createCache({ key: 'rp' })
}

function getDefaultProtocolCache(): EmotionCache {
  if (typeof document === 'undefined') {
    return createProtocolEmotionCache()
  }
  browserProtocolCache ??= createProtocolEmotionCache()
  return browserProtocolCache
}

export const protocolGlobalStyles = css`
  ${globalBaseStyles}
  ${globalCardsStyles}
  ${globalEditorStyles}
  ${globalResponsiveStyles}
`

const ProtocolEmotionContext = createContext(false)

export function ProtocolEmotionProvider({
  children,
  cache,
}: {
  children: ReactNode
  cache?: EmotionCache
}) {
  const hasParent = useContext(ProtocolEmotionContext)
  const activeCache = useMemo(() => cache ?? getDefaultProtocolCache(), [cache])
  if (hasParent && !cache) {
    return <>{children}</>
  }
  return (
    <ProtocolEmotionContext.Provider value={true}>
      <CacheProvider value={activeCache}>
        <ThemeProvider theme={protocolTheme}>
          <Global styles={protocolGlobalStyles} />
          {children}
        </ThemeProvider>
      </CacheProvider>
    </ProtocolEmotionContext.Provider>
  )
}
