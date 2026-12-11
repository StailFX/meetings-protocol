/// <reference types="vite/client" />
import type { ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import Screen from './Screen'
import LiveProtocol, { type ProtocolContext, type ProtocolMeetingItem } from './LiveProtocol'
import { api } from './protocolApi'
import styles from './protocol.css?inline'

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

function ProtocolApp({ context }: { context?: ProtocolContext }) {
  const demo = typeof location !== 'undefined' && new URLSearchParams(location.search).get('demo') === '1'
  return (
    <>
      <style>{styles}</style>
      {demo ? (
        <>
          <a href={location.pathname}>Вернуться к протоколу</a>
          <Screen />
        </>
      ) : (
        <LiveProtocol boardUrl={resolveBoardUrl()} context={context} />
      )}
    </>
  )
}

function StandaloneProtocol() {
  return (
    <ProtocolApp
      context={{
        basePath: '/meetings-protocol',
        services: standaloneServices,
      }}
    />
  )
}

export default { default: StandaloneProtocol }

let standaloneRoot: Root | undefined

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
    const root = createRoot(arg1)
    root.render(<ProtocolApp context={arg2 as ProtocolContext | undefined} />)
    return { unmount: () => root.unmount() }
  }
  const element = arg2 as HTMLElement | undefined
  if (!isElement(element)) return
  const Component = typeof arg1 === 'function' ? arg1 : StandaloneProtocol
  unmount()
  standaloneRoot = createRoot(element)
  standaloneRoot.render(<Component />)
}

export function unmount() {
  standaloneRoot?.unmount()
  standaloneRoot = undefined
}
