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

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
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
    throw new ApiError(response.status, message)
  }
  return value as T
}

// Keep the same request ID when the server committed but the client missed the response.
// Store a digest so an unacknowledged request never leaves meeting text in browser storage.
export async function mutate<T>(path: string, body: object): Promise<T> {
  const key = 'replica.protocol.pending.v1'
  const payload = new TextEncoder().encode(JSON.stringify([path, body]))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', payload))
  const signature = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
  let previous: { signature?: string; requestId?: string } | null = null
  try {
    previous = JSON.parse(sessionStorage.getItem(key) || 'null')
  } catch {
    /* discard invalid session data */
  }
  const requestId =
    previous?.signature === signature && previous.requestId ? previous.requestId : crypto.randomUUID()
  sessionStorage.setItem(key, JSON.stringify({ signature, requestId }))
  const result = await api<T>(path, { ...body, requestId })
  sessionStorage.removeItem(key)
  return result
}
