import { motion } from '@replica/ui'
import styled from '@emotion/styled'
import { ignoreTransientProps, protocolTheme, protocolTone, resolveTheme } from './themePalette'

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
    border: 1px solid ${protocolTone.border.pill};
    background: ${protocolTheme.surface};
    color: ${protocolTone.ink.pill};
    cursor: pointer;
    transition: background ${motion.fast} ${motion.easing},
      border-color ${motion.fast} ${motion.easing},
      color ${motion.fast} ${motion.easing};
  }

  button[aria-pressed='true'] {
    background: ${protocolTone.accent.pineMid};
    border-color: ${protocolTone.accent.pineMid};
    color: ${protocolTone.ink.pillActive};
  }

  button:focus-visible {
    outline: 2px solid ${protocolTone.accent.focus};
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
  border: 1px solid ${protocolTone.border.cardSoft};
  border-radius: 16px;
  padding: 18px 20px;
  display: grid;
  gap: 10px;
  align-content: space-between;
  transition: border-color ${motion.fast} ${motion.easing},
    box-shadow ${motion.fast} ${motion.easing};

  &:hover {
    border-color: ${protocolTone.border.pillHover};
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
  background: ${({ $tone }) => protocolTone.status[$tone].bg};
  color: ${({ $tone }) => protocolTone.status[$tone].ink};
  border: 1px solid ${({ $tone }) => protocolTone.status[$tone].border};
`
