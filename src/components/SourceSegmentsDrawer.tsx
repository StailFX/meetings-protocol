import { Button, Disclosure } from '@replica/ui'
import { sourceHref } from '../model/navigation'
import type { ProtocolContext } from '../model/types'
import { QuoteBox } from '../styled'

type SourceSegmentsDrawerProps = {
  quote: string
  segmentId?: string
  meetingId: string
  highlighted: boolean
  jumpLabel: string
  navigate?: ProtocolContext['navigate']
}

export function SourceSegmentsDrawer({
  quote,
  segmentId,
  meetingId,
  highlighted,
  jumpLabel,
  navigate,
}: SourceSegmentsDrawerProps) {
  const openSource =
    navigate && segmentId ? () => navigate(sourceHref(meetingId, segmentId)) : undefined

  return (
    <div data-segment={segmentId || undefined}>
      <Disclosure
        variant="plain"
        summary="Исходная реплика"
        key={String(highlighted)}
        defaultOpen={highlighted}
      >
        <QuoteBox className="protocol-quote-box">
          <blockquote>{quote}</blockquote>
          {openSource && (
            <p className="protocol-source-jump">
              <Button type="button" variant="ghost" onClick={openSource}>
                {jumpLabel}
              </Button>
            </p>
          )}
        </QuoteBox>
      </Disclosure>
    </div>
  )
}
