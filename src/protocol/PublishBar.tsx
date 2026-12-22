import type { MouseEvent } from 'react'
import { Button, Disclosure } from '@replica/ui'
import type { Action } from '../protocolApi'
import { PublishBar as PublishBarContainer } from '../styles/layout.styles'
import { DismissedRow, DismissedSection } from '../styles/notes.styles'

type PublishBarProps = {
  showPublish: boolean
  showBoard: boolean
  canEdit: boolean
  busy: boolean
  readyCount: number
  selectedCount: number
  allReadySelected: boolean
  board: string
  dismissedActions: readonly Action[]
  onToggleSelectAll: () => void
  onPublish: () => void
  onFollowBoard: (event: MouseEvent<HTMLAnchorElement>) => void
  onRestoreAction: (action: Action) => void
}

export function PublishBar({
  showPublish,
  showBoard,
  canEdit,
  busy,
  readyCount,
  selectedCount,
  allReadySelected,
  board,
  dismissedActions,
  onToggleSelectAll,
  onPublish,
  onFollowBoard,
  onRestoreAction,
}: PublishBarProps) {
  return (
    <>
      <PublishBarContainer className="protocol-publish-bar">
        {showPublish && canEdit && readyCount > 1 && (
          <Button type="button" variant="secondary" disabled={busy} onClick={onToggleSelectAll}>
            {allReadySelected ? 'Снять выбор' : `Выбрать все готовые (${readyCount})`}
          </Button>
        )}
        {showPublish && (
          <Button
            variant="primary"
            type="button"
            disabled={!canEdit || busy || !selectedCount}
            onClick={onPublish}
          >
            Опубликовать выбранные
          </Button>
        )}
        {selectedCount > 0 && (
          <span className="protocol-publish-hint">Выбрано: {selectedCount}</span>
        )}
        {showBoard && (
          <Button as="a" variant={showPublish ? 'secondary' : 'primary'} href={board} onClick={onFollowBoard}>
            Открыть доску
          </Button>
        )}
      </PublishBarContainer>
      {dismissedActions.length > 0 && (
        <DismissedSection aria-label="Отклонённые предложения">
          <Disclosure variant="plain" summary={`Отклонённые предложения (${dismissedActions.length})`}>
            {dismissedActions.map((item) => (
              <DismissedRow key={item.id}>
                <div>
                  <strong>{item.title}</strong>
                  {item.quote && <p>{item.quote}</p>}
                </div>
                {canEdit && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => onRestoreAction(item)}
                  >
                    Вернуть
                  </Button>
                )}
              </DismissedRow>
            ))}
          </Disclosure>
        </DismissedSection>
      )}
    </>
  )
}
