import {
  BROJS_VIRTUAL_MODULE_URL,
  isBrojsHost,
  loadBrojsVirtualModule,
  resolveBooleanFeature,
  resolveSafeApiBaseUrl as resolveUiApiBaseUrl,
  resolveSafeNavigationHref,
  type BrojsSystemLoader,
  type BrojsVirtualModule,
  type HostLocationLike,
} from '@replica/ui/runtime'

export { BROJS_VIRTUAL_MODULE_URL, resolveBooleanFeature }
export type { BrojsVirtualModule }
export type BrojsSystemLike = BrojsSystemLoader
export type LocationLike = HostLocationLike

export const TRUSTED_API_ORIGIN = 'https://replica.readmepls.ru'
export const DEFAULT_BROJS_API_BASE_URL = 'https://replica.readmepls.ru/api'

export type BrojsRuntimeConfig = {
  apiBaseUrl: string
  aiParseEnabled: boolean
  boardHref: string
}

function readHostname(currentLocation?: LocationLike): string {
  return (
    currentLocation?.hostname ??
    (typeof window !== 'undefined' ? window.location.hostname : '')
  ).toLowerCase()
}

export function resolveSafeApiBaseUrl(configured: unknown, currentLocation?: LocationLike): string {
  const host = readHostname(currentLocation)
  const fallback = isBrojsHost(host) ? DEFAULT_BROJS_API_BASE_URL : '/api'
  const resolved = resolveUiApiBaseUrl(configured, fallback, {
    allowedOrigins: [TRUSTED_API_ORIGIN],
    allowLocalHttp: false,
    allowBrojsHosts: false,
  })
  return resolved === '/' ? fallback : resolved
}

export function resolveSafeBoardHref(configured: unknown, currentLocation?: LocationLike): string {
  const fallback = readHostname(currentLocation) === 'ift-1.brojs.ru' ? '/meetings-board' : '/board'
  return resolveSafeNavigationHref(configured, fallback, {
    allowHttps: true,
    allowRelative: true,
    allowHash: false,
  })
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
  const vm = await loadBrojsVirtualModule<BrojsVirtualModule>(BROJS_VIRTUAL_MODULE_URL, 4000, {
    system: options?.system,
  })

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
