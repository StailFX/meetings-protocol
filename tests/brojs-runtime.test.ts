/** @jest-environment jsdom */
import {
  BROJS_VIRTUAL_MODULE_URL,
  loadBrojsRuntime,
  resolveBooleanFeature,
  resolveSafeApiBaseUrl,
  resolveSafeBoardHref,
} from '../src/brojsRuntime'

describe('resolveBooleanFeature', () => {
  test('honors query param overrides over raw BroJS values', () => {
    expect(resolveBooleanFeature('aiParse', true, '?ff_aiParse=0')).toBe(false)
    expect(resolveBooleanFeature('aiParse', true, '?ff_aiParse=false')).toBe(false)
    expect(resolveBooleanFeature('aiParse', true, '?ff_aiParse=off')).toBe(false)
    expect(resolveBooleanFeature('aiParse', false, '?ff_aiParse=1')).toBe(true)
    expect(resolveBooleanFeature('aiParse', false, '?ff_aiParse=true')).toBe(true)
    expect(resolveBooleanFeature('aiParse', false, '?ff_aiParse=on')).toBe(true)
  })

  test('handles BroJS feature objects { on, value }', () => {
    expect(resolveBooleanFeature('aiParse', { on: false, value: 'true' }, '')).toBe(false)
    expect(resolveBooleanFeature('aiParse', { on: true, value: 'false' }, '')).toBe(false)
    expect(resolveBooleanFeature('aiParse', { on: true, value: '0' }, '')).toBe(false)
    expect(resolveBooleanFeature('aiParse', { on: true, value: 'off' }, '')).toBe(false)
    expect(resolveBooleanFeature('aiParse', { on: true, value: 'no' }, '')).toBe(false)
    expect(resolveBooleanFeature('aiParse', { on: true, value: 'true' }, '', false)).toBe(true)
    expect(resolveBooleanFeature('aiParse', { on: true, value: '1' }, '', false)).toBe(true)
    expect(resolveBooleanFeature('aiParse', { on: true, value: 'on' }, '', false)).toBe(true)
    expect(resolveBooleanFeature('aiParse', { on: true, value: 'yes' }, '', false)).toBe(true)
    expect(resolveBooleanFeature('aiParse', { on: true }, '', false)).toBe(true)
  })

  test('handles plain booleans, strings, and default fallback', () => {
    expect(resolveBooleanFeature('aiParse', false, '')).toBe(false)
    expect(resolveBooleanFeature('aiParse', true, '', false)).toBe(true)
    expect(resolveBooleanFeature('aiParse', 'false', '')).toBe(false)
    expect(resolveBooleanFeature('aiParse', 'true', '', false)).toBe(true)
    expect(resolveBooleanFeature('aiParse', undefined, '')).toBe(true)
    expect(resolveBooleanFeature('aiParse', undefined, '', false)).toBe(false)
    expect(resolveBooleanFeature('aiParse', {}, '', false)).toBe(false)
  })
})

describe('resolveSafeApiBaseUrl', () => {
  test('allows safe relative paths and trusted HTTPS origin while stripping trailing slashes', () => {
    expect(resolveSafeApiBaseUrl('/api/', { hostname: 'localhost' })).toBe('/api')
    expect(resolveSafeApiBaseUrl('/v2/api///', { hostname: 'localhost' })).toBe('/v2/api')
    expect(resolveSafeApiBaseUrl('https://replica.readmepls.ru/api/', { hostname: 'ift-1.brojs.ru' })).toBe(
      'https://replica.readmepls.ru/api',
    )
    expect(resolveSafeApiBaseUrl('https://replica.readmepls.ru/custom/', { hostname: 'localhost' })).toBe(
      'https://replica.readmepls.ru/custom',
    )
  })

  test('rejects untrusted origins, protocol-relative URLs, and non-HTTPS URLs', () => {
    const untrusted = [
      'https://evil.example/api',
      'http://replica.readmepls.ru/api',
      '//evil.example/api',
      'https://replica.readmepls.ru.evil.com/api',
      'javascript:alert(1)',
      'https://user:pass@replica.readmepls.ru/api',
      'https://replica.readmepls.ru/api\r\nX-Injected: 1',
      '/api\n/evil',
    ]
    for (const candidate of untrusted) {
      expect(resolveSafeApiBaseUrl(candidate, { hostname: 'localhost' })).toBe('/api')
      expect(resolveSafeApiBaseUrl(candidate, { hostname: 'ift-1.brojs.ru' })).toBe(
        'https://replica.readmepls.ru/api',
      )
      expect(resolveSafeApiBaseUrl(candidate, { hostname: 'static.brojs.ru' })).toBe(
        'https://replica.readmepls.ru/api',
      )
    }
  })
})

