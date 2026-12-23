import { useEffect, useMemo, useState } from 'react'
import { getDefaultBrojsRuntime, loadBrojsRuntime, type BrojsRuntimeConfig } from '../brojsRuntime'
import { api } from '../protocolApi'
import type { ProtocolContext, ProtocolMeetingItem } from '../model/types'
import type { ProtocolStore } from '../store'
import { ProtocolApp } from './ProtocolApp'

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
