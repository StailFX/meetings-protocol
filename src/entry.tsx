/// <reference types="vite/client" />
import { useEffect, useState, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Provider } from 'react-redux'
import { Button } from '@replica/ui'
import Screen from './Screen'
import LiveProtocol, { type ProtocolContext, type ProtocolMeetingItem } from './LiveProtocol'
import { api, setApiBaseUrl } from './protocolApi'
import {
  getDefaultBrojsRuntime,
  loadBrojsRuntime,
  resolveBooleanFeature,
  type BrojsRuntimeConfig,
} from './brojsRuntime'
import { createProtocolStore, type ProtocolStore } from './store'
import { ProtocolEmotionProvider } from './theme'

export const contractVersion = 1 as const

const standaloneServices: NonNullable<ProtocolContext['services']> = {
  listMeetings: () => api<{ meetings: ProtocolMeetingItem[] }>('/runs').then((d) => d.meetings ?? []),
}

function resolveBoardUrl(): string | undefined {
  if (import.meta.env.VITE_BOARD_URL) return import.meta.env.VITE_BOARD_URL
  if (typeof window !== 'undefined' && window.location.hostname.toLowerCase() === 'ift-1.brojs.ru') {
    return '/meetings-board'
  }
  return undefined
}

function ProtocolApp({
  context,
  boardUrl,
  aiParseEnabled,
  store,
}: {
  context?: ProtocolContext
  boardUrl?: string
  aiParseEnabled?: boolean
  store?: ProtocolStore
}) {
  const demo = typeof location !== 'undefined' && new URLSearchParams(location.search).get('demo') === '1'
  const search = typeof location !== 'undefined' ? location.search : ''
  const resolvedAiParse =
    aiParseEnabled ??
    (context?.embedded
      ? (context.flags?.aiParse ?? true)
      : resolveBooleanFeature('aiParse', context?.flags?.aiParse, search, true))
  const [localStore] = useState(() => store ?? createProtocolStore({ aiParseEnabled: resolvedAiParse }))
  const activeStore = store ?? localStore

  return (
    <ProtocolEmotionProvider>
      <Provider store={activeStore}>
        {demo ? (
          <>
            <Button as="a" variant="secondary" href={location.pathname}>Вернуться к протоколу</Button>
            <Screen />
          </>
        ) : (
          <LiveProtocol
            boardUrl={boardUrl ?? resolveBoardUrl()}
            aiParseEnabled={resolvedAiParse}
            context={context}
          />
        )}
      </Provider>
    </ProtocolEmotionProvider>
  )
}

function StandaloneProtocol({
  runtime,
  store,
}: {
  runtime?: BrojsRuntimeConfig
  store?: ProtocolStore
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
  const effectiveBoardUrl = import.meta.env.VITE_BOARD_URL || effective.boardHref

  return (
    <ProtocolApp
      store={store}
      boardUrl={effectiveBoardUrl}
      aiParseEnabled={effective.aiParseEnabled}
      context={{
        basePath: '/meetings-protocol',
        apiBaseUrl: effective.apiBaseUrl,
        flags: { aiParse: effective.aiParseEnabled },
        services: standaloneServices,
      }}
    />
  )
}

export default { default: StandaloneProtocol }

let standaloneRoot: Root | undefined
let standaloneGeneration = 0

function isElement(value: unknown): value is HTMLElement {
  return (
    typeof value === 'object' &&
    value !== null &&
    ((typeof HTMLElement !== 'undefined' && value instanceof HTMLElement) ||
      (value as { nodeType?: number }).nodeType === 1)
  )
}

export function mount(element: HTMLElement, context?: ProtocolContext): { unmount: () => void }
export function mount(Component: ComponentType, element: HTMLElement): void
export function mount(
  arg1: HTMLElement | ComponentType,
  arg2?: ProtocolContext | HTMLElement,
): { unmount: () => void } | void {
  if (isElement(arg1)) {
    const context = arg2 as ProtocolContext | undefined
    const search = typeof location !== 'undefined' ? location.search : ''
    const aiParseEnabled = context?.embedded
      ? (context.flags?.aiParse ?? true)
      : resolveBooleanFeature('aiParse', context?.flags?.aiParse, search, true)
    const store = createProtocolStore({ aiParseEnabled })
    const root = createRoot(arg1)
    root.render(<ProtocolApp context={context} aiParseEnabled={aiParseEnabled} store={store} />)
    return { unmount: () => root.unmount() }
  }
  const element = arg2 as HTMLElement | undefined
  if (!isElement(element)) return
  const Component = typeof arg1 === 'function' ? arg1 : StandaloneProtocol
  unmount()
  const generation = ++standaloneGeneration
  const root = createRoot(element)
  standaloneRoot = root
  if (Component === StandaloneProtocol) {
    void loadBrojsRuntime().then((runtime) => {
      if (generation !== standaloneGeneration || standaloneRoot !== root) return
      setApiBaseUrl(runtime.apiBaseUrl)
      const store = createProtocolStore({ aiParseEnabled: runtime.aiParseEnabled })
      root.render(<StandaloneProtocol runtime={runtime} store={store} />)
    })
    return
  }
  const store = createProtocolStore()
  root.render(
    <ProtocolEmotionProvider>
      <Provider store={store}>
        <Component />
      </Provider>
    </ProtocolEmotionProvider>,
  )
}

export function unmount() {
  standaloneGeneration += 1
  standaloneRoot?.unmount()
  standaloneRoot = undefined
}
