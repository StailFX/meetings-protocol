import type { Action, Fields, TeamAccount } from '../client/types'

export function question(fields: Fields): string | null {
  if (!fields.title.trim()) return 'Как сформулировать поручение?'
  if (!fields.assignee && !fields.dueDate) return 'Кто возьмёт это поручение и к какому сроку?'
  if (!fields.assignee) return 'Кто возьмёт это поручение?'
  if (!fields.dueDate) return 'К какому сроку нужно выполнить поручение?'
  return null
}

export function normalizeName(name: string | null | undefined): string {
  return typeof name === 'string' ? name.trim().toLocaleLowerCase('ru') : ''
}

export function dedupeNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of names) {
    const trimmed = raw.trim()
    const key = normalizeName(trimmed)
    if (trimmed && !seen.has(key)) {
      seen.add(key)
      result.push(trimmed)
    }
  }
  return result
}

export function parseParticipantTags(tags: readonly string[]): string[] {
  const names = tags
    .flatMap((tag) => tag.split(/[;,\n]/))
    .map((tag) => tag.trim())
    .filter(Boolean)
  return dedupeNames(names)
}

export function matchName(name: string | null | undefined, people: readonly string[]): string | null {
  const key = normalizeName(name)
  if (!key) return null
  return people.find((person) => normalizeName(person) === key) ?? null
}

export function computeEditedDraft(
  prevActionDraft: Partial<Fields> | undefined,
  action: Action,
  field: keyof Fields,
  value: string | null,
): Partial<Fields> {
  const edited = { ...prevActionDraft, [field]: value }
  if (action[field] === value) delete edited[field]
  if (field === 'assignee') {
    if (value !== action.assignee && action.assigneeUserId) edited.assigneeUserId = null
    else delete edited.assigneeUserId
  }
  return edited
}

export function resolveAccountBinding(
  fields: Fields,
  published: boolean,
  accounts: TeamAccount[] | null | undefined,
) {
  const matches = accounts?.filter((m) => normalizeName(m.name) === normalizeName(fields.assignee))
  const linked = fields.assigneeUserId
    ? accounts?.find((m) => m.id === fields.assigneeUserId)
    : matches?.length === 1
      ? matches[0]
      : undefined
  const needsAccount = Boolean(
    fields.assignee &&
      !published &&
      accounts !== undefined &&
      (!linked ||
        linked.role === 'viewer' ||
        normalizeName(linked.name) !== normalizeName(fields.assignee) ||
        Boolean(fields.assigneeUserId)),
  )
  const eligibleAccounts = accounts?.filter((m) => m.role !== 'viewer') ?? []
  return { linked, needsAccount, eligibleAccounts }
}
