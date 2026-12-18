import { ApiError, createApiClient, errorFromResponse, toApiError } from '@replica/ui/api'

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
export type OpenQuestionItem = { id?: string; text: string; segmentId: string; status?: string; quote?: string }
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

export async function api<T>(
  path: string,
  body?: object,
  onUnauthorized?: () => void,
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE',
): Promise<T> {
  const baseUrl = resolveApiBaseUrl()
  if (!onUnauthorized) {
    if (path === '/session') return (await fetchSession(baseUrl, false)) as T
    if (sessionReadyForBase !== baseUrl && !readSessionToken()) await ensureSession()
  }
  const effectiveMethod = method ?? (body ? 'POST' : 'GET')
  const http = client(baseUrl, onUnauthorized, !onUnauthorized && effectiveMethod === 'GET')
  const value =
    effectiveMethod === 'PATCH'
      ? await http.patch<T>(path, body)
      : effectiveMethod === 'DELETE'
        ? await http.delete<T>(path)
        : effectiveMethod === 'POST'
          ? await http.post<T>(path, body)
          : await http.get<T>(path)
  if (value == null) throw new ApiError({ kind: 'bad_response' })
  return value
}

function createUtf8ChunkDecoder() {
  if (typeof TextDecoder !== 'undefined') {
    const decoder = new TextDecoder('utf-8')
    return (chunk: Uint8Array | undefined, flush: boolean) =>
      chunk ? decoder.decode(chunk, { stream: !flush }) : flush ? decoder.decode() : ''
  }
  const pending: number[] = []
  return (chunk: Uint8Array | undefined, flush: boolean) => {
    if (chunk) {
      for (let i = 0; i < chunk.length; i++) pending.push(chunk[i])
    }
    let split = pending.length
    if (!flush && split > 0) {
      let start = split - 1
      while (start >= 0 && split - start <= 4 && (pending[start] & 0xc0) === 0x80) start--
      if (start >= 0) {
        const lead = pending[start]
        const expected = lead < 0x80 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : 4
        if (split - start < expected) split = start
      }
    }
    const ready = pending.splice(0, split)
    if (!ready.length) return ''
    let hex = ''
    for (const byte of ready) hex += '%' + byte.toString(16).padStart(2, '0')
    try {
      return decodeURIComponent(hex)
    } catch {
      return String.fromCharCode(...ready)
    }
  }
}

async function parseJsonResponseSafe(
  res: Response,
  isTimedOut?: () => boolean,
): Promise<{ empty: boolean; json?: unknown; invalid?: boolean }> {
  if (typeof res.text !== 'function') return { empty: true }
  let text: string
  try {
    text = await res.text()
  } catch (err) {
    if (isTimedOut?.()) throw new ApiError({ kind: 'timeout', cause: err, debug: 'response body timeout' })
    if (err instanceof ApiError) throw err
    const mapped = toApiError(err)
    if (mapped.kind === 'timeout' || mapped.kind === 'aborted' || mapped.kind === 'network') {
      throw mapped
    }
    throw new ApiError({
      kind: res.ok ? 'bad_response' : 'server',
      status: res.status,
      cause: err,
      debug: `response body read failed (HTTP ${res.status})`,
    })
  }
  if (!text) return { empty: true }
  try {
    return { empty: false, json: JSON.parse(text) }
  } catch {
    return { empty: false, invalid: true }
  }
}

