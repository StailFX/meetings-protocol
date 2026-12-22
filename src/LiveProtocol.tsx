import { useContext, useState } from 'react'
import { Provider, ReactReduxContext } from 'react-redux'
import { createProtocolStore } from './store'
import { LiveProtocolView } from './protocol/LiveProtocolView'
import type { LiveProtocolProps, ProtocolContext, ProtocolMeetingItem } from './protocol/types'

export type { LiveProtocolProps, ProtocolContext, ProtocolMeetingItem }

function hasProtocolSlice(store: unknown): boolean {
  try {
    const state = (store as { getState?: () => unknown } | null)?.getState?.()
    return typeof state === 'object' && state !== null && 'protocol' in state
  } catch {
    return false
  }
}

export default function LiveProtocol(props: LiveProtocolProps) {
  const existingReduxContext = useContext(ReactReduxContext)
  const reuseAncestorStore = Boolean(
    existingReduxContext?.store && hasProtocolSlice(existingReduxContext.store),
  )
  const [fallbackStore] = useState(() =>
    reuseAncestorStore
      ? null
      : createProtocolStore({
          aiParseEnabled: props.aiParseEnabled ?? props.context?.flags?.aiParse ?? true,
          provider: props.context?.appConfig?.defaultProvider,
        }),
  )

  if (reuseAncestorStore || !fallbackStore) {
    return <LiveProtocolView {...props} />
  }

  return (
    <Provider store={fallbackStore}>
      <LiveProtocolView {...props} />
    </Provider>
  )
}
