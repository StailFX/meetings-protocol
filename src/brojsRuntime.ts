export const BROJS_VIRTUAL_MODULE_URL = 'https://brojs.ru/virtual-module.js'
export const TRUSTED_API_ORIGIN = 'https://replica.readmepls.ru'
export const DEFAULT_BROJS_API_BASE_URL = 'https://replica.readmepls.ru/api'

const BROJS_HOSTS = new Set(['ift-1.brojs.ru', 'static.brojs.ru'])

export type BrojsVirtualModule = {
  getConfigValue?: (key: string) => unknown
  getFeatureValue?: (appName: string, key: string, fallback?: unknown) => unknown
  getFeatures?: (appName: string) => Record<string, unknown> | undefined
  getNavigationValue?: (key: string) => unknown
}

export type BrojsSystemLike = {
  import?: (id: string) => Promise<unknown>
}

export type LocationLike = {
  hostname?: string
  search?: string
}

export type BrojsRuntimeConfig = {
  apiBaseUrl: string
  aiParseEnabled: boolean
  boardHref: string
}

function parseBooleanString(value: string): boolean | undefined {
  const normalized = value.trim().toLowerCase()
  if (normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'no') {
    return false
  }
  if (normalized === 'true' || normalized === '1' || normalized === 'on' || normalized === 'yes') {
    return true
  }
  return undefined
}

export function resolveBooleanFeature(
  key: string,
  raw: unknown,
  search?: string,
  defaultValue = true,
): boolean {
  const query = search ?? (typeof window !== 'undefined' ? window.location.search : '')
  if (query) {
    const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query)
    const override = params.get(`ff_${key}`)
    if (override !== null) {
      const parsedOverride = parseBooleanString(override)
      if (parsedOverride !== undefined) return parsedOverride
    }
  }

  if (typeof raw === 'boolean') return raw

  if (typeof raw === 'string') {
    const parsed = parseBooleanString(raw)
    if (parsed !== undefined) return parsed
  }

  if (typeof raw === 'object' && raw !== null) {
    const record = raw as { on?: unknown; value?: unknown }
    if (record.on === false) return false
    if (typeof record.value === 'string') {
      const parsed = parseBooleanString(record.value)
      if (parsed !== undefined) return parsed
    }
    if (typeof record.value === 'boolean') return record.value
    if (record.on === true) return true
  }

  return defaultValue
}

export function resolveSafeApiBaseUrl(configured: unknown, currentLocation?: LocationLike): string {
  const hostname = (
    currentLocation?.hostname ??
    (typeof window !== 'undefined' ? window.location.hostname : '')
  ).toLowerCase()
  const fallback = BROJS_HOSTS.has(hostname) ? DEFAULT_BROJS_API_BASE_URL : '/api'

  if (typeof configured !== 'string') return fallback
  const trimmed = configured.trim()
  if (!trimmed) return fallback

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return fallback
    const normalized = trimmed.replace(/\/+$/, '')
    return normalized || fallback
  }

  try {
    const parsed = new URL(trimmed)
    if (
      parsed.protocol === 'https:' &&
      parsed.origin === TRUSTED_API_ORIGIN &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    ) {
      return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '')
    }
  } catch {
    return fallback
  }

  return fallback
}

export function resolveSafeBoardHref(configured: unknown, currentLocation?: LocationLike): string {
  const hostname = (
    currentLocation?.hostname ??
    (typeof window !== 'undefined' ? window.location.hostname : '')
  ).toLowerCase()
  const fallback = hostname === 'ift-1.brojs.ru' ? '/meetings-board' : '/board'

  if (typeof configured !== 'string') return fallback
  const trimmed = configured.trim()
  if (!trimmed) return fallback

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return fallback
    return trimmed
  }

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href
    }
  } catch {
    return fallback
  }

  return fallback
}

function unwrapVirtualModule(mod: unknown): BrojsVirtualModule | undefined {
  if (!mod || typeof mod !== 'object') return undefined
  const candidate = mod as BrojsVirtualModule & { default?: BrojsVirtualModule }
  if (
    typeof candidate.getConfigValue === 'function' ||
    typeof candidate.getFeatureValue === 'function' ||
    typeof candidate.getNavigationValue === 'function'
  ) {
    return candidate
  }
  if (candidate.default && typeof candidate.default === 'object') {
    return candidate.default
  }
  return undefined
}

function safeRead<T>(fn: () => T): T | undefined {
  try {
    return fn()
  } catch {
    return undefined
  }
}

export function getDefaultBrojsRuntime(currentLocation?: LocationLike): BrojsRuntimeConfig {
  const search =
    currentLocation?.search ?? (typeof window !== 'undefined' ? window.location.search : '')
  return {
    apiBaseUrl: resolveSafeApiBaseUrl(undefined, currentLocation),
    aiParseEnabled: resolveBooleanFeature('aiParse', undefined, search, true),
    boardHref: resolveSafeBoardHref(undefined, currentLocation),
  }
}

export async function loadBrojsRuntime(options?: {
  location?: LocationLike
  system?: BrojsSystemLike
}): Promise<BrojsRuntimeConfig> {
  const loc =
    options?.location ??
    (typeof window !== 'undefined'
      ? { hostname: window.location.hostname, search: window.location.search }
      : {})
  const system =
    options?.system ??
    (typeof window !== 'undefined'
      ? (window as Window & { System?: BrojsSystemLike }).System
      : undefined)

  let vm: BrojsVirtualModule | undefined
  if (typeof system?.import === 'function') {
    const imported = await system.import(BROJS_VIRTUAL_MODULE_URL).catch(() => undefined)
    vm = unwrapVirtualModule(imported)
  }

  const protocolApi = safeRead(() => vm?.getConfigValue?.('meetings-protocol.api'))
  const rawApi =
    typeof protocolApi === 'string' && protocolApi.trim()
      ? protocolApi
      : safeRead(() => vm?.getConfigValue?.('meetings-intake.api'))

  const protocolMap = safeRead(() => vm?.getFeatures?.('meetings-protocol'))
  const intakeMap = safeRead(() => vm?.getFeatures?.('meetings-intake'))
  const protocolAi =
    safeRead(() => vm?.getFeatureValue?.('meetings-protocol', 'aiParse')) ?? protocolMap?.aiParse
  const intakeAi =
    safeRead(() => vm?.getFeatureValue?.('meetings-intake', 'aiParse')) ?? intakeMap?.aiParse
  const rawAiParse =
    protocolAi !== undefined
      ? protocolAi
      : protocolMap && typeof protocolMap === 'object'
        ? false
        : intakeAi !== undefined
          ? intakeAi
          : intakeMap && typeof intakeMap === 'object'
            ? false
            : undefined

  const rawBoardHref = safeRead(() => vm?.getNavigationValue?.('meetings-board.main'))

  return {
    apiBaseUrl: resolveSafeApiBaseUrl(rawApi, loc),
    aiParseEnabled: resolveBooleanFeature('aiParse', rawAiParse, loc.search ?? '', true),
    boardHref: resolveSafeBoardHref(rawBoardHref, loc),
  }
}
