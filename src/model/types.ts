import type { Action, Fields, Run, RunProgressEvent, TeamAccount } from '../client/types'
import type { ProtocolMeetingItem, ProtocolProvider } from '../store/protocolSlice'

export type { ProtocolMeetingItem, ProtocolProvider }

export type ProtocolContext = {
  auth?: {
    mode?: 'team' | 'legacy'
    role: 'owner' | 'lead' | 'member' | 'viewer'
    user?: { id: string } | null
    team?: { id: string }
    permissions?: readonly string[]
  } | null
  onUnauthorized?: () => void
  basePath?: string
  route?: string
  embedded?: boolean
  registryOnly?: boolean
  apiBaseUrl?: string
  flags?: {
    auth?: boolean
    aiParse?: boolean
  }
  appConfig?: { defaultProvider?: ProtocolProvider }
  navigate?: (path: string) => void
  onChanged?: (entity: 'run' | 'task' | 'question') => void
  signal?: AbortSignal
  services?: {
    listMeetings?: () => Promise<readonly ProtocolMeetingItem[]>
  }
}

export type LiveProtocolProps = {
  boardUrl?: string
  aiParseEnabled?: boolean
  context?: ProtocolContext
}

export type DraftMap = Record<string, Partial<Fields>>
export type Drafts = DraftMap

export type LiveProgressState = {
  event: RunProgressEvent
  completed: number
} | null

export type SidebarNoteItem = { id?: string; text: string; segmentId: string }

export type NoteKind = 'decisions' | 'questions'

export type EditingNoteState = {
  kind: NoteKind
  id: string
  text: string
  segmentId: string
}

export type RegistryFilter = 'all' | 'review' | 'published'

export type PerformTask = (task: (signal: AbortSignal) => Promise<void>) => Promise<void>

export type RosterState = { key: string; accounts: TeamAccount[] | null } | undefined

export type NewActionFormValues = {
  title: string
  assignee: string
  dueDate: string | null
  segmentId: string
}

export type ActionRowHandlers = {
  change: (action: Action, field: keyof Fields, value: string | null) => void
  save: (action: Action) => void
  select: (id: string) => void
  dismiss?: (action: Action) => void
}

export type StartFormDraft = {
  meetingTitle: string
  text: string
  participants: string[]
  zone: string
  meetingDate: string
  effectiveMode: 'live' | 'manual'
}

export type ActiveRunState = {
  run: Run | null
  drafts: DraftMap
  choices: string[]
  conflict: boolean
}
