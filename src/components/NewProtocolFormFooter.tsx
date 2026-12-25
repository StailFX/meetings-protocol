import { Button, ProgressBar } from '@replica/ui'
import { describeRunProgress } from '../model/progressFormatters'
import type { LiveProgressState } from '../model/types'
import { FlagNoticeBanner, ProgressBox } from '../styled'

type NewProtocolFormFooterProps = {
  busy: boolean
  waiting: boolean
  liveProgress: LiveProgressState
  isAiParseEnabled: boolean
  effectiveMode: 'live' | 'manual'
  missing: string
}

function resolveStartHint(
  busy: boolean,
  liveProgress: LiveProgressState,
  waiting: boolean,
  effectiveMode: 'live' | 'manual',
  missing: string,
): string {
  if (!busy) return missing
  if (liveProgress) return ''
  if (waiting) return 'Ждём черновик от сервиса…'
  return effectiveMode === 'live' ? 'GigaChat ищет поручения…' : 'Разбираем реплики…'
}

export function NewProtocolFormFooter({
  busy,
  waiting,
  liveProgress,
  isAiParseEnabled,
  effectiveMode,
  missing,
}: NewProtocolFormFooterProps) {
  const progressDisplay = describeRunProgress(liveProgress)
  const hint = resolveStartHint(busy, liveProgress, waiting, effectiveMode, missing)

  return (
    <>
      {!isAiParseEnabled && (
        <FlagNoticeBanner className="protocol-flag-notice" role="note">
          Авторазбор отключён в настройках стенда — используется разбор по репликам.
        </FlagNoticeBanner>
      )}
      {busy && effectiveMode === 'live' && (
        <ProgressBox className="protocol-progress" aria-live="polite">
          <ProgressBar label={progressDisplay.label} value={progressDisplay.value} tone="pine" />
        </ProgressBox>
      )}
      <div className="protocol-start-actions">
        <Button
          type="submit"
          variant="primary"
          loading={busy}
          disabled={busy || Boolean(missing)}
          aria-describedby="protocol-start-hint"
        >
          Создать черновик
        </Button>
        <span id="protocol-start-hint" role="status">
          {hint}
        </span>
      </div>
    </>
  )
}
