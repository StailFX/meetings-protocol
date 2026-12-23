import { ApiError, errorFromResponse } from '@replica/ui/api'
import type { RunProgressEvent } from './types'

type SseParserOptions = {
  onProgress?: (event: RunProgressEvent) => void
  onUnauthorized?: () => void
  cancel: () => void
}

export function createSseEventParser<T>({ onProgress, onUnauthorized, cancel }: SseParserOptions) {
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
      cancel()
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
      cancel()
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

  return { processLine, flush: dispatchEvent }
}