describe('resolveSafeBoardHref & loadBrojsRuntime', () => {
  test('resolves board href with safe fallbacks', () => {
    expect(resolveSafeBoardHref('/custom-board', { hostname: 'localhost' })).toBe('/custom-board')
    expect(resolveSafeBoardHref('https://replica.readmepls.ru/board', { hostname: 'localhost' })).toBe(
      'https://replica.readmepls.ru/board',
    )
    expect(resolveSafeBoardHref('http://replica.readmepls.ru/board', { hostname: 'localhost' })).toBe('/board')
    expect(resolveSafeBoardHref('/custom\r\nboard', { hostname: 'localhost' })).toBe('/board')
    expect(resolveSafeBoardHref(undefined, { hostname: 'ift-1.brojs.ru' })).toBe('/meetings-board')
    expect(resolveSafeBoardHref(undefined, { hostname: 'localhost' })).toBe('/board')
    expect(resolveSafeBoardHref('javascript:alert(1)', { hostname: 'ift-1.brojs.ru' })).toBe('/meetings-board')
    expect(resolveSafeBoardHref('//evil.example/board', { hostname: 'localhost' })).toBe('/board')
  })

  test('reads config, feature flag, and navigation from BroJS virtual module with fallbacks', async () => {
    const importMock = jest.fn(async (url: string) => {
      expect(url).toBe(BROJS_VIRTUAL_MODULE_URL)
      return {
        getConfigValue: (key: string) => (key === 'meetings-intake.api' ? 'https://replica.readmepls.ru/api/' : undefined),
        getFeatureValue: (app: string, key: string) =>
          app === 'meetings-protocol' && key === 'aiParse' ? { on: true, value: 'false' } : undefined,
        getNavigationValue: (key: string) => (key === 'meetings-board.main' ? '/meetings-board' : undefined),
      }
    })

    const runtime = await loadBrojsRuntime({
      location: { hostname: 'ift-1.brojs.ru', search: '' },
      system: { import: importMock },
    })
    expect(runtime).toEqual({
      apiBaseUrl: 'https://replica.readmepls.ru/api',
      aiParseEnabled: false,
      boardHref: '/meetings-board',
    })
  })

  test('falls back cleanly when System.import rejects or is absent', async () => {
    const runtimeRejected = await loadBrojsRuntime({
      location: { hostname: 'ift-1.brojs.ru', search: '?ff_aiParse=off' },
      system: { import: async () => Promise.reject(new Error('network error')) },
    })
    expect(runtimeRejected).toEqual({
      apiBaseUrl: 'https://replica.readmepls.ru/api',
      aiParseEnabled: false,
      boardHref: '/meetings-board',
    })

    const runtimeNoSystem = await loadBrojsRuntime({
      location: { hostname: 'localhost', search: '' },
      system: {},
    })
    expect(runtimeNoSystem).toEqual({
      apiBaseUrl: '/api',
      aiParseEnabled: true,
      boardHref: '/board',
    })
  })

  test('treats aiParse omitted from BroJS getFeatures(meetings-protocol) as disabled (unchecked)', async () => {
    const runtime = await loadBrojsRuntime({
      location: { hostname: 'ift-1.brojs.ru', search: '' },
      system: {
        import: async () => ({
          getFeatures: (app: string) => (app === 'meetings-protocol' ? {} : undefined),
          getFeatureValue: () => undefined,
        }),
      },
    })
    expect(runtime.aiParseEnabled).toBe(false)
  })
})
