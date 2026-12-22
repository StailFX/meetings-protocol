import { ApiError, errorFromResponse, toApiError } from '@replica/ui/api'
import type { RunProgressEvent } from './types'
import { createUtf8ChunkDecoder } from './utf8Decoder'

export async function consumeRunSseStream<T>(
  res: Response,
  onProgress?: (event: RunProgressEvent) => void,
  onTick?: () => void,
  onUnauthorized?: () => void,
  signal?: AbortSignal,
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
      if (signal?.aborted) {
        void reader.cancel().catch(() => {})
        throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
      }
      const { value, done } = await reader.read()
      if (signal?.aborted) {
        void reader.cancel().catch(() => {})
        throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
      }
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
