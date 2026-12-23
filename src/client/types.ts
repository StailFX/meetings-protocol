export type {
  Action,
  AgentMeta,
  DecisionItem,
  Fields,
  OpenQuestionItem,
  RelatedTask,
  Run,
  RunProgressEvent,
  TeamAccount,
} from './runTypes'

export type ActiveRunScope =
  | {
      mode?: 'team' | 'legacy'
      team?: { id: string }
      user?: { id: string } | null
    }
  | null
  | undefined

export type ApiRequestOptions = {
  apiBaseUrl?: string
  signal?: AbortSignal
}

export type ProtocolCommandsOptions = {
  apiBaseUrl?: string
  activeRunStorageKey?: string
}

export type PendingCommand = {
  path: string
  body: Record<string, unknown>
  requestId: string
}
