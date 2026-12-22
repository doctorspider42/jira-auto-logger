import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { format } from 'date-fns'
import type {
  ProjectActivity,
  AppError,
  CommitInfo,
  JiraIssue,
  ProjectConfig,
  ProjectSelection,
  ProjectSuggestions,
  PromptPreview,
  WorklogSuggestion
} from '@shared/domain'
import { ErrorBanner } from '@/components/common/ErrorBanner'
import { HelpTip } from '@/components/common/HelpTip'
import { FunnyLoader } from '@/components/common/FunnyLoader'
import { Icon } from '@/components/common/Icon'
import { Modal, useDialogEscape } from '@/components/common/Modal'
import { findDraft, useAppStore, type WizardDraft } from '@/store/appStore'
import type { CalendarEntry } from '@/components/calendar/useCalendar'
import { useThemeText } from '@/theme/useThemeCopy'
import { emptyFields, toAttributes } from '@/utils/attributes'
import { dateLocale, formatHours } from '@/utils/format'
import { ActivityTrail, AutoBudget, AutoPickList, hintTotal, hintsOf, selectionsFromScan, useActivityScan } from './AutoMode'
import { SuggestionRow } from './SuggestionRow'
import { SuggestionTable } from './SuggestionTable'
import './wizard.css'

/**
 * Entries that already exist when the screen opens - the assistant's plan.
 * There is no first step then, and the plan keeps the edits instead of a draft.
 */
export interface ReviewPlan {
  groups: ProjectSuggestions[]
  /** Takes the entries as they are when the screen is left without logging. */
  onLeave(groups: ProjectSuggestions[]): void
  /** Logs the entries; after a failure `groups` holds those still to be logged. */
  onSubmit(groups: ProjectSuggestions[]): Promise<{ error: AppError | null; groups: ProjectSuggestions[] }>
}

interface SuggestionWizardProps {
  dates: string[]
  /** Generate immediately from the last-used projects after a scheduler notification click. */
  autoStart?: boolean
  plan?: ReviewPlan
  /**
   * Entries already in Tempo, by date. They count toward a day's total so
   * topping up a half-logged day does not read as hours missing.
   */
  loggedByDate?: Map<string, CalendarEntry[]>
  onClose(): void
  onDone(): void
}

type Step = 'input' | 'suggestions'
type Mode = 'auto' | 'manual'

/** The last mode picked is a per-machine convenience; storage may be unavailable. */
const MODE_KEY = 'jal.wizardMode'
function readMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'manual' ? 'manual' : 'auto'
  } catch {
    return 'auto'
  }
}
function writeMode(mode: Mode): void {
  try {
    localStorage.setItem(MODE_KEY, mode)
  } catch {
    // Not remembered - the wizard still works.
  }
}

let clientId = 0
const nextId = (): string => `local-${++clientId}`

/**
 * Popup shown after selecting calendar days. Step 1: the user declares which
 * configured projects they worked on, with an optional note and a commits
 * toggle per project. Each project then gets its own isolated LLM pass.
 * Step 2 shows fully editable suggestions grouped by project and only
 * submits to Tempo after explicit confirmation.
 *
 * Closing the popup does not throw the work away: the whole state is parked in
 * the store as a draft and restored when those days are opened again. Only
 * "discard" - or a successful submit - clears it.
 */
