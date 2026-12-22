import { useEffect, useMemo, useState } from 'react'
import { Provider } from 'react-redux'
import { Button } from '@replica/ui'
import Screen from '../Screen'
import LiveProtocol, { type ProtocolContext, type ProtocolMeetingItem } from '../LiveProtocol'
import { api } from '../protocolApi'
import {
  getDefaultBrojsRuntime,
  loadBrojsRuntime,
  resolveBooleanFeature,
  type BrojsRuntimeConfig,
} from '../brojsRuntime'
import { createProtocolStore, type ProtocolStore } from '../store'
import { ProtocolEmotionProvider } from '../theme'

function resolveDefaultBoardUrl(envBoardUrl?: string): string | undefined {
  if (envBoardUrl) return envBoardUrl
  if (typeof window !== 'undefined' && window.location.hostname.toLowerCase() === 'ift-1.brojs.ru') {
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

export function StandaloneProtocol({
  runtime,
  store,
  envBoardUrl,
}: {
  runtime?: BrojsRuntimeConfig
  store?: ProtocolStore
  envBoardUrl?: string
}) {
  const [resolvedRuntime, setResolvedRuntime] = useState<BrojsRuntimeConfig | undefined>(runtime)

  useEffect(() => {
    if (runtime) {
      setResolvedRuntime(runtime)
      return
    }
    let active = true
    void loadBrojsRuntime().then((loaded) => {
      if (active) setResolvedRuntime(loaded)
    })
    return () => {
      active = false
    }
  }, [runtime])

  const effective = resolvedRuntime ?? getDefaultBrojsRuntime()
  const effectiveBoardUrl = envBoardUrl || effective.boardHref
  const services = useMemo<NonNullable<ProtocolContext['services']>>(
    () => ({
      listMeetings: () =>
        api<{ meetings: ProtocolMeetingItem[] }>('/runs', undefined, undefined, undefined, {
          apiBaseUrl: effective.apiBaseUrl,
        }).then((d) => d.meetings ?? []),
    }),
    [effective.apiBaseUrl],
  )

  return (
    <ProtocolApp
      store={store}
      boardUrl={effectiveBoardUrl}
      envBoardUrl={envBoardUrl}
      aiParseEnabled={effective.aiParseEnabled}
      context={{
        basePath: '/meetings-protocol',
        apiBaseUrl: effective.apiBaseUrl,
        flags: { aiParse: effective.aiParseEnabled },
        services,
      }}
    />
  )
}
