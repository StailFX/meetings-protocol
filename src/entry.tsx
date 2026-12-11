/// <reference types="vite/client" />
import { createRoot } from 'react-dom/client'
import Screen from './Screen'
import styles from './protocol.css?inline'
export const contractVersion = 1 as const
export function mount(element: HTMLElement, _context: { basePath: string }) {
  const root = createRoot(element)
  root.render(<><style>{styles}</style><Screen /></>)
  return { unmount: () => root.unmount() }
}
