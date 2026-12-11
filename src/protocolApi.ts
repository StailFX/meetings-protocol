export type Fields = { title: string; assignee: string | null; dueDate: string | null }
export type Action = Fields & {
  id: string
  segmentId: string
  quote: string
  taskId: string | null
  origins?: Partial<Record<keyof Fields, 'source' | 'manual'>>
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

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

async function fetchJson(url: string, options: RequestInit): Promise<{ response: Response; value: any }> {
  let response: Response
  try {
    response = await fetch(url, options)
  } catch {
    throw new ApiError(0, 'Нет связи с сервисом протокола. Проверьте подключение и повторите запрос.')
  }
  const value = await response.json().catch(() => null)
  return { response, value }
}

async function fetchSession(baseUrl: string, force: boolean): Promise<{ ok: boolean; sessionToken?: string }> {
  const crossOrigin = isCrossOrigin(baseUrl)
  const options: RequestInit = {
    credentials: crossOrigin ? 'include' : 'same-origin',
    cache: 'no-store',
  }
  if (!force) {
    const existing = readSessionToken()
    if (existing) options.headers = { 'X-Replica-Session': existing }
  }
  const { response, value } = await fetchJson(baseUrl + '/session', options)
  if (!response.ok || value === null) {
    const message = typeof value?.detail === 'string' ? value.detail : 'Сервис протокола не вернул результат.'
    throw new ApiError(response.status, message, typeof value?.code === 'string' ? value.code : undefined)
  }
  if (typeof value.sessionToken === 'string' && value.sessionToken) {
    writeSessionToken(value.sessionToken)
  }
  sessionReadyForBase = baseUrl
  return value as { ok: boolean; sessionToken?: string }
}

export async function ensureSession(force = false): Promise<string | null> {
  const baseUrl = resolveApiBaseUrl()
  if (!force && sessionReadyForBase === baseUrl && readSessionToken()) {
    return readSessionToken()
  }
  if (!force && sessionInFlight) return sessionInFlight
  const task = fetchSession(baseUrl, force)
    .then(() => readSessionToken())
    .finally(() => {
      if (sessionInFlight === task) sessionInFlight = null
    })
  sessionInFlight = task
  return task
}

export async function api<T>(path: string, body?: object): Promise<T> {
  const baseUrl = resolveApiBaseUrl()
  if (path === '/session') {
    return (await fetchSession(baseUrl, false)) as T
  }
  if (sessionReadyForBase !== baseUrl && !readSessionToken()) {
    await ensureSession(false)
  }
  const crossOrigin = isCrossOrigin(baseUrl)
  const execute = () => {
    const options: RequestInit = {
      credentials: crossOrigin ? 'include' : 'same-origin',
      cache: 'no-store',
    }
    const headers: Record<string, string> = {}
    const token = readSessionToken()
    if (token) headers['X-Replica-Session'] = token
    if (body) {
      options.method = 'POST'
      headers['Content-Type'] = 'application/json'
      options.body = JSON.stringify(body)
    }
    if (Object.keys(headers).length > 0) options.headers = headers
    return fetchJson(baseUrl + path, options)
  }

  let { response, value } = await execute()
  if (response.status === 401) {
    writeSessionToken(null)
    sessionReadyForBase = null
    if (!body) {
      await ensureSession(true)
      const retried = await execute()
      response = retried.response
      value = retried.value
    }
  }
  if (!response.ok || value === null) {
    const message = typeof value?.detail === 'string' ? value.detail : 'Сервис протокола не вернул результат.'
    throw new ApiError(response.status, message, typeof value?.code === 'string' ? value.code : undefined)
  }
  return value as T
}

// A tab holds only its unacknowledged command so a reload can replay it verbatim.
const pendingKey = 'replica.protocol.pending.v2'
const rejectedKey = 'replica.protocol.rejected-input.v1'

export function rejectedInput(): Record<string, unknown> | null {
  try {
    return JSON.parse(sessionStorage.getItem(rejectedKey) || 'null')
  } catch {
    sessionStorage.removeItem(rejectedKey)
    return null
  }
}
type Command = { path: string; body: Record<string, unknown>; requestId: string }
export function pendingCommand(): Command | null {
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
    const result = await api<T>(command.path, { ...command.body, requestId: command.requestId })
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
        command.path === '/runs' && error.status === 503 && error.code === 'provider_failed'
      if (providerRejected) sessionStorage.setItem(rejectedKey, JSON.stringify(command.body))
      if (finalClientError || providerRejected) clear()
    }
    throw error
  }
}

export function replay(command: Command): Promise<Run | { run: Run }> {
  return submitCommand(command)
}

export function mutate<T>(path: string, body: Record<string, unknown>): Promise<T> {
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
