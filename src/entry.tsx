/// <reference types="vite/client" />
import { type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Provider } from 'react-redux'
import type { ProtocolContext } from './LiveProtocol'
import {
  loadBrojsRuntime,
  resolveBooleanFeature,
  resolveSafeApiBaseUrl,
  type BrojsRuntimeConfig,
} from './brojsRuntime'
import { ProtocolApp } from './components/ProtocolApp'
import { StandaloneProtocol } from './components/StandaloneProtocol'
import { createProtocolStore, type ProtocolStore } from './store'
import { ProtocolEmotionProvider } from './theme'

export const contractVersion = 1 as const

const ROOT_OPTIONS = { identifierPrefix: 'replica-protocol-' } as const

function ConfiguredStandalone(props: { runtime?: BrojsRuntimeConfig; store?: ProtocolStore }) {
  return <StandaloneProtocol {...props} envBoardUrl={import.meta.env.VITE_BOARD_URL} />
}

export default { default: ConfiguredStandalone }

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
    const rawContext = arg2 as ProtocolContext | undefined
    const context =
      rawContext && rawContext.apiBaseUrl !== undefined
        ? { ...rawContext, apiBaseUrl: resolveSafeApiBaseUrl(rawContext.apiBaseUrl) }
        : rawContext
    const search = typeof location !== 'undefined' ? location.search : ''
    const aiParseEnabled = resolveBooleanFeature('aiParse', context?.flags?.aiParse, search, true)
    const store = createProtocolStore({
      aiParseEnabled,
      provider: context?.appConfig?.defaultProvider,
    })
    const root = createRoot(arg1, ROOT_OPTIONS)
    root.render(
      <ProtocolApp
        context={context}
        envBoardUrl={import.meta.env.VITE_BOARD_URL}
        aiParseEnabled={aiParseEnabled}
        store={store}
      />,
    )
    return { unmount: () => root.unmount() }
  }
  const element = arg2 as HTMLElement | undefined
  if (!isElement(element)) return
  const Component = typeof arg1 === 'function' ? arg1 : ConfiguredStandalone
  unmount()
  const generation = ++standaloneGeneration
  const root = createRoot(element, ROOT_OPTIONS)
  standaloneRoot = root
  if (Component === ConfiguredStandalone) {
    void loadBrojsRuntime().then((runtime) => {
      if (generation !== standaloneGeneration || standaloneRoot !== root) return
      const store = createProtocolStore({ aiParseEnabled: runtime.aiParseEnabled })
      root.render(<ConfiguredStandalone runtime={runtime} store={store} />)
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
