import type { AppConfig } from '@shared/domain'
import { projectOfIssue } from '@/components/assistant/mentions'
import type { ChatMessage, PlanEntry } from '@/store/assistantStore'

/** An entry the assistant proposes, drawn in the calendar before it exists. */
export interface Ghost extends PlanEntry {
  /** Colour of the matched project; '' = no match. */
  color: string
}

/** Entries still waiting for the user's decision, per day. */
export function ghostsByDate(messages: ChatMessage[], config: AppConfig): Map<string, Ghost[]> {
  const map = new Map<string, Ghost[]>()
  for (const message of messages) {
    if (message.role !== 'assistant' || (message.status !== 'open' && message.status !== 'saving')) continue
    for (const entry of message.plan) {
      if (entry.worklogId !== null) continue
      const color = projectOfIssue(config, entry.issueKey, entry.connectionId)?.color ?? ''
      map.set(entry.date, [...(map.get(entry.date) ?? []), { ...entry, issueKey: entry.issueKey || entry.newIssue?.summary || '…', color }])
    }
  }
  return map
}
