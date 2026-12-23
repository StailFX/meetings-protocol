import type { Run } from '../client/types'
import type { LiveProgressState } from './types'

export function formatAgentMeta(meta?: Run['agentMeta']): string | null {
  if (!meta) return null
  const parts = ['Цитаты проверены по расшифровке']
  if (meta.chunks > 1) parts.push(`фрагментов: ${meta.chunks}`)
  if (meta.repairs > 0) parts.push(`автоисправлений: ${meta.repairs}`)
  if (meta.relatedMatches > 0) parts.push(`похожих на доске: ${meta.relatedMatches}`)
  return parts.join(' · ')
}

export function describeRunProgress(progress: LiveProgressState): { label: string; value?: number } {
  if (!progress) return { label: 'Готовим разбор расшифровки…' }
  const { event, completed } = progress
  const chunkPct = (total: number, done: number) =>
    Math.min(85, Math.max(20, Math.round(20 + (65 * done) / Math.max(1, total))))

  switch (event.stage) {
    case 'plan':
      return {
        label: event.chunks > 1 ? `Подготовлено фрагментов: ${event.chunks}…` : 'Готовим расшифровку к разбору…',
        value: 15,
      }
    case 'chunk_start':
      return {
        label:
          event.total > 1
            ? `Разбираем фрагмент ${event.chunk} из ${event.total}…`
            : 'Ищем поручения, решения и вопросы…',
        value: chunkPct(event.total, completed),
      }
    case 'chunk_repair':
      return {
        label:
          event.total > 1
            ? `Уточняем привязку цитат (фрагмент ${event.chunk} из ${event.total})…`
            : 'Уточняем привязку цитат…',
        value: Math.max(25, chunkPct(event.total, completed)),
      }
    case 'chunk_done':
      return {
        label:
          event.total > 1
            ? `Готово фрагментов: ${event.completed} из ${event.total}…`
            : 'Разбор фрагмента завершён…',
        value: chunkPct(event.total, event.completed),
      }
    case 'finalize':
      return { label: 'Сверяем поручения с доской команды…', value: 90 }
    case 'manual':
      return { label: 'Разбираем реплики…', value: 50 }
  }
}
