import styled from '@emotion/styled'
import { protocolTone, resolveTheme } from './themePalette'

export const FormPanel = styled.form`
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;

  textarea {
    resize: none;
  }

  width: 100%;
  min-width: 0;
  background: ${({ theme }) => resolveTheme(theme).surface};
  padding: 24px;
  border: 1px solid ${protocolTone.border.card};
  border-radius: 16px;
  box-shadow: 0 1px 2px rgba(16, 63, 54, 0.04), 0 8px 24px rgba(16, 63, 54, 0.04);

  @media (max-width: 560px) {
    padding: 16px;
  }
`

export const PanelCard = styled.section`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid ${protocolTone.border.card};
  border-radius: 16px;
  padding: 24px;
  box-shadow: 0 1px 2px rgba(16, 63, 54, 0.03), 0 6px 18px rgba(16, 63, 54, 0.035);

  @media (max-width: 560px) {
    padding: 16px;
  }
`

export const InlineFormCard = styled.form`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid ${protocolTone.border.cardInline};
  border-radius: 16px;
  padding: 18px 20px;
  display: grid;
  gap: 12px;
  margin-bottom: 14px;
`

export const InlineFormActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
`
