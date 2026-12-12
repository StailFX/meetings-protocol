import { configureStore } from '@reduxjs/toolkit'
import {
  initialProtocolState,
  protocolReducer,
  type ProtocolProvider,
  type ProtocolState,
} from './protocolSlice'

export type ProtocolStoreInitialState = Partial<
  Pick<ProtocolState, 'runs' | 'selectedRunId' | 'provider' | 'busy' | 'error' | 'notice' | 'aiParseEnabled'>
>

export function createProtocolStore(initial?: ProtocolStoreInitialState) {
  const aiParseEnabled = initial?.aiParseEnabled ?? initialProtocolState.aiParseEnabled
  const provider: ProtocolProvider = aiParseEnabled
    ? (initial?.provider ?? initialProtocolState.provider)
    : 'deterministic'

  return configureStore({
    reducer: {
      protocol: protocolReducer,
    },
    preloadedState: initial
      ? {
          protocol: {
            ...initialProtocolState,
            ...initial,
            aiParseEnabled,
            provider,
            runs: initial.runs ? [...initial.runs] : [],
          },
        }
      : undefined,
  })
}

export type ProtocolStore = ReturnType<typeof createProtocolStore>
export type RootState = ReturnType<ProtocolStore['getState']>
export type AppDispatch = ProtocolStore['dispatch']

export {
  apiModeToProvider,
  clearFeedback,
  initialProtocolState,
  protocolReducer,
  providerToApiMode,
  selectAiParseEnabled,
  selectApiMode,
  selectBusy,
  selectError,
  selectNotice,
  selectProvider,
  selectRuns,
  selectSelectedRunId,
  setAiParseEnabled,
  setBusy,
  setError,
  setNotice,
  setProvider,
  setRuns,
  setSelectedRunId,
} from './protocolSlice'
export type { ProtocolMeetingItem, ProtocolProvider, ProtocolState } from './protocolSlice'
