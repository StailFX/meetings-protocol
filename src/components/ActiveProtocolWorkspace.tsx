import type { NoteMutationsState } from '../hooks/useNoteMutations'
import { ProtocolLayout } from '../styled'
import { NotesSection } from './NotesSection'
import { ProtocolActionsColumn, type ProtocolActionsColumnProps } from './ProtocolActionsColumn'

type ActiveProtocolWorkspaceProps = ProtocolActionsColumnProps & {
  notes: NoteMutationsState
}

export function ActiveProtocolWorkspace({ notes, ...actionsProps }: ActiveProtocolWorkspaceProps) {
  return (
    <ProtocolLayout className="protocol-layout">
      <ProtocolActionsColumn {...actionsProps} />
      <NotesSection
        run={actionsProps.run}
        canEdit={actionsProps.canEdit}
        busy={actionsProps.busy}
        sourceId={actionsProps.sourceId}
        segmentOptions={actionsProps.segmentOptions}
        navigate={actionsProps.context?.navigate}
        notes={notes}
      />
    </ProtocolLayout>
  )
}
