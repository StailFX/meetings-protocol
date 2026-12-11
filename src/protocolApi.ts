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

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

export async function api<T>(path: string, body?: object): Promise<T> {
  const options: RequestInit = { credentials: 'same-origin', cache: 'no-store' }
  if (body) {
    options.method = 'POST'
    options.headers = { 'Content-Type': 'application/json' }
    options.body = JSON.stringify(body)
  }
  let response: Response
  try {
    response = await fetch('/api' + path, options)
  } catch {
    throw new ApiError(0, 'Нет связи с сервисом протокола. Проверьте подключение и повторите запрос.')
  }
  const value = await response.json().catch(() => null)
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
