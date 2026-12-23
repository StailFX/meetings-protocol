import { Button, ConfirmDialog } from '@replica/ui'
import { useLiveProtocol } from '../hooks/useLiveProtocol'
import type { LiveProtocolProps } from '../model/types'
import { ProtocolPage, ProtocolSkeleton, ProtocolSurface, StartGrid } from '../styled'
import { ActiveProtocolWorkspace } from './ActiveProtocolWorkspace'
import { NewProtocolForm } from './NewProtocolForm'
import { ProtocolHeader } from './ProtocolHeader'
import { ProtocolRegistry } from './ProtocolRegistry'
import { StartGuideAside } from './StartGuideAside'

export function LiveProtocolView(props: LiveProtocolProps) {
  const { context } = props
  const vm = useLiveProtocol(props)
  const { session, mutations, rowHandlers } = vm

  return (
    <ProtocolSurface
      as={context?.embedded ? 'section' : 'main'}
      $embedded={Boolean(context?.embedded)}
      className={`replica-protocol${context?.embedded ? ' rp-embedded' : ''}`}
      aria-label="Протокол встречи"
    >
      <ConfirmDialog
        open={session.confirmDiscard}
        title="Открыть новую встречу?"
        description="Несохранённые правки будут потеряны."
        onClose={() => session.setConfirmDiscard(false)}
        confirmLabel="Открыть без сохранения"
        disabled={vm.busy}
        onConfirm={vm.startNewMeeting}
      />
      <ProtocolPage $embedded={Boolean(context?.embedded)} className="protocol-page" ref={session.areaRef}>
        <ProtocolHeader
          context={context} registryMode={vm.registryMode} canEdit={vm.canEdit} busy={vm.busy}
          restoring={session.restoring} restoreError={session.restoreError} resumeId={session.resumeId}
          run={session.run} selectedRunId={vm.selectedRunId} pickerItems={vm.pickerItems} board={vm.board}
          error={vm.error} notice={vm.notice} planLimitError={session.planLimitError}
          onFollowBoard={vm.followBoard} onNewMeeting={vm.newMeeting} onOpenMeeting={vm.openMeeting}
          onCopySummary={() => void mutations.copyProtocolSummary()}
        />
        {session.restoring ? (
          <ProtocolSkeleton />
        ) : session.restoreError ? (
          <div className="protocol-retry-box">
            <Button type="button" variant="secondary" onClick={() => session.setAttempt((n) => n + 1)}>
              Повторить загрузку
            </Button>
          </div>
        ) : !session.run && vm.registryMode ? (
          <ProtocolRegistry
            meetings={vm.meetings} canEdit={vm.canEdit} onOpenMeeting={vm.openMeeting}
            onNavigateMeetings={context?.navigate ? () => context.navigate?.('/meetings') : undefined}
          />
        ) : !session.run ? (
          <StartGrid className="protocol-start-grid">
            {vm.canEdit && (
              <NewProtocolForm
                context={context} busy={vm.busy} waiting={vm.waiting} liveProgress={session.liveProgress}
                isAiParseEnabled={vm.isAiParseEnabled} effectiveMode={vm.effectiveMode}
                meetingTitle={session.meetingTitle} text={session.text} participants={session.participants}
                meetingDate={session.zonesState.meetingDate} zone={session.zonesState.zone}
                zones={session.zonesState.zones} fieldErrors={session.fieldErrors} missing={session.missing}
                onMeetingTitleChange={session.setMeetingTitle} onTextChange={session.setText}
                onMeetingDateChange={vm.onMeetingDateChange} onZoneChange={vm.onZoneChange}
                onParticipantsChange={session.setParticipants} onModeChange={vm.onModeChange}
                onHydrateZones={session.zonesState.hydrateZones} onClearFieldErrors={vm.clearFieldErrors}
                onSubmit={mutations.start}
              />
            )}
            <StartGuideAside
              restoring={session.restoring} pickerCount={vm.pickerItems.length}
              meetings={vm.meetings} busy={vm.busy} onOpenMeeting={vm.openMeeting}
            />
          </StartGrid>
        ) : (
          <ActiveProtocolWorkspace
            run={session.run} context={context} canEdit={vm.canEdit} busy={vm.busy} board={vm.board}
            sourceId={session.sourceId} conflict={session.conflict} activeRunToday={session.activeRunToday}
            activeActions={session.activeActions} dismissedActions={session.dismissedActions}
            readyCount={session.readyActionIds.length} selected={session.selected}
            allReadySelected={session.allReadySelected} showPublish={vm.showPublish} showBoard={vm.showBoard}
            accounts={vm.accounts} drafts={session.drafts} segmentOptions={session.segmentOptions}
            onChange={rowHandlers.change} onSave={rowHandlers.saveRow} onToggleSelect={rowHandlers.toggleRow}
            onDismiss={vm.canEdit ? rowHandlers.dismissRow : undefined}
            onRestore={(item) => mutations.dismissAction(item, false)}
            onAddManualAction={mutations.addManualAction} onToggleSelectAll={vm.toggleSelectAll}
            onPublish={mutations.publish} onFollowBoard={vm.followBoard} notes={vm.notes}
          />
        )}
      </ProtocolPage>
    </ProtocolSurface>
  )
}
