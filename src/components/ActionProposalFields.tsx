import { DatePicker, Select, TextField } from '@replica/ui'
import type { Action, Fields, TeamAccount } from '../client/types'
import { matchName, normalizeName, resolveAccountBinding } from '../model/participantUtils'

type ActionProposalFieldsProps = {
  action: Action
  draft?: Partial<Fields>
  fields: Fields
  people: string[]
  accounts?: TeamAccount[] | null
  disabled: boolean
  published: boolean
  today: string
  change: (action: Action, field: keyof Fields, value: string | null) => void
}

export function ActionProposalFields(props: ActionProposalFieldsProps) {
  const { action, draft, fields, people, accounts, disabled, published, today, change } = props
  const { linked, needsAccount, eligibleAccounts } = resolveAccountBinding(fields, published, accounts)
  const locked = disabled || published
  const origin = (key: keyof Fields) =>
    !fields[key]
      ? 'Нужно уточнить'
      : draft?.[key] !== undefined || action.origins?.[key] === 'manual'
        ? 'Введено редактором'
        : 'Из реплики'

  return (
    <fieldset aria-label="Детали поручения" className="protocol-fields" disabled={locked}>
      <TextField
        className="protocol-title"
        label="Формулировка"
        hint={origin('title')}
        disabled={locked}
        value={fields.title}
        onValueChange={(v) => change(action, 'title', v)}
      />
      <Select
        label="Исполнитель"
        hint={origin('assignee')}
        disabled={locked}
        value={matchName(fields.assignee, people) ?? fields.assignee ?? ''}
        onChange={(v) => change(action, 'assignee', v || null)}
        options={[
          { value: '', label: 'Выбрать участника' },
          ...people.map((value) => ({ value, label: value })),
        ]}
      />
      <DatePicker
        label="Срок"
        hint={origin('dueDate')}
        disabled={locked}
        today={today}
        value={fields.dueDate}
        onChange={(v) => change(action, 'dueDate', v)}
        clearable
      />
      {needsAccount &&
        (eligibleAccounts.length > 0 ? (
          <Select
            className="protocol-title"
            label="Аккаунт в команде"
            disabled={locked}
            value={linked && linked.role !== 'viewer' ? linked.id : ''}
            hint={
              linked && linked.role !== 'viewer'
                ? 'Поручение получит этот участник.'
                : 'Без привязки исполнитель не сможет принять поручение.'
            }
            options={eligibleAccounts.map((m) => ({
              value: m.id,
              label: accounts?.some((other) => other.id !== m.id && normalizeName(other.name) === normalizeName(m.name))
                ? `${m.name} · ${m.id.slice(-6)}`
                : m.name,
            }))}
            placeholder="Выберите аккаунт"
            onChange={(id) => change(action, 'assigneeUserId', id)}
          />
        ) : (
          <p className="protocol-question protocol-title">
            Не удалось сопоставить исполнителя. Проверьте назначение на доске.
          </p>
        ))}
    </fieldset>
  )
}
