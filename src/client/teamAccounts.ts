import { api } from './httpClient'
import type { ApiRequestOptions, TeamAccount } from './types'

export async function listTeamAccounts(
  onUnauthorized: () => void,
  options?: ApiRequestOptions,
): Promise<TeamAccount[]> {
  const data = await api<{ members?: TeamAccount[] }>(
    '/team/members',
    undefined,
    onUnauthorized,
    undefined,
    options,
  )
  if (
    !Array.isArray(data.members) ||
    !data.members.every(
      (m) =>
        m &&
        typeof m.id === 'string' &&
        m.id &&
        typeof m.name === 'string' &&
        m.name.trim() &&
        ['owner', 'lead', 'member', 'viewer'].includes(m.role),
    )
  ) {
    throw new Error('Не удалось проверить состав команды.')
  }
  return data.members.map(({ id, name, role }) => ({ id, name, role }))
}
