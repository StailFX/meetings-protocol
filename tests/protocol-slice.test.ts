import {
  createProtocolStore,
  selectAiParseEnabled,
  selectApiMode,
  selectProvider,
  setAiParseEnabled,
  setProvider,
} from '../src/store'

describe('protocolSlice domain invariants', () => {
  test('forces deterministic provider when aiParseEnabled is false', () => {
    const preloaded = createProtocolStore({ aiParseEnabled: false, provider: 'gigachat' })
    expect(selectAiParseEnabled(preloaded.getState())).toBe(false)
    expect(selectProvider(preloaded.getState())).toBe('deterministic')
    expect(selectApiMode(preloaded.getState())).toBe('manual')

    preloaded.dispatch(setProvider('gigachat'))
    expect(selectProvider(preloaded.getState())).toBe('deterministic')
    expect(selectApiMode(preloaded.getState())).toBe('manual')

    const dynamic = createProtocolStore()
    expect(selectProvider(dynamic.getState())).toBe('gigachat')
    dynamic.dispatch(setAiParseEnabled(false))
    expect(selectAiParseEnabled(dynamic.getState())).toBe(false)
    expect(selectProvider(dynamic.getState())).toBe('deterministic')
    expect(selectApiMode(dynamic.getState())).toBe('manual')

    dynamic.dispatch(setAiParseEnabled(true))
    dynamic.dispatch(setProvider('gigachat'))
    expect(selectProvider(dynamic.getState())).toBe('gigachat')
    expect(selectApiMode(dynamic.getState())).toBe('live')
  })
})
