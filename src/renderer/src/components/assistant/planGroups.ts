import type { AppConfig, ProjectSuggestions } from '@shared/domain'
import type { PlanEntry } from '@/store/assistantStore'

/**
 * A plan in the shape the review screen edits: one group per Jira project.
 * An entry keeps its id across the round trip; ones added there get a new one.
 */
export function planToGroups(plan: PlanEntry[], config: AppConfig, model?: string): ProjectSuggestions[] {
  const groups = new Map<string, ProjectSuggestions>()
  for (const entry of plan) {
    const { connectionId, projectKey } = entry
    const id = `${connectionId}|${projectKey}`
    let group = groups.get(id)
    if (!group) {
      const matches = (t: { connectionId: string; jiraProjectKey: string }): boolean =>
        t.connectionId === connectionId && t.jiraProjectKey === projectKey
      const project = config.projects.find((p) => p.targets.some(matches))
      group = {
        projectId: project?.id ?? '',
        projectName: project?.name || projectKey,
        targetId: project?.targets.find(matches)?.id ?? id,
        connectionId,
        connectionName: config.connections.find((c) => c.id === connectionId)?.name ?? '',
        jiraProjectKey: projectKey,
        model,
        suggestions: []
      }
      groups.set(id, group)
    }
    group.suggestions.push({
      id: String(entry.id),
      date: entry.date,
      projectKey,
      issueKey: entry.issueKey,
      issueSummary: entry.issueSummary,
      issueTypeName: entry.issueTypeName,
      issueIsSubtask: entry.issueIsSubtask,
      description: entry.description,
      hours: entry.hours,
      customFields: entry.customFields,
      newIssue: entry.newIssue
    })
  }
  return [...groups.values()]
}

/** The edited entries, oldest day first; `newId` numbers the ones that were added. */
export function groupsToPlan(groups: ProjectSuggestions[], newId: () => number): PlanEntry[] {
  return groups
    .flatMap((group) =>
      group.suggestions.map((s) => ({
        id: /^\d+$/.test(s.id) ? Number(s.id) : newId(),
        worklogId: null,
        connectionId: group.connectionId,
        projectKey: group.jiraProjectKey,
        issueKey: s.issueKey.trim().toUpperCase(),
        issueSummary: s.issueSummary,
        issueTypeName: s.issueTypeName,
        issueIsSubtask: s.issueIsSubtask,
        date: s.date,
        hours: s.hours,
        description: s.description.trim(),
        customFields: s.customFields,
        newIssue: s.newIssue
      }))
    )
    .sort((a, b) => a.date.localeCompare(b.date))
}
