import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

export type ProtocolMeetingItem = {
  id: string
  runId: string
  title: string
  meetingDate: string
  phase?: string
  mode?: string
  publishedCount?: number
  actionCount?: number
  questionCount?: number
}

export type ProtocolProvider = 'gigachat' | 'deterministic'

export type ProtocolState = {
  runs: ProtocolMeetingItem[]
  selectedRunId: string | null
  provider: ProtocolProvider
  busy: boolean
  error: string
  notice: string
  aiParseEnabled: boolean
}

export const initialProtocolState: ProtocolState = {
  runs: [],
  selectedRunId: null,
  provider: 'gigachat',
  busy: false,
  error: '',
  notice: '',
  aiParseEnabled: true,
}

const protocolSlice = createSlice({
  name: 'protocol',
  initialState: initialProtocolState,
  reducers: {
    setRuns(state, action: PayloadAction<readonly ProtocolMeetingItem[]>) {
      state.runs = [...action.payload]
    },
    setSelectedRunId(state, action: PayloadAction<string | null>) {
      state.selectedRunId = action.payload
    },
    setProvider(state, action: PayloadAction<ProtocolProvider>) {
      state.provider = state.aiParseEnabled ? action.payload : 'deterministic'
    },
    setAiParseEnabled(state, action: PayloadAction<boolean>) {
      state.aiParseEnabled = action.payload
      if (!action.payload) {
        state.provider = 'deterministic'
      }
    },
    setBusy(state, action: PayloadAction<boolean>) {
      state.busy = action.payload
    },
    setError(state, action: PayloadAction<string>) {
      state.error = action.payload
    },
    setNotice(state, action: PayloadAction<string>) {
      state.notice = action.payload
    },
    clearFeedback(state) {
      state.error = ''
      state.notice = ''
    },
  },
})

export const {
  setRuns,
  setSelectedRunId,
  setProvider,
  setAiParseEnabled,
  setBusy,
  setError,
  setNotice,
  clearFeedback,
} = protocolSlice.actions

export const protocolReducer = protocolSlice.reducer

export default protocolSlice.reducer
