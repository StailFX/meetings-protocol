import type { Run } from '../protocolApi'
import {
  activeRunKey,
  ApiError,
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
} from '../protocolApi'
import type { ProtocolContext } from './types'
import { formatMeetingDate } from './zoneOptions'

export const guideSteps = [
  {
    num: '01',
    title: 'Вставьте расшифровку',
    desc: 'Скопируйте текст встречи и перечислите участников через запятую.',
  },
  {
    num: '02',
    title: 'Уточните детали',
    desc: 'Сверьте формулировки, исполнителей и сроки с исходными репликами.',
  },
  {
    num: '03',
    title: 'Опубликуйте на доску',
    desc: 'Отметьте готовые поручения — они сразу попадут в командную доску.',
  },
] as const

export const taskStatusLabels: Record<string, string> = {
  todo: 'К выполнению',
  in_progress: 'В работе',
  done: 'Готово',
}

export function formatProtocolForClipboard(run: Run): string {
  const lines: string[] = []
  const title = run.meetingTitle || 'Протокол встречи'
  lines.push(`${title} (${formatMeetingDate(run.meetingDate)})`)
  const active = run.actions.filter((a) => !a.dismissed)
  if (active.length) {
    lines.push('', 'Поручения:')
    for (const a of active) {
      const meta = [a.assignee, a.dueDate ? `до ${formatMeetingDate(a.dueDate)}` : null]
        .filter(Boolean)
        .join(', ')
      lines.push(`- ${a.title}${meta ? ` (${meta})` : ''}`)
    }
  }
  if (run.decisions.length) {
    lines.push('', 'Решения:')
    for (const d of run.decisions) lines.push(`- ${d.text}`)
  }
  if (run.openQuestions.length) {
    lines.push('', 'Открытые вопросы:')
    for (const q of run.openQuestions) lines.push(`- ${q.text}`)
  }
  return lines.join('\n')
}

export function routeRunId(route?: string): string | null {
  const match = route?.split(/[?#]/, 1)[0]?.match(/^\/protocols\/([^/?#]+)\/?$/)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export function sourceHref(meetingId: string, segmentId: string): string {
  return `/sources/${encodeURIComponent(meetingId)}/segments/${encodeURIComponent(segmentId)}`
}

export function boardHref(context?: ProtocolContext, boardUrl?: string): string {
  if (context?.embedded) {
    return `${(context.basePath ?? '/').replace(/\/$/, '')}/board`
  }
  return (
    boardUrl ||
    (window.location.hostname.toLowerCase() === 'ift-1.brojs.ru'
      ? '/meetings-board'
      : new URL(window.location.protocol + '//' + window.location.hostname + ':5175/').href)
  )
}

export function startParams(route?: string, registryMode = false, runKey = activeRunKey) {
  const url = new URL(window.location.href)
  const explicit = routeRunId(route) || url.searchParams.get('runId')
  return {
    runId: explicit || (registryMode ? null : safeStorageGet('local', runKey)),
    segmentId: url.searchParams.get('segmentId'),
  }
}

export function remember(runId: string | null, embedded?: boolean, runKey = activeRunKey) {
  if (runId) safeStorageSet('local', runKey, runId)
  else safeStorageRemove('local', runKey)
  if (embedded) return
  const url = new URL(window.location.href)
  if (runId) {
    url.searchParams.set('runId', runId)
  } else {
    url.searchParams.delete('runId')
    url.searchParams.delete('segmentId')
  }
  window.history.replaceState(window.history.state, '', url)
}

export function message(error: unknown, creating = false): string {
  if (error instanceof ApiError) {
    if (error.status === 402 || error.code === 'plan_limit_exceeded') {
      return error.userMessage && error.userMessage !== 'Сервис временно недоступен. Повторите позже.'
        ? error.userMessage
        : 'Лимит авторазборов тарифа исчерпан. Переключите команду на тариф Team в разделе «Команда».'
    }
    if ((creating || error.code?.startsWith('provider_')) && (error.status === 429 || error.status === 503)) {
      return 'GigaChat сейчас недоступен. Повторите или выберите разбор без модели.'
    }
    if (creating) return error.userMessage
    return [error.userMessage, ...Object.values(error.fields ?? {})].join(' ')
  }
  return error instanceof Error ? error.message : 'Не удалось выполнить запрос.'
}

export function defaultOnUnauthorized(): void {
  window.dispatchEvent(new CustomEvent('replica:unauthorized'))
}
