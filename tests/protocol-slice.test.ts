import {
  clearFeedback,
  createProtocolStore,
  selectAiParseEnabled,
  selectApiMode,
  selectBusy,
  selectError,
  selectNotice,
  selectProvider,
  selectRuns,
  selectSelectedRunId,
  setAiParseEnabled,
  setBusy,
  setError,
  setNotice,
  setProvider,
  setRuns,
  setSelectedRunId,
} from '../src/store'

describe('protocolSlice reducer and selectors', () => {
  test('clearing feedback preserves the selected meeting and a pending request', () => {
    const store = createProtocolStore()
    const meetings = [
      { id: 'm1', runId: 'run-1', title: 'Планёрка', meetingDate: '2026-12-09', actionCount: 2 },
    ]
    store.dispatch(setRuns(meetings))
    store.dispatch(setSelectedRunId('run-1'))
    store.dispatch(setBusy(true))
    store.dispatch(setError('Ошибка сети'))
    store.dispatch(setNotice('Правки сохранены.'))

    expect(selectError(store.getState())).toBe('Ошибка сети')
    expect(selectNotice(store.getState())).toBe('Правки сохранены.')

    store.dispatch(clearFeedback())
    expect(selectError(store.getState())).toBe('')
    expect(selectNotice(store.getState())).toBe('')
    expect(selectRuns(store.getState())).toEqual(meetings)
    expect(selectSelectedRunId(store.getState())).toBe('run-1')
    expect(selectBusy(store.getState())).toBe(true)
  })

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

  test('creates isolated store instances per mount', () => {
    const storeA = createProtocolStore()
    const storeB = createProtocolStore()
    storeA.dispatch(setSelectedRunId('run-a'))
    storeA.dispatch(setError('Ошибка A'))

    expect(selectSelectedRunId(storeB.getState())).toBeNull()
    expect(selectError(storeB.getState())).toBe('')
  })
})

test('honors an initial provider preference while disabling AI remains deterministic', () => {
  expect(selectProvider(createProtocolStore({ provider: 'gigachat' }).getState())).toBe('gigachat')
  expect(selectProvider(createProtocolStore({ provider: 'gigachat', aiParseEnabled: false }).getState())).toBe('deterministic')
})
