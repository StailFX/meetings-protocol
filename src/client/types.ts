export type Fields = {
  assigneeUserId?: string | null
  title: string
  assignee: string | null
  dueDate: string | null
}

export type RelatedTask = {
  id: string
  title: string
  status: string
  assignee?: string | null
  dueDate?: string | null
}

export type AgentMeta = {
  model: string
  chunks: number
  attempts: number
  repairs: number
  relatedMatches: number
  durationMs?: number
  tokens?: {
    prompt: number
    completion: number
    total: number
  }
}

export type RunProgressEvent =
  | { stage: 'plan'; chunks: number }
  | { stage: 'chunk_start'; chunk: number; total: number }
  | { stage: 'chunk_repair'; chunk: number; total: number }
  | { stage: 'chunk_done'; chunk: number; total: number; completed: number }
  | { stage: 'finalize'; chunks: number }
  | { stage: 'manual' }

export type Action = Fields & {
  id: string
  segmentId: string
  quote: string
  taskId: string | null
  dismissed?: boolean
  origins?: Partial<Record<keyof Fields, 'source' | 'manual'>>
  clarificationHint?: string
  relatedTask?: RelatedTask
}

export type DecisionItem = { id?: string; text: string; segmentId: string }

export type OpenQuestionItem = {
  id?: string
  text: string
  segmentId: string
  status?: string
  quote?: string
}

export type Run = {
  runId: string
  meetingId: string
  meetingTitle?: string
  sourceRevisionId: string
  revision: number
  phase?: 'awaiting_clarification' | 'review' | 'published' | string
  participants: string[]
  meetingDate: string
  timeZone: string
  mode: 'live' | 'manual'
  actions: Action[]
  segments: { id: string; text: string }[]
  decisions: DecisionItem[]
  openQuestions: OpenQuestionItem[]
  agentMeta?: AgentMeta
}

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

export type TeamAccount = { id: string; name: string; role: string }
