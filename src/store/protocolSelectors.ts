import type { ProtocolMeetingItem, ProtocolProvider, ProtocolState } from './protocolSlice'

export type ProtocolSliceRootState = {
  protocol: ProtocolState
}

export function providerToApiMode(provider: ProtocolProvider): 'live' | 'manual' {
  return provider === 'gigachat' ? 'live' : 'manual'
}

export function apiModeToProvider(mode: 'live' | 'manual'): ProtocolProvider {
  return mode === 'live' ? 'gigachat' : 'deterministic'
}

export const selectRuns = (state: ProtocolSliceRootState): readonly ProtocolMeetingItem[] =>
  state.protocol.runs

export const selectSelectedRunId = (state: ProtocolSliceRootState): string | null =>
  state.protocol.selectedRunId

export const selectAiParseEnabled = (state: ProtocolSliceRootState): boolean =>
  state.protocol.aiParseEnabled

export const selectProvider = (state: ProtocolSliceRootState): ProtocolProvider =>
  state.protocol.aiParseEnabled ? state.protocol.provider : 'deterministic'

export const selectApiMode = (state: ProtocolSliceRootState): 'live' | 'manual' =>
  providerToApiMode(selectProvider(state))

export const selectBusy = (state: ProtocolSliceRootState): boolean => state.protocol.busy

export const selectError = (state: ProtocolSliceRootState): string => state.protocol.error

export const selectNotice = (state: ProtocolSliceRootState): string => state.protocol.notice
