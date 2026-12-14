import { ApiError, createApiClient } from '@replica/ui/api'

export { ApiError }

export type Fields = { assigneeUserId?: string | null; title: string; assignee: string | null; dueDate: string | null }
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
}
export type Action = Fields & {
  id: string
  segmentId: string
  quote: string
  taskId: string | null
  origins?: Partial<Record<keyof Fields, 'source' | 'manual'>>
  clarificationHint?: string
  relatedTask?: RelatedTask
}
export type Run = {
  runId: string
  meetingId: string
  meetingTitle?: string
  sourceRevisionId: string
  revision: number
  participants: string[]
  meetingDate: string
  timeZone: string
  mode: 'live' | 'manual'
  actions: Action[]
  segments: { id: string; text: string }[]
  decisions: { text: string; segmentId: string }[]
  openQuestions: { text: string; segmentId: string }[]
  agentMeta?: AgentMeta
}

export const activeRunKey = 'replica.protocol.active.v1'
export const sessionTokenKey = 'replica.session.token.v1'

const brojsHosts = new Set(['ift-1.brojs.ru', 'static.brojs.ru'])
const defaultCrossOriginApiBaseUrl = 'https://replica.readmepls.ru/api'

let configuredBaseUrl: string | undefined
let memorySessionToken: string | null = null
let sessionReadyForBase: string | null = null
let sessionInFlight: Promise<string | null> | null = null

export function setApiBaseUrl(url?: string): void {
  const normalized = url?.trim().replace(/\/+$/, '') || undefined
  if (normalized !== configuredBaseUrl) {
    configuredBaseUrl = normalized
    sessionReadyForBase = null
    sessionInFlight = null
  }
}

export function resolveApiBaseUrl(explicit?: string): string {
  const candidate = (explicit ?? configuredBaseUrl)?.trim()
  if (candidate) return candidate.replace(/\/+$/, '')
  if (typeof window !== 'undefined' && brojsHosts.has(window.location.hostname.toLowerCase())) {
    return defaultCrossOriginApiBaseUrl
  }
  return '/api'
}

export function isCrossOrigin(baseUrl: string): boolean {
  if (typeof window === 'undefined') return false
  try {
    return new URL(baseUrl, window.location.href).origin !== window.location.origin
  } catch {
    return false
  }
}

function readSessionToken(): string | null {
  try {
    const stored = sessionStorage.getItem(sessionTokenKey)
    if (stored) {
      memorySessionToken = stored
      return stored
    }
    memorySessionToken = null
    return null
  } catch {
    return memorySessionToken
  }
}

function writeSessionToken(token: string | null): void {
  memorySessionToken = token
  try {
    if (token) sessionStorage.setItem(sessionTokenKey, token)
    else sessionStorage.removeItem(sessionTokenKey)
  } catch {
    /* in-memory fallback remains populated */
  }
}

function client(baseUrl: string, onUnauthorized?: () => void, renew = false, force = false) {
  return createApiClient({
    baseUrl,
    credentials: isCrossOrigin(baseUrl) ? 'include' : 'same-origin',
    getSessionToken: force ? undefined : readSessionToken,
    timeoutMs: { read: 15000, write: 100000 },
    fetch: (url, options) => fetch(url, { ...options, cache: 'no-store' }),
    onUnauthorized,
    legacyAnonymousSession: renew,
    renewAnonymousSession: () => ensureSession(true),
  })
}

async function fetchSession(baseUrl: string, force: boolean) {
  const value = await client(baseUrl, undefined, false, force).get<{ ok: boolean; sessionToken?: string }>(
    '/session',
  )
  if (!value?.ok) throw new ApiError({ kind: 'bad_response' })
  if (value.sessionToken) writeSessionToken(value.sessionToken)
  sessionReadyForBase = baseUrl
  return value
}

export async function ensureSession(force = false): Promise<string | null> {
  const baseUrl = resolveApiBaseUrl()
  if (!force && sessionReadyForBase === baseUrl && readSessionToken()) {
    return readSessionToken()
  }
  if (!force && sessionInFlight) return sessionInFlight
  if (force) writeSessionToken(null)
  const task = fetchSession(baseUrl, force)
    .then(() => readSessionToken())
    .finally(() => {
      if (sessionInFlight === task) sessionInFlight = null
    })
  sessionInFlight = task
  return task
}