async function consumeRunSseStream<T>(
  res: Response,
  onProgress?: (event: RunProgressEvent) => void,
  onTick?: () => void,
  onUnauthorized?: () => void,
): Promise<T> {
  const reader = res.body!.getReader()
  const decode = createUtf8ChunkDecoder()
  let buffer = ''
  let eventName = 'message'
  let dataLines: string[] = []

  const dispatchEvent = (): T | undefined => {
    if (!dataLines.length) {
      eventName = 'message'
      return undefined
    }
    const rawData = dataLines.join('\n')
    const currentEvent = eventName
    eventName = 'message'
    dataLines = []

    if (currentEvent === 'progress') {
      try {
        const parsed = JSON.parse(rawData) as RunProgressEvent
        if (parsed && typeof parsed === 'object' && typeof parsed.stage === 'string') {
          onProgress?.(parsed)
        }
      } catch {
        /* ignore malformed non-terminal progress frames */
      }
      return undefined
    }

    if (currentEvent === 'complete') {
      let parsed: unknown
      try {
        parsed = JSON.parse(rawData)
      } catch {
        throw new ApiError({ kind: 'bad_response', debug: 'invalid SSE complete JSON' })
      }
      void reader.cancel().catch(() => {})
      return parsed as T
    }

    if (currentEvent === 'error') {
      let errBody: Record<string, unknown> | undefined
      try {
        errBody = JSON.parse(rawData) as Record<string, unknown>
      } catch {
        errBody = undefined
      }
      const status = typeof errBody?.status === 'number' ? errBody.status : 500
      const err = errorFromResponse(status, errBody)
      if (err.kind === 'unauthorized') onUnauthorized?.()
      void reader.cancel().catch(() => {})
      throw err
    }

    return undefined
  }

  const processLine = (rawLine: string): T | undefined => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line === '') return dispatchEvent()
    if (line.startsWith(':')) return undefined
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') eventName = value
    else if (field === 'data') dataLines.push(value)
    return undefined
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      onTick?.()
      const text = typeof value === 'string' ? value : decode(value, done)
      if (text) buffer += text
      let nl = buffer.indexOf('\n')
      while (nl !== -1) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        const result = processLine(line)
        if (result !== undefined) return result
        nl = buffer.indexOf('\n')
      }
      if (done) {
        if (buffer.length > 0) {
          const result = processLine(buffer)
          buffer = ''
          if (result !== undefined) return result
        }
        const finalResult = dispatchEvent()
        if (finalResult !== undefined) return finalResult
        throw new ApiError({ kind: 'bad_response', debug: 'SSE stream ended without complete event' })
      }
    }
  } finally {
    reader.releaseLock?.()
  }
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

  function clearCommand(command: Command) {
    if (pendingCommand()?.requestId === command.requestId) sessionStorage.removeItem(pendingKey)
  }

  function completeCommand<T>(command: Command, result: T): T {
    if (command.path === '/runs') {
      const run = result as Run
      localStorage.setItem(activeRunKey, run.runId)
      sessionStorage.removeItem(rejectedKey)
    }
    clearCommand(command)
    return result
  }

  function failCommand(command: Command, error: unknown): never {
    if (error instanceof ApiError) {
      const finalClientError = error.status >= 400 && error.status < 500 && error.status !== 425
      // The service releases its creation receipt on a provider failure, so manual start stays available.
      const providerRejected =
        command.path === '/runs' && (error.status === 429 || Boolean(error.code?.startsWith('provider_')))
      if (providerRejected) sessionStorage.setItem(rejectedKey, JSON.stringify(command.body))
      if (finalClientError || providerRejected) clearCommand(command)
    }
    throw error
  }

  function prepareCommand(path: string, body: Record<string, unknown>): Command {
    const previous = pendingCommand()
    if (previous && (previous.path !== path || JSON.stringify(previous.body) !== JSON.stringify(body))) {
      throw new Error(
        'В этой вкладке остался запрос без подтверждения. Обновите страницу для восстановления результата.',
      )
    }
    const command = previous ?? { path, body, requestId: crypto.randomUUID() }
    sessionStorage.setItem(pendingKey, JSON.stringify(command))
    return command
  }

  async function submitCommand<T>(command: Command): Promise<T> {
    try {
      const result = await api<T>(
        command.path,
        { ...command.body, requestId: command.requestId },
        onUnauthorized,
      )
      return completeCommand(command, result)
    } catch (error) {
      return failCommand(command, error)
    }
  }

  function replay(command: Command): Promise<Run | { run: Run }> {
    return submitCommand(command)
  }

  function mutate<T>(path: string, body: Record<string, unknown>): Promise<T> {
    return submitCommand<T>(prepareCommand(path, body))
  }

  async function mutateStream<T>(
    path: string,
    body: Record<string, unknown>,
    onProgress?: (event: RunProgressEvent) => void,
  ): Promise<T> {
    const command = prepareCommand(path, body)
    const baseUrl = resolveApiBaseUrl()
    const streamUrl = `${baseUrl.replace(/\/+$/, '')}/${command.path.replace(/^\/+/, '')}/stream`
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const resetTimer = () => {
      if (timer !== undefined) clearTimeout(timer)
      if (!controller) return
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 100000)
    }

    try {
      if (!onUnauthorized && sessionReadyForBase !== baseUrl && !readSessionToken()) {
        await ensureSession()
      }
      const headers: Record<string, string> = {
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
      }
      const token = readSessionToken()
      if (token) headers['X-Replica-Session'] = token

      resetTimer()
      let res: Response
      try {
        res = await fetch(streamUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...command.body, requestId: command.requestId }),
          credentials: isCrossOrigin(baseUrl) ? 'include' : 'same-origin',
          cache: 'no-store',
          ...(controller ? { signal: controller.signal } : {}),
        })
      } catch (err) {
        if (timedOut) throw new ApiError({ kind: 'timeout', cause: err, debug: 'SSE stream timeout' })
        throw toApiError(err)
      }

      if (res.status === 404 || res.status === 405) {
        if (timer !== undefined) clearTimeout(timer)
        return await submitCommand<T>(command)
      }

      if (!res.ok) {
        const parsed = await parseJsonResponseSafe(res, () => timedOut)
        const payload = parsed.json && typeof parsed.json === 'object' ? (parsed.json as { detail?: unknown; code?: unknown }) : null
        const err =
          res.status === 402 && typeof payload?.detail === 'string' && payload.detail.trim()
            ? new ApiError({
                kind: 'validation',
                status: 402,
                code: typeof payload.code === 'string' ? payload.code : 'plan_limit_exceeded',
                userMessage: payload.detail.trim(),
                debug: 'HTTP 402',
              })
            : errorFromResponse(res.status, parsed.json, res.headers?.get?.('retry-after'))
        if (err.kind === 'unauthorized') onUnauthorized?.()
        throw err
      }

      const contentType = (res.headers?.get?.('content-type') ?? '').toLowerCase()
      const hasReader = Boolean(res.body && typeof res.body.getReader === 'function')

      if (contentType.includes('text/event-stream') && hasReader) {
        let result: T
        try {
          result = await consumeRunSseStream<T>(res, onProgress, resetTimer, onUnauthorized)
        } catch (err) {
          if (timedOut) throw new ApiError({ kind: 'timeout', cause: err, debug: 'SSE stream timeout' })
          throw toApiError(err)
        }
        return completeCommand(command, result)
      }

      if (!contentType.includes('text/event-stream')) {
        const parsed = await parseJsonResponseSafe(res, () => timedOut)
        if (!parsed.empty && !parsed.invalid && parsed.json != null) {
          return completeCommand(command, parsed.json as T)
        }
      }

      if (timer !== undefined) clearTimeout(timer)
      return await submitCommand<T>(command)
    } catch (error) {
      return failCommand(command, error)
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  return { pendingCommand, rejectedInput, replay, mutate, mutateStream }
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
