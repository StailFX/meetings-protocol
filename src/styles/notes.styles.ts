import styled from '@emotion/styled'
import { protocolTone, resolveTheme } from './themePalette'

export const SidebarNoteCard = styled.div`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid ${protocolTone.border.card};
  border-radius: 16px;
  padding: 20px;
  box-shadow: 0 1px 2px rgba(16, 63, 54, 0.04), 0 6px 18px rgba(16, 63, 54, 0.035);
  display: grid;
  gap: 12px;
  min-width: 0;

  & + & {
    margin-top: 16px;
  }

  > p {
    margin: 0;
    font-size: 0.94rem;
    color: ${protocolTone.ink.body};
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  @media (max-width: 560px) {
    padding: 16px;
  }
`

export const DismissedSection = styled.div`
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px dashed ${protocolTone.border.dashed};
`

export const DismissedRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid ${protocolTone.border.dismissed};
  background: ${protocolTone.surface.dismissed};
  margin-top: 8px;

  strong {
    display: block;
    font-size: 14px;
    color: ${protocolTone.ink.dismissed};
    text-decoration: line-through;
  }

  p {
    margin: 4px 0 0;
    font-size: 12.5px;
    color: ${protocolTone.ink.dismissedMuted};
  }
`

export const NoteActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
`
