export function createUtf8ChunkDecoder() {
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
        const expected =
          lead < 0x80 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : 4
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
