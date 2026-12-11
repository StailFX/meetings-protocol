import { createRoot } from 'react-dom/client'
import Screen from './Screen'
export const contractVersion = 1 as const
export function mount(element: HTMLElement, _context: { basePath: string }) {
  const root = createRoot(element)
  root.render(<Screen />)
  return { unmount: () => root.unmount() }
}
