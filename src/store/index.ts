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
  clearFeedback,
  initialProtocolState,
  protocolReducer,
  setAiParseEnabled,
  setBusy,
  setError,
  setNotice,
  setProvider,
  setRuns,
  setSelectedRunId,
} from './protocolSlice'
export {
  apiModeToProvider,
  providerToApiMode,
  selectAiParseEnabled,
  selectApiMode,
  selectBusy,
  selectError,
  selectNotice,
  selectProvider,
  selectRuns,
  selectSelectedRunId,
} from './protocolSelectors'
export type { ProtocolMeetingItem, ProtocolProvider, ProtocolState } from './protocolSlice'
export type { ProtocolSliceRootState } from './protocolSelectors'
