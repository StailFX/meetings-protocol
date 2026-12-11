/// <reference types="vite/client" />
import { createRoot } from 'react-dom/client'
import Screen from './Screen'
import LiveProtocol, { type ProtocolContext } from './LiveProtocol'
import styles from './protocol.css?inline'
export const contractVersion = 1 as const
export function mount(element: HTMLElement, context?: ProtocolContext) {
  const root = createRoot(element)
  const demo = new URLSearchParams(location.search).get('demo') === '1'
  root.render(
    <>
      <style>{styles}</style>
      {demo ? (
        <>
          <a href={location.pathname}>Вернуться к протоколу</a>
          <Screen />
        </>
      ) : (
        <LiveProtocol boardUrl={import.meta.env.VITE_BOARD_URL} context={context} />
      )}
    </>,
  )
  return { unmount: () => root.unmount() }
}
