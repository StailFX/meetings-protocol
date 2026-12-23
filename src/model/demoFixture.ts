import sample from '../../fixtures/gigachat_sample.json'

export const { decisions, proposedActions, openQuestions, clarifications } = sample.expectedAnalysis
export const demoParticipants = [...new Set(sample.segments.map((segment) => segment.speaker))]
export type DemoProposal = (typeof proposedActions)[number]

export function findDemoSegment(segmentId: string) {
  return sample.segments.find((item) => item.id === segmentId)
}

export function demoOrigin(value: string, initial: string | null): string {
  if (!value.trim()) return 'Нужно уточнить'
  return value === initial ? 'Из реплики' : 'Введено редактором'
}

export function demoClarificationFor(assignee: string, dueDate: string, original?: string): string | null {
  if (!assignee && !dueDate) return original ?? 'Кто возьмёт это поручение и к какому сроку?'
  if (!assignee) return 'Кто возьмёт это поручение?'
  if (!dueDate) return 'К какому сроку нужно выполнить поручение?'
  return null
}
