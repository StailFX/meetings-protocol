import styled from '@emotion/styled'

export const RelatedTaskBanner = styled.div`
  margin: 0 0 14px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid #d9d2b0;
  border-left: 4px solid #9a6b16;
  background: #fcf8eb;
  color: #3d2c0a;
  font-size: 0.88rem;
  line-height: 1.45;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  min-width: 0;

  > div {
    min-width: 0;
    flex: 1 1 220px;
    overflow-wrap: anywhere;
  }

  :where(p) {
    margin: 0;
  }

  .protocol-related-meta {
    margin-top: 2px;
    color: #6b5323;
    font-size: 0.82rem;
  }
`
