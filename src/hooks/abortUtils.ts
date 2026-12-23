export function createLinkedAbortController(
  parentSignal?: AbortSignal,
  onAbort?: () => void,
) {
  const controller = new AbortController()
  const handleParentAbort = () => {
    controller.abort(parentSignal?.reason)
    onAbort?.()
  }
  if (parentSignal) {
    if (parentSignal.aborted) handleParentAbort()
    else parentSignal.addEventListener('abort', handleParentAbort, { once: true })
  }
  const cleanup = () => {
    parentSignal?.removeEventListener('abort', handleParentAbort)
    controller.abort()
  }
  return { controller, cleanup }
}
