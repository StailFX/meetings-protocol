import { ApiError, toApiError } from '@replica/ui/api'
import { createSseEventParser } from './sseParser'
import type { RunProgressEvent } from './types'
import { createUtf8ChunkDecoder } from './utf8Decoder'

export async function consumeRunSseStream<T>(
  res: Response,
  onProgress?: (event: RunProgressEvent) => void,
  onTick?: () => void,
  onUnauthorized?: () => void,
  signal?: AbortSignal,
): Promise<T> {
  if (!res.body) {
    throw new ApiError({ kind: 'bad_response', debug: 'empty SSE stream body' })
  }
  const reader = res.body.getReader()
  const decode = createUtf8ChunkDecoder()
  const cancelReader = () => {
    void reader.cancel().catch(() => {})
  }
  const parser = createSseEventParser<T>({ onProgress, onUnauthorized, cancel: cancelReader })
  let buffer = ''

  try {
    while (true) {
      if (signal?.aborted) {
        cancelReader()
        throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
      }
      const { value, done } = await reader.read()
      if (signal?.aborted) {
        cancelReader()
        throw toApiError(new DOMException('The user aborted a request.', 'AbortError'))
      }
      onTick?.()
      const text = typeof value === 'string' ? value : decode(value, done)
      if (text) buffer += text
      let nl = buffer.indexOf('\n')
      while (nl !== -1) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        const result = parser.processLine(line)
        if (result !== undefined) return result
        nl = buffer.indexOf('\n')
      }
      if (done) {
        if (buffer.length > 0) {
          const result = parser.processLine(buffer)
          buffer = ''
          if (result !== undefined) return result
        }
        const finalResult = parser.flush()
        if (finalResult !== undefined) return finalResult
        throw new ApiError({ kind: 'bad_response', debug: 'SSE stream ended without complete event' })
      }
    }
  } finally {
    reader.releaseLock?.()
  }
}
