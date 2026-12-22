import { motion } from '@replica/ui'
import styled from '@emotion/styled'
import { ignoreTransientProps, resolveTheme } from './themePalette'

export const RegistrySection = styled.section`
  display: grid;
  gap: 16px;
`

export const RegistryToolbar = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;

  > :last-child {
    flex: 0 1 280px;
    min-width: min(100%, 240px);
  }
`

export const FilterPills = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;

  button {
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid #d2ddd0;
    background: #fff;
    color: #31443c;
    cursor: pointer;
    transition: background ${motion.fast} ${motion.easing},
      border-color ${motion.fast} ${motion.easing},
      color ${motion.fast} ${motion.easing};
  }

  button[aria-pressed='true'] {
    background: #13463c;
    border-color: #13463c;
    color: #f6faf6;
  }

  button:focus-visible {
    outline: 2px solid #2b7548;
    outline-offset: 2px;
  }
`

export const RegistryList = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr));
  gap: 14px;
`

export const RegistryCard = styled.li`
  background: ${({ theme }) => resolveTheme(theme).surface};
  border: 1px solid #dde5dc;
  border-radius: 16px;
  padding: 18px 20px;
  display: grid;
  gap: 10px;
  align-content: space-between;
  transition: border-color ${motion.fast} ${motion.easing},
    box-shadow ${motion.fast} ${motion.easing};

  &:hover {
    border-color: #b7ccb7;
    box-shadow: 0 4px 14px rgba(13, 51, 44, 0.06);
  }

  h3 {
    margin: 0;
    font-size: 16px;
    line-height: 1.35;
    color: ${({ theme }) => resolveTheme(theme).ink};
  }
`

export const StatusPill = styled('span', ignoreTransientProps)<{ $tone: 'review' | 'published' | 'muted' }>`
  display: inline-flex;
  align-items: center;
  width: fit-content;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  background: ${({ $tone }) => ($tone === 'published' ? '#eaf5e4' : $tone === 'review' ? '#fff4e5' : '#eff2ef')};
  color: ${({ $tone }) => ($tone === 'published' ? '#1c5c39' : $tone === 'review' ? '#8c4a08' : '#4a5c54')};
  border: 1px solid ${({ $tone }) => ($tone === 'published' ? '#c8e4bc' : $tone === 'review' ? '#f3d4aa' : '#dbe2db')};
`