export async function api<T>(path: string, body?: object, onUnauthorized?: () => void): Promise<T> {
  const baseUrl = resolveApiBaseUrl()
  if (!onUnauthorized) {
    if (path === '/session') return (await fetchSession(baseUrl, false)) as T
    if (sessionReadyForBase !== baseUrl && !readSessionToken()) await ensureSession()
  }
  const http = client(baseUrl, onUnauthorized, !onUnauthorized && !body)
  const value = body ? await http.post<T>(path, body) : await http.get<T>(path)
  if (value == null) throw new ApiError({ kind: 'bad_response' })
  return value
}

export function protocolCommands(onUnauthorized?: () => void, userId?: string) {
  const suffix = onUnauthorized ? '.' + encodeURIComponent(userId || 'authenticated') : ''
  // A tab holds only its unacknowledged command so a reload can replay it verbatim.
  const pendingKey = 'replica.protocol.pending.v2' + suffix
  const rejectedKey = 'replica.protocol.rejected-input.v1' + suffix

  function rejectedInput(): Record<string, unknown> | null {
    try {
      return JSON.parse(sessionStorage.getItem(rejectedKey) || 'null')
    } catch {
      sessionStorage.removeItem(rejectedKey)
      return null
    }
  }
  type Command = { path: string; body: Record<string, unknown>; requestId: string }
  function pendingCommand(): Command | null {
    const serialized = sessionStorage.getItem(pendingKey)
    if (!serialized) return null
    try {
      const command = JSON.parse(serialized)
      if (
        typeof command?.requestId === 'string' &&
        typeof command.path === 'string' &&
        /^\/runs(?:\/[A-Za-z0-9_-]+\/(?:answer|publish))?$/.test(command.path) &&
        command.body &&
        typeof command.body === 'object' &&
        !Array.isArray(command.body)
      )
        return command
    } catch {
      /* an interrupted or old tab may contain invalid session data */
    }
    sessionStorage.removeItem(pendingKey)
    return null
  }

  async function submitCommand<T>(command: Command): Promise<T> {
    const clear = () => {
      if (pendingCommand()?.requestId === command.requestId) sessionStorage.removeItem(pendingKey)
    }
    try {
      const result = await api<T>(
        command.path,
        { ...command.body, requestId: command.requestId },
        onUnauthorized,
      )
      if (command.path === '/runs') {
        const run = result as Run
        localStorage.setItem(activeRunKey, run.runId)
        sessionStorage.removeItem(rejectedKey)
      }
      clear()
      return result
    } catch (error) {
      if (error instanceof ApiError) {
        const finalClientError = error.status >= 400 && error.status < 500 && error.status !== 425
        // The service releases its creation receipt on a provider failure, so manual start stays available.
        const providerRejected =
          command.path === '/runs' && (error.status === 429 || error.code?.startsWith('provider_'))
        if (providerRejected) sessionStorage.setItem(rejectedKey, JSON.stringify(command.body))
        if (finalClientError || providerRejected) clear()
      }
      throw error
    }
  }

  function replay(command: Command): Promise<Run | { run: Run }> {
    return submitCommand(command)
  }

  function mutate<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const previous = pendingCommand()
    if (previous && (previous.path !== path || JSON.stringify(previous.body) !== JSON.stringify(body))) {
      throw new Error(
        'В этой вкладке остался запрос без подтверждения. Обновите страницу для восстановления результата.',
      )
    }
    const command = previous ?? { path, body, requestId: crypto.randomUUID() }
    sessionStorage.setItem(pendingKey, JSON.stringify(command))
    return submitCommand<T>(command)
  }

  return { pendingCommand, rejectedInput, replay, mutate }
}

export type TeamAccount = { id: string; name: string; role: string }

export async function listTeamAccounts(onUnauthorized: () => void): Promise<TeamAccount[]> {
  const data = await api<{ members?: TeamAccount[] }>('/team/members', undefined, onUnauthorized)
  if (!Array.isArray(data.members) || !data.members.every(m =>
    m && typeof m.id === 'string' && m.id && typeof m.name === 'string' && m.name.trim() &&
    ['owner', 'lead', 'member', 'viewer'].includes(m.role)
  )) throw new Error('Не удалось проверить состав команды.')
  return data.members.map(({ id, name, role }) => ({ id, name, role }))
}
