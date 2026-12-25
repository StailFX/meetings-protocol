import type { BrojsVirtualModule } from '@replica/ui/runtime'

function safeRead<T>(fn: () => T): T | undefined {
  try {
    return fn()
  } catch {
    return undefined
  }
}

function resolveAiParseFlag(
  protocolAi: unknown,
  protocolMap: Record<string, unknown> | undefined,
  intakeAi: unknown,
  intakeMap: Record<string, unknown> | undefined,
): unknown {
  if (protocolAi !== undefined) return protocolAi
  if (protocolMap && typeof protocolMap === 'object') return false
  if (intakeAi !== undefined) return intakeAi
  if (intakeMap && typeof intakeMap === 'object') return false
  return undefined
}

export function readBrojsVmValues(vm?: BrojsVirtualModule) {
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

  const rawAiParse = resolveAiParseFlag(protocolAi, protocolMap, intakeAi, intakeMap)
  const rawBoardHref = safeRead(() => vm?.getNavigationValue?.('meetings-board.main'))

  return { rawApi, rawAiParse, rawBoardHref }
}
