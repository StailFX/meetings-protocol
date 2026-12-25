import { useState } from 'react'
import { Provider } from 'react-redux'
import { Button } from '@replica/ui'
import { isBrojsHost } from '@replica/ui/runtime'
import LiveProtocol, { type ProtocolContext } from '../LiveProtocol'
import Screen from '../Screen'
import { resolveBooleanFeature } from '../brojsRuntime'
import { createProtocolStore, type ProtocolStore } from '../store'
import { ProtocolEmotionProvider } from '../theme'

function resolveDefaultBoardUrl(envBoardUrl?: string): string | undefined {
  if (envBoardUrl) return envBoardUrl
  if (typeof window !== 'undefined' && isBrojsHost(window.location)) {
    return '/meetings-board'
  }
  return undefined
}

export function ProtocolApp({
  context,
  boardUrl,
  envBoardUrl,
  aiParseEnabled,
  store,
}: {
  context?: ProtocolContext
  boardUrl?: string
  envBoardUrl?: string
  aiParseEnabled?: boolean
  store?: ProtocolStore
}) {
  const demo =
    !context?.embedded &&
    typeof location !== 'undefined' &&
    new URLSearchParams(location.search).get('demo') === '1'
  const search = typeof location !== 'undefined' ? location.search : ''
  const resolvedAiParse =
    aiParseEnabled ?? resolveBooleanFeature('aiParse', context?.flags?.aiParse, search, true)
  const [localStore] = useState(
    () =>
      store ??
      createProtocolStore({
        aiParseEnabled: resolvedAiParse,
        provider: context?.appConfig?.defaultProvider,
      }),
  )
  const activeStore = store ?? localStore

  return (
    <ProtocolEmotionProvider>
      <Provider store={activeStore}>
        {demo ? (
          <>
            <Button as="a" variant="secondary" href={location.pathname}>
              Вернуться к протоколу
            </Button>
            <Screen />
          </>
        ) : (
          <LiveProtocol
            boardUrl={boardUrl ?? resolveDefaultBoardUrl(envBoardUrl)}
            aiParseEnabled={resolvedAiParse}
            context={context}
          />
        )}
      </Provider>
    </ProtocolEmotionProvider>
  )
}
