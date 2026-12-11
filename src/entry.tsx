/// <reference types="vite/client" />
import { createRoot } from 'react-dom/client'
import Screen from './Screen'
import LiveProtocol from './LiveProtocol'
import styles from './protocol.css?inline'
export const contractVersion = 1 as const
export function mount(element: HTMLElement, _context: { basePath: string }) {
  const root = createRoot(element)
  const demo = new URLSearchParams(location.search).get('demo') === '1'
  root.render(<><style>{styles}</style>{demo ? <><a href={location.pathname}>Вернуться к протоколу</a><Screen /></> : <LiveProtocol boardUrl={import.meta.env.VITE_BOARD_URL} />}</>)
  return { unmount: () => root.unmount() }
}