export function SuggestionWizard({
  dates,
  autoStart = false,
  plan,
  loggedByDate,
  onClose,
  onDone
}: SuggestionWizardProps): JSX.Element {
  const { t } = useTranslation()
  const tt = useThemeText()
  const config = useAppStore((s) => s.config)
  const rememberLastUsed = useAppStore((s) => s.rememberLastUsed)
  const saveDraft = useAppStore((s) => s.saveDraft)
  const discardDraft = useAppStore((s) => s.discardDraft)

  // Read once: the caller remounts the wizard (keyed by dates) whenever the
  // days change, so a draft picked up at mount stays the right one.
  const [restored] = useState(() => (plan ? null : findDraft(useAppStore.getState().drafts, dates)))

  const [step, setStep] = useState<Step>(plan ? 'suggestions' : (restored?.step ?? 'input'))
  /** Step-2 layout: stacked cards (default) or the experimental dense table. */
  const [layout, setLayout] = useState<'cards' | 'table'>(restored?.layout ?? 'cards')
  /** Selected projects with their per-generation inputs, in selection order. */
  const [selections, setSelections] = useState<ProjectSelection[]>(() =>
    restored?.selections ??
    (autoStart
      ? config.lastUsed.selections.filter((selection) => {
          const project = config.projects.find((candidate) => candidate.id === selection.projectId)
          return project && !project.archived
        })
      : [])
  )

  // The scheduler's auto-start keeps its own last-used selection.
  const [mode, setModeState] = useState<Mode>(() => (autoStart ? 'manual' : readMode()))
  const { scan, loading: scanning, error: scanError, rescan } = useActivityScan(dates, mode === 'auto' && step === 'input')
  /** A parked draft keeps its own selection; the first scan only fills an empty one. */
  const keepRestored = useRef(Boolean(restored?.selections.length))

  const [groups, setGroups] = useState<ProjectSuggestions[]>(plan?.groups ?? restored?.groups ?? [])
  /** When set, step 2 shows only the entries of this date. */
  const [dateFilter, setDateFilter] = useState<string | null>(restored?.dateFilter ?? null)
  const [commitsByProject, setCommitsByProject] = useState<Record<string, CommitInfo[]>>(
    restored?.commitsByProject ?? {}
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppError | null>(null)
  const [preview, setPreview] = useState<PromptPreview[] | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  /** Auto mode: the day described in the user's own words, for every project at once. */
  const [brief, setBrief] = useState(restored?.brief ?? '')
  /** The brief the selection on screen was planned from; any other text is not applied yet. */
  const [plannedBrief, setPlannedBrief] = useState(restored?.plannedBrief ?? '')
  const [planning, setPlanning] = useState(false)
  const briefPending = mode === 'auto' && brief.trim() !== '' && brief.trim() !== plannedBrief

  const projectById = useMemo(
    () => new Map(config.projects.map((p) => [p.id, p])),
    [config.projects]
  )

  // Archived projects keep colouring past entries but can't take new time.
  const selectableProjects = useMemo(
    () => config.projects.filter((p) => !p.archived),
    [config.projects]
  )

  const request = { dates, selections }

  useEffect(() => {
    if (mode !== 'auto' || !scan) return
    if (keepRestored.current) {
      keepRestored.current = false
      return
    }
    setSelections((current) => selectionsFromScan(scan, projectById, current))
    // The fresh scan replaced the planned selection, so the brief applies anew.
    setPlannedBrief('')
    // Re-applied for every new scan and on switching back to auto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan, mode])

  const setMode = (next: Mode): void => {
    setModeState(next)
    writeMode(next)
    // Manual mode shows no hours, so it must not send hidden ones either.
    if (next === 'manual') setSelections((current) => current.map((s) => ({ ...s, hoursHint: undefined })))
  }

  const activityOf = (projectId: string): ProjectActivity | undefined =>
    scan?.projects.find((p) => p.projectId === projectId)

  const toggleAutoProject = (project: ProjectConfig, activity: ProjectActivity): void =>
    setSelections((current) =>
      current.some((s) => s.projectId === project.id)
        ? current.filter((s) => s.projectId !== project.id)
        : [...current, { projectId: project.id, note: '', useCommits: project.gitFolders.length > 0, hoursHint: hintsOf(activity) }]
    )

  /** The stepper nudges the single requested day's hint by half an hour. */
  const nudgeHint = (projectId: string, delta: number): void =>
    setSelections((current) =>
      current.map((s) => {
        if (s.projectId !== projectId) return s
        const date = dates[0]
        const next = Math.max(0, (s.hoursHint?.[date] ?? 0) + delta)
        return { ...s, hoursHint: { ...s.hoursHint, [date]: next } }
      })
    )

  const toggleProject = (project: ProjectConfig): void =>
    setSelections((current) =>
      current.some((s) => s.projectId === project.id)
        ? current.filter((s) => s.projectId !== project.id)
        : [...current, { projectId: project.id, note: '', useCommits: project.gitFolders.length > 0 }]
    )

  const patchSelection = (projectId: string, changes: Partial<ProjectSelection>): void =>
    setSelections((current) =>
      current.map((s) => (s.projectId === projectId ? { ...s, ...changes } : s))
    )

  const useRecent = (): void =>
    setSelections(
      config.lastUsed.selections.filter((s) => {
        const project = projectById.get(s.projectId)
        return project && !project.archived
      })
    )

  const showPreview = async (): Promise<void> => {
    setPreviewLoading(true)
    setError(null)
    const result = await window.api.llm.previewPrompt(request)
    setPreviewLoading(false)
    if (result.ok) setPreview(result.value)
    else setError(result.error)
  }

  /** Turns the brief into the selection: projects, hours and a note each - all still editable. */
  const planBrief = async (): Promise<ProjectSelection[] | null> => {
    setPlanning(true)
    setError(null)
    const result = await window.api.llm.planBrief({ dates, brief, selections, scan: scan ?? undefined })
    setPlanning(false)
    if (!result.ok) {
      setError(result.error)
      return null
    }
    setSelections(result.value.selections)
    setPlannedBrief(brief.trim())
    return result.value.selections
  }

  const generate = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    // A brief not planned yet goes first, so typing it and pressing generate is enough.
    let chosen = selections
    if (briefPending) {
      const planned = await planBrief()
      if (!planned) {
        setBusy(false)
        return
      }
      chosen = planned
    }
    rememberLastUsed({ selections: chosen })

    const [suggestionsResult, commitResults] = await Promise.all([
      window.api.llm.generateSuggestions({ dates, selections: chosen }),
      Promise.all(
        chosen.map(async (selection) => {
          const project = projectById.get(selection.projectId)
          if (!selection.useCommits || !project || project.gitFolders.length === 0) {
            return { projectId: selection.projectId, commits: [] as CommitInfo[] }
          }
          const result = await window.api.git.getCommits(
            project.gitFolders.map((f) => f.path),
            dates
          )
          return { projectId: selection.projectId, commits: result.ok ? result.value : [] }
        })
      )
    ])
    setBusy(false)

    if (!suggestionsResult.ok) {
      setError(suggestionsResult.error)
      return
    }
    setCommitsByProject(Object.fromEntries(commitResults.map((c) => [c.projectId, c.commits])))
    setGroups(suggestionsResult.value)
    // Multi-day runs start focused on the first day; the tabs make it obvious.
    setDateFilter(dates.length > 1 ? [...dates].sort()[0] : null)
    setStep('suggestions')
  }

  // Rewriting a description draws on the project's commits, which a generation
  // would have fetched along the way.
  useEffect(() => {
    if (!plan) return
    for (const id of new Set(plan.groups.map((g) => g.projectId))) {
      const folders = projectById.get(id)?.gitFolders ?? []
      if (folders.length === 0) continue
      void window.api.git.getCommits(folders.map((f) => f.path), dates).then((result) => {
        if (result.ok) setCommitsByProject((all) => ({ ...all, [id]: result.value }))
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const autoStarted = useRef(false)
  useEffect(() => {
    // A parked generation for this day is shown as it is - the scheduler must
    // not silently replace suggestions the user already edited.
    if (restored?.groups.length) return
    if (!autoStart || selections.length === 0 || autoStarted.current) return
    autoStarted.current = true
    void generate()
    // The scheduled wizard must run exactly once with its mount-time selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---------- Draft persistence ----------

  /** Set when the draft must NOT be parked: explicit discard, or a done submit. */
  const dropped = useRef(false)
  const latest = useRef<WizardDraft | null>(null)
  // Cheaper than writing to the store on every keystroke: the store only needs
  // the final state, so keep a snapshot and park it once, on unmount.
  useEffect(() => {
    latest.current = { dates, step, layout, selections, groups, commitsByProject, dateFilter, brief, plannedBrief }
  })
  useEffect(
    () => () => {
      const draft = latest.current
      if (dropped.current || !draft || plan) return
      // Nothing typed and nothing generated - don't mark the day with an empty draft.
      if (draft.groups.length === 0 && draft.selections.length === 0 && !draft.brief?.trim()) discardDraft(dates)
      else saveDraft(draft)
    },
    // Runs once, on unmount, over whatever the last render left in the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  const discard = (): void => {
    dropped.current = true
    discardDraft(dates)
    onClose()
  }

  const close = (): void => {
    // Mid-way into Tempo there is nothing to go back to yet.
    if (plan && busy) return
    plan?.onLeave(groups)
    onClose()
  }

  // Groups are one per (project, target) pair; the target id identifies them.
  const patchGroup = (
    targetId: string,
    update: (suggestions: WorklogSuggestion[]) => WorklogSuggestion[]
  ): void =>
    setGroups((all) =>
      all.map((g) => (g.targetId === targetId ? { ...g, suggestions: update(g.suggestions) } : g))
    )

  const fieldsForConnection = (connectionId: string) =>
    config.customFields.filter((f) => f.connectionId === connectionId)

  const addSuggestion = (group: ProjectSuggestions): void =>
    patchGroup(group.targetId, (list) => [
      ...list,
      {
        id: nextId(),
        date: dateFilter ?? dates[0],
        projectKey: group.jiraProjectKey,
        issueKey: '',
        issueSummary: '',
        issueTypeName: '',
        issueIsSubtask: false,
        description: '',
        hours: 1,
        customFields: emptyFields(fieldsForConnection(group.connectionId))
      }
    ])

  const allSuggestions = groups.flatMap((g) => g.suggestions)

  // ---------- Day tabs (step 2) ----------

  const targetHours = config.workingHoursPerDay
  /** Requested dates plus any date an entry was manually moved to. */
  const tabDates = useMemo(
    () => [...new Set([...dates, ...allSuggestions.map((s) => s.date)])].sort(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dates, groups]
  )
  /**
   * Hours already in Tempo on a date, counted in the Jiras the day's entries
   * go to (each has its own full day); with no entries yet, in all of them.
   */
  const loggedHours = useMemo(() => {
    const jiras = new Map<string, Set<string>>()
    for (const group of groups) {
      for (const s of group.suggestions) {
        jiras.set(s.date, (jiras.get(s.date) ?? new Set()).add(group.connectionId))
      }
    }
    return (date: string): number => {
      const inPlay = jiras.get(date)
      return (loggedByDate?.get(date) ?? [])
        .filter((w) => !inPlay || inPlay.has(w.connectionId))
        .reduce((sum, w) => sum + w.timeSpentSeconds / 3600, 0)
    }
  }, [groups, loggedByDate])

  /** New entries plus what is already logged, per date. */
  const totalsByDate = useMemo(() => {
    const map = new Map<string, number>()
    for (const date of tabDates) map.set(date, loggedHours(date))
    for (const s of allSuggestions) map.set(s.date, (map.get(s.date) ?? 0) + s.hours)
    return map
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, tabDates, loggedHours])

  /**
   * A day's target: the working day once per Jira it is logged to, since a
   * project mirrored into two Jiras logs a full day in each.
   */
  const targetByDate = useMemo(() => {
    const jiras = new Map<string, Set<string>>()
    for (const group of groups) {
      for (const s of group.suggestions) {
        jiras.set(s.date, (jiras.get(s.date) ?? new Set()).add(group.connectionId))
      }
    }
    return (date: string): number => targetHours * Math.max(1, jiras.get(date)?.size ?? 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, targetHours])

  // Logged time arrives in seconds, so sums can be a hair off a round hour.
  const hoursStatus = (hours: number, target: number): string =>
    Math.abs(hours - target) < 0.01 ? 'ok' : hours < target ? 'under' : 'over'

  /** Sum over every project of whatever the day filter currently shows. */
  const visibleSuggestions = dateFilter
    ? allSuggestions.filter((s) => s.date === dateFilter)
    : allSuggestions
  const visibleTotal = dateFilter
    ? (totalsByDate.get(dateFilter) ?? 0)
    : tabDates.reduce((sum, date) => sum + (totalsByDate.get(date) ?? 0), 0)
  const visibleTarget = dateFilter
    ? targetByDate(dateFilter)
    : tabDates.reduce((sum, date) => sum + targetByDate(date), 0)

  /** New issues the log step will create; rows sharing a summary share one issue. */
  const newIssueCount = new Set(
    groups.flatMap((group) =>
      group.suggestions.flatMap((s) => (s.newIssue ? [`${group.targetId}|${s.newIssue.summary.trim()}`] : []))
    )
  ).size

  /**
   * Creates the group's new issues and points their rows at them. The rows are
   * updated as each issue is created, so a retry after a failure never creates
   * the same issue twice.
   */
  const createNewIssues = async (group: ProjectSuggestions): Promise<WorklogSuggestion[] | null> => {
    const created = new Map<string, JiraIssue>()
    const done: WorklogSuggestion[] = []
    for (const s of group.suggestions) {
      if (!s.newIssue) {
        done.push(s)
        continue
      }
      const summary = s.newIssue.summary.trim()
      let issue = created.get(summary)
      if (!issue) {
        const result = await window.api.jira.createIssue({
          connectionId: group.connectionId,
          projectKey: group.jiraProjectKey,
          issueTypeId: s.newIssue.issueTypeId,
          summary,
          description: s.newIssue.description,
          assignToMe: true
        })
        if (!result.ok) {
          patchGroup(group.targetId, () => [...done, ...group.suggestions.slice(done.length)])
          setError({ ...result.error, message: `[${group.projectName}] ${result.error.message}` })
          return null
        }
        issue = result.value
        created.set(summary, issue)
      }
      done.push({
        ...s,
        newIssue: undefined,
        issueKey: issue.key,
        issueSummary: issue.summary,
        issueTypeName: issue.typeName,
        issueIsSubtask: issue.isSubtask
      })
    }
    if (created.size > 0) patchGroup(group.targetId, () => done)
    return done
  }

  const submit = async (): Promise<void> => {
    if (allSuggestions.some((s) => !s.issueKey.trim() && !s.newIssue?.summary.trim())) {
      setError({ code: 'CONFIG_INVALID', message: t('wizard.missingIssue') })
      return
    }
    setBusy(true)
    setError(null)
    if (plan) {
      const ready: ProjectSuggestions[] = []
      for (const group of groups) {
        const suggestions = await createNewIssues(group)
        if (!suggestions) {
          setBusy(false)
          return
        }
        ready.push({ ...group, suggestions })
      }
      const result = await plan.onSubmit(ready)
      setBusy(false)
      if (result.error) {
        setGroups(result.groups)
        setError(result.error)
      } else onDone()
      return
    }
    for (const group of groups) {
      if (group.suggestions.length === 0) continue
      const suggestions = await createNewIssues(group)
      if (!suggestions) {
        setBusy(false)
        return
      }
      const fields = fieldsForConnection(group.connectionId)
      const result = await window.api.tempo.createWorklogs(
        group.connectionId,
        suggestions.map((s) => ({
          issueKey: s.issueKey.trim().toUpperCase(),
          description: s.description.trim(),
          timeSpentSeconds: Math.round(s.hours * 3600),
          startDate: s.date,
          attributes: toAttributes(fields, s.customFields)
        }))
      )
      if (!result.ok) {
        // Entries of earlier projects are already logged; surface which one failed.
        setBusy(false)
        setError({
          ...result.error,
          message: `[${group.projectName}] ${result.error.message}`
        })
        return
      }
    }
    setBusy(false)
    dropped.current = true
    discardDraft(dates)
    onDone()
  }

  const canGenerate = selections.length > 0 || briefPending
  useDialogEscape(close)

  const locale = dateLocale(config.language)
  const sortedDates = [...dates].sort()
  const rangeLabel =
    sortedDates.length === 1
      ? format(new Date(sortedDates[0]), 'EEEE, d MMMM', { locale })
      : `${format(new Date(sortedDates[0]), 'd MMM', { locale })} – ${format(new Date(sortedDates[sortedDates.length - 1]), 'd MMM', { locale })}`

  // Every pass reports its own model; normally they match, but a config change
  // between a restored draft and a regeneration can mix them.
  const usedModels = [...new Set(groups.flatMap((g) => (g.model ? [g.model] : [])))]

  const steps = [
    ...(plan ? [] : [{ id: 'input', label: t('wizard.stepContext') }]),
    { id: 'suggestions', label: t('wizard.stepReview') },
    { id: 'log', label: t('wizard.stepLog') }
  ]
  const stepIndex = step === 'input' || plan ? 0 : 1

  const renderSelectionCard = (selection: ProjectSelection): JSX.Element | null => {
    const project = projectById.get(selection.projectId)
    if (!project) return null
    const targetLabels = project.targets.map((target) => {
      const connection = config.connections.find((c) => c.id === target.connectionId)
      return connection
        ? `${target.jiraProjectKey} · ${connection.name || connection.jira.baseUrl}`
        : target.jiraProjectKey
    })
    if (mode === 'auto') {
      const activity = activityOf(project.id)
      const likely = activity?.status === 'likely'
      const color = project.color || 'var(--muted)'
      const hint = hintTotal(selection)
      return (
        <section key={project.id} className={`wizard-card auto-card ${likely ? 'likely' : ''}`}>
          <header className="wizard-card-head">
            <span className="chip-dot" style={{ background: color }} />
            <h2>{project.name}</h2>
            <span className="mono muted">{targetLabels.join(' + ')}</span>
            {likely && <span className="auto-likely-tag">{t('wizard.likely')}</span>}
            <span className="spacer" />
            {dates.length === 1 ? (
              <div className="auto-stepper">
                <button onClick={() => nudgeHint(project.id, -0.5)} aria-label={t('wizard.hoursLess')} disabled={hint <= 0}>
                  −
                </button>
                <span className="mono" style={{ color: likely ? 'var(--warning)' : color }}>
                  {formatHours(hint * 3600)} h
                </span>
                <button onClick={() => nudgeHint(project.id, 0.5)} aria-label={t('wizard.hoursMore')}>
                  +
                </button>
              </div>
            ) : (
              hint > 0 && (
                <span className="mono" style={{ color: likely ? 'var(--warning)' : color }}>
                  {formatHours(hint * 3600)} h
                </span>
              )
            )}
            {likely && (
              <button className="btn btn-icon btn-sm" onClick={() => toggleProject(project)} aria-label={t('wizard.removeProject')}>
                <Icon name="close" size={12} />
              </button>
            )}
          </header>
          {activity && !likely && (
            <ActivityTrail activity={activity} color={color} workingHours={config.workingHoursPerDay} locale={locale} />
          )}
          {(!likely || selection.note) && (
            <label className="field wizard-note">
              <span className="muted">{t('wizard.note')}</span>
              <textarea
                value={selection.note}
                placeholder={t('wizard.notePlaceholderAuto')}
                onChange={(e) => patchSelection(project.id, { note: e.target.value })}
              />
            </label>
          )}
        </section>
      )
    }
    return (
      <section key={project.id} className="wizard-card">
        <header className="wizard-card-head">
          <span className="chip-dot" style={{ background: project.color || 'var(--muted)' }} />
          <h2>{project.name}</h2>
          <span className="mono muted">{targetLabels.join(' + ')}</span>
          {project.targets.length > 1 && (
            <span className="tag">{t('wizard.multiTargetTag', { count: project.targets.length })}</span>
          )}
        </header>
        {project.gitFolders.length > 0 && (
          <div className="wizard-commits">
            <label className="switch">
              <input
                type="checkbox"
                checked={selection.useCommits}
                onChange={(e) => patchSelection(project.id, { useCommits: e.target.checked })}
              />
              {t('wizard.includeCommits')}
            </label>
            <span className="mono muted">
              {project.gitFolders.map((f) => f.label || f.path).join(', ')}
            </span>
          </div>
        )}
        <label className="field wizard-note">
          <span className="muted">{t('wizard.projectNote')}</span>
          <textarea
            value={selection.note}
            placeholder={t('wizard.projectNotePlaceholder')}
            onChange={(e) => patchSelection(project.id, { note: e.target.value })}
          />
        </label>
        <div className="wizard-allow-new">
          <label className="switch">
            <input
              type="checkbox"
              checked={Boolean(selection.allowNewIssues)}
              onChange={(e) => patchSelection(project.id, { allowNewIssues: e.target.checked })}
            />
            {t('issues.allowNew')}
          </label>
          <span className="muted">
            {t(selection.allowNewIssues ? 'issues.allowNewOn' : 'issues.allowNewOff', {
              keys: project.targets.map((target) => target.jiraProjectKey).join(', ')
            })}
          </span>
        </div>
      </section>
    )
  }

  const renderGroup = (group: ProjectSuggestions): JSX.Element => {
    const project = projectById.get(group.projectId)
    const connection = config.connections.find((c) => c.id === group.connectionId)
    const selection = selections.find((s) => s.projectId === group.projectId)
    const visible = dateFilter
      ? group.suggestions.filter((s) => s.date === dateFilter)
      : group.suggestions
    const visibleHours = visible.reduce((sum, s) => sum + s.hours, 0)

    return (
      <section key={group.targetId} className="wizard-group">
        <header className="wizard-group-head">
          <span className="chip-dot" style={{ background: project?.color || 'var(--muted)' }} />
          <h2>{group.projectName}</h2>
          <span className="mono muted">
            {group.jiraProjectKey} · {group.connectionName}
          </span>
          <span className="spacer" />
          <span className="mono muted">
            {formatHours(visibleHours * 3600)}
            {t('app.hoursShort')}
          </span>
        </header>
        {layout === 'table' ? (
          <SuggestionTable
            suggestions={visible}
            connectionId={group.connectionId}
            jiraBaseUrl={connection?.jira.baseUrl ?? ''}
            projectKey={group.jiraProjectKey}
            customFields={fieldsForConnection(group.connectionId)}
            onChange={(next) =>
              patchGroup(group.targetId, (list) => list.map((s) => (s.id === next.id ? next : s)))
            }
            onRemove={(id) => patchGroup(group.targetId, (list) => list.filter((s) => s.id !== id))}
          />
        ) : (
          visible.map((suggestion) => (
            <SuggestionRow
              key={suggestion.id}
              suggestion={suggestion}
              connectionId={group.connectionId}
              jiraBaseUrl={connection?.jira.baseUrl ?? ''}
              projectKey={group.jiraProjectKey}
              projectName={group.projectName}
              connectionName={group.connectionName}
              customFields={fieldsForConnection(group.connectionId)}
              freeText={
                selection?.note ??
                project?.targets.find((target) => target.id === group.targetId)?.instruction ??
                ''
              }
              commits={commitsByProject[group.projectId] ?? []}
              onChange={(next) =>
                patchGroup(group.targetId, (list) => list.map((s) => (s.id === next.id ? next : s)))
              }
              onRemove={() =>
                patchGroup(group.targetId, (list) => list.filter((s) => s.id !== suggestion.id))
              }
            />
          ))
        )}
        <button className="btn btn-ghost btn-sm wizard-add" onClick={() => addSuggestion(group)}>
          <Icon name="plus" size={14} />
          {t('wizard.addEntry')}
        </button>
      </section>
    )
  }

  /** Left column of the review step: a filter per day with its hours. */
  const renderDays = (): JSX.Element => {
    const loggedAll = tabDates.reduce((sum, date) => sum + loggedHours(date), 0)
    const totalAll = tabDates.reduce((sum, date) => sum + (totalsByDate.get(date) ?? 0), 0)
    const visibleTargetAll = tabDates.reduce((sum, date) => sum + targetByDate(date), 0)
    const dayButton = (
      key: string,
      label: string,
      hours: number,
      target: number,
      logged: number,
      selected: boolean,
      onClick: () => void
    ): JSX.Element => {
      const status = hoursStatus(hours, target)
      return (
        <button key={key} className={`wizard-day ${selected ? 'selected' : ''}`} aria-pressed={selected} onClick={onClick}>
          <span className="wizard-day-row">
            <span>{label}</span>
            <span className={`mono wizard-hours ${status}`}>
              {formatHours(hours * 3600)}
              {t('app.hoursShort')} / {formatHours(target * 3600)}
              {t('app.hoursShort')}
            </span>
          </span>
          <span className="meter" aria-hidden>
            <span className={status} style={{ width: `${Math.min(100, (hours / Math.max(target, 0.01)) * 100)}%` }} />
          </span>
          {status === 'under' && (
            <span className="wizard-day-warn">
              {t('wizard.dayShort', { hours: formatHours((target - hours) * 3600) })}
            </span>
          )}
          {logged > 0 && (
            <span className="wizard-day-logged">
              {t('wizard.dayLogged', { hours: formatHours(logged * 3600) })}
            </span>
          )}
        </button>
      )
    }
    return (
      <div className="wizard-side-block">
        <span className="eyebrow">{t('wizard.days')}</span>
        {tabDates.length > 1 &&
          dayButton('all', t('wizard.allDays'), totalAll, visibleTargetAll, loggedAll, dateFilter === null, () =>
            setDateFilter(null)
          )}
        {tabDates.map((date) =>
          dayButton(
            date,
            format(new Date(date), 'EEE d MMM', { locale }),
            totalsByDate.get(date) ?? 0,
            targetByDate(date),
            loggedHours(date),
            dateFilter === date || tabDates.length === 1,
            () => setDateFilter(date)
          )
        )}
      </div>
    )
  }

  const notes = selections.filter((s) => s.note.trim())

  return (
    <div className="wizard-screen" role="dialog" aria-modal="true" aria-label={t('wizard.title')}>
      <header className="wizard-header">
        <button className="btn btn-icon" onClick={close} aria-label={t('app.close')}>
          <Icon name="close" />
        </button>
        <div className="wizard-heading">
          <span className="muted">{t('wizard.title')}</span>
          <h1>{rangeLabel}</h1>
        </div>
        <ol className="wizard-steps" aria-label={t('wizard.steps')}>
          {steps.map((s, i) => (
            <li key={s.id} className={i < stepIndex ? 'done' : i === stepIndex ? 'current' : ''} aria-current={i === stepIndex ? 'step' : undefined}>
              <span className="wizard-step-mark">{i < stepIndex ? <Icon name="check" size={12} /> : i + 1}</span>
              {s.label}
            </li>
          ))}
        </ol>
        <span className="muted wizard-header-info">
          {step === 'suggestions' && usedModels.length > 0
            ? t('wizard.generatedWith', { models: usedModels.join(', ') })
            : t('wizard.dayCount', { count: dates.length })}
        </span>
      </header>

      <div className="wizard-body">
        <aside className="wizard-side">
          {step === 'input' && (
            <div className="segmented auto-mode-switch" role="group" aria-label={t('wizard.modeLabel')}>
              <button className={mode === 'auto' ? 'active accent' : ''} aria-pressed={mode === 'auto'} onClick={() => setMode('auto')}>
                <Icon name="sparkle" size={14} />
                {t('wizard.modeAuto')}
              </button>
              <button className={mode === 'manual' ? 'active' : ''} aria-pressed={mode === 'manual'} onClick={() => setMode('manual')}>
                {t('wizard.modeManual')}
              </button>
            </div>
          )}
          {step === 'input' && mode === 'auto' ? (
            scan ? (
              <>
                <AutoBudget scan={scan} selections={selections} projects={projectById} loading={scanning} onRescan={rescan} />
                <AutoPickList scan={scan} selections={selections} projects={projectById} onToggle={toggleAutoProject} />
              </>
            ) : (
              <p className="hint auto-scanning">
                {scanning && <span className="spinner" />}
                {scanning ? t('wizard.scanning') : t('wizard.autoNothingFound')}
              </p>
            )
          ) : step === 'input' ? (
            <div className="wizard-side-block">
              <div className="wizard-side-title">
                <span className="eyebrow">
                  {t('wizard.projects')}
                  <HelpTip label={t('wizard.helpLabel')}>{t('wizard.isolationHint')}</HelpTip>
                </span>
                <button className="link" onClick={useRecent}>
                  {t('wizard.useRecent')}
                </button>
              </div>
              {selectableProjects.length === 0 ? (
                <span className="hint">{t('wizard.noProjects')}</span>
              ) : (
                selectableProjects.map((project) => {
                  const checked = selections.some((s) => s.projectId === project.id)
                  return (
                    <label key={project.id} className={`wizard-pick ${checked ? 'selected' : ''}`}>
                      <input type="checkbox" checked={checked} onChange={() => toggleProject(project)} />
                      <span className="chip-dot" style={{ background: project.color || 'var(--muted)' }} />
                      <span className="wizard-pick-text">
                        <span>{project.name}</span>
                        <span className="mono muted">{project.targets.map((target) => target.jiraProjectKey).join(' · ')}</span>
                      </span>
                    </label>
                  )
                })
              )}
            </div>
          ) : (
            <>
              {renderDays()}
              {brief.trim() && plannedBrief && (
                <div className="wizard-side-block">
                  <span className="eyebrow">{t('wizard.yourBrief')}</span>
                  <p className="wizard-note-echo">{brief}</p>
                </div>
              )}
              {notes.length > 0 && (
                <div className="wizard-side-block">
                  <span className="eyebrow">{t('wizard.yourNotes')}</span>
                  {notes.map((n) => (
                    <p key={n.projectId} className="wizard-note-echo">
                      {n.note}
                    </p>
                  ))}
                </div>
              )}
              {!plan && (
                <button className="link wizard-edit-context" onClick={() => setStep('input')} disabled={busy}>
                  {t('wizard.editContext')}
                </button>
              )}
            </>
          )}
        </aside>

        <main className="wizard-main">
          {error && <ErrorBanner error={error} />}
          {step === 'input' && mode === 'auto' && scanError && <ErrorBanner error={scanError} />}
          {busy && step === 'input' && <FunnyLoader />}
          {step === 'input' && mode === 'auto' && (
            <section className="wizard-card auto-brief">
              <header className="wizard-card-head">
                <Icon name="sparkle" size={15} />
                <h2>{t('wizard.brief')}</h2>
                <HelpTip label={t('wizard.helpLabel')}>{t('wizard.briefHint')}</HelpTip>
                <span className="spacer" />
                {brief.trim() !== '' && !briefPending && (
                  <span className="auto-brief-done muted">
                    <Icon name="check" size={12} />
                    {t('wizard.briefPlanned')}
                  </span>
                )}
                <button className="btn btn-sm" onClick={() => void planBrief()} disabled={planning || busy || !brief.trim()}>
                  {planning && !busy && <span className="spinner" />}
                  {planning && !busy ? t('wizard.planning') : t('wizard.planBrief')}
                </button>
              </header>
              <textarea
                value={brief}
                placeholder={t('wizard.briefPlaceholder')}
                aria-label={t('wizard.brief')}
                onChange={(e) => setBrief(e.target.value)}
                onKeyDown={(e) => {
                  // Enter fires the whole run, like the primary button; Shift+Enter
                  // is a new line, and an IME composition keeps its own Enter.
                  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
                  e.preventDefault()
                  if (canGenerate && !planning && !busy) void generate()
                }}
              />
            </section>
          )}
          {step === 'input' ? (
            selections.length === 0 ? (
              !briefPending && <p className="wizard-empty muted">{t('wizard.pickProjects')}</p>
            ) : (
              selections.map(renderSelectionCard)
            )
          ) : (
            <>
              <div className="wizard-review-head">
                <p className="hint">
                  {t('wizard.reviewTitle')}
                  <HelpTip label={t('wizard.helpLabel')}>{t('wizard.suggestionsInfo')}</HelpTip>
                </p>
                <div className="segmented" role="group" aria-label={t('wizard.layout')}>
                  <button className={layout === 'cards' ? 'active' : ''} onClick={() => setLayout('cards')}>
                    {t('wizard.layoutCards')}
                  </button>
                  <button
                    className={layout === 'table' ? 'active' : ''}
                    onClick={() => setLayout('table')}
                    title={t('wizard.layoutTableHint')}
                  >
                    {t('wizard.layoutTable')}
                  </button>
                </div>
              </div>
              {groups.map(renderGroup)}
            </>
          )}
        </main>
      </div>

      <footer className="wizard-footer">
        {step === 'input' ? (
          <>
            <button
              className="btn btn-ghost"
              disabled={previewLoading || busy || selections.length === 0}
              onClick={showPreview}
              title={t('wizard.previewContextHint')}
            >
              {previewLoading ? <span className="spinner" /> : <Icon name="code" size={15} />}
              {t('wizard.previewContext')}
            </button>
            <span className="muted auto-footer-info">
              {mode === 'auto' && <Icon name="sparkle" size={14} />}
              {t('wizard.passCount', { count: selections.length })}
              {mode === 'auto' &&
                selections.some((s) => hintTotal(s) > 0) &&
                ` · ${formatHours(selections.reduce((sum, s) => sum + hintTotal(s), 0) * 3600)} h`}
            </span>
            <span className="spacer" />
            <button className="btn btn-lg" onClick={discard}>
              {t('app.cancel')}
            </button>
            <button className="btn btn-primary btn-lg" disabled={busy || !canGenerate} onClick={generate}>
              {planning ? t('wizard.planning') : busy ? t('wizard.generating') : briefPending ? t('wizard.planAndGenerate') : t('wizard.generate')}
              {mode === 'auto' && brief.trim() !== '' && !busy && (
                <span className="wizard-enter-hint" title={t('wizard.enterHint')} aria-hidden>
                  <Icon name="enter" size={14} />
                </span>
              )}
            </button>
          </>
        ) : (
          <>
            <span>
              <b>{visibleSuggestions.length}</b> <span className="muted">{t('wizard.entriesShown')}</span>
            </span>
            <span className={`mono wizard-hours ${hoursStatus(visibleTotal, visibleTarget)}`}>
              {formatHours(visibleTotal * 3600)}
              {t('app.hoursShort')} / {formatHours(visibleTarget * 3600)}
              {t('app.hoursShort')}
            </span>
            <span className="spacer" />
            {!plan && (
              <button className="btn btn-ghost" onClick={discard} disabled={busy}>
                {t('wizard.discard')}
              </button>
            )}
            <button className="btn btn-lg" onClick={plan ? close : () => setStep('input')} disabled={busy}>
              {t(plan ? 'assistant.backToChat' : 'app.back')}
            </button>
            <button
              className="btn btn-primary btn-lg"
              disabled={busy || allSuggestions.length === 0}
              onClick={submit}
            >
              {busy && <span className="spinner" />}
              {busy
                ? t('wizard.submitting')
                : newIssueCount > 0
                  ? t('issues.submitWithCreate', { issues: newIssueCount, count: allSuggestions.length })
                  : tt('wizard.submit', { count: allSuggestions.length })}
            </button>
          </>
        )}
      </footer>

      {preview && (
        <Modal
          title={t('wizard.previewTitle')}
          onClose={() => setPreview(null)}
          footer={
            <button className="btn" onClick={() => setPreview(null)}>
              {t('app.close')}
            </button>
          }
        >
          {preview.map((section) => (
            <section key={section.label} className="wizard-preview-section">
              <h4>
                {section.label} — {t('wizard.previewTokens', { count: section.approxTokens })}
              </h4>
              <pre className="prompt-preview">{section.prompt}</pre>
            </section>
          ))}
        </Modal>
      )}
    </div>
  )
}
