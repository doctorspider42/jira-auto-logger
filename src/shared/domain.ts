/**
 * Domain model shared between the main and renderer processes.
 * Contains no Electron or DOM dependencies.
 */

// ---------- Configuration ----------

export type LlmBackendId = 'claude-cli' | 'copilot-cli' | 'openai-api'

export type ThemeId = 'dark' | 'light' | string

export interface JiraConfig {
  /** Jira Cloud base URL, e.g. https://your-org.atlassian.net */
  baseUrl: string
  /** Atlassian account e-mail. */
  email: string
  /** Jira API token. */
  apiToken: string
}

export interface TempoConfig {
  /** Tempo REST API token (separate from the Jira token). */
  apiToken: string
}

/** One Jira instance + its Tempo, e.g. the company Jira and a client's Jira. */
export interface JiraConnection {
  id: string
  /** Label shown in the UI, e.g. "Acme" or "Client X". */
  name: string
  jira: JiraConfig
  tempo: TempoConfig
}

export interface OpenAiConfig {
  apiKey: string
  model: string
  /** Custom base URL for OpenAI-compatible endpoints; empty = api.openai.com. */
  baseUrl: string
}

export interface LlmConfig {
  backend: LlmBackendId
  openAi: OpenAiConfig
  /** Executable name/path of the Claude CLI. */
  claudeCliPath: string
  /** Model passed to the Claude CLI (e.g. sonnet, opus); empty = CLI default. */
  claudeModel: string
  /** Executable name/path of the Copilot CLI. */
  copilotCliPath: string
  /** Model passed to the Copilot CLI; empty = CLI default. */
  copilotModel: string
  /**
   * Optional extra guidance the user appends to the built-in prompt (tone,
   * wording, house rules). The base prompt itself is baked into the app.
   */
  additionalInstructions: string
  /** The user's own wishes for the assistant chat: tone, habits, usual issues. */
  assistantInstructions: string
  /**
   * Model thinking/reasoning. Off = faster and cheaper. Applies to the
   * Claude CLI and OpenAI reasoning models; the Copilot CLI ignores it.
   */
  enableThinking: boolean
  /**
   * Claude CLI only: the model may run read-only git commands (log, show,
   * diff) in the project's repositories when the given commits are not enough.
   */
  gitTools: boolean
}

export interface GitFolder {
  path: string
  /** Optional label shown in the UI; defaults to the folder name. */
  label: string
  /** Commit author e-mail used to filter git history of this repo. */
  author: string
  /** When true, commits of ALL authors are included and `author` is ignored. */
  includeAllAuthors: boolean
}

/**
 * One Jira project of one connection a user project logs time to. A project
 * with several targets (e.g. the client's Jira and the company Jira) gets an
 * independent generation pass per target - each Jira has its own issues.
 */
export interface ProjectTarget {
  id: string
  connectionId: string
  /** Key of the matched Jira project, e.g. "SHOP". */
  jiraProjectKey: string
  /**
   * Optional standing instruction sent to the LLM with every generation pass
   * for this target. Per target, not per project: the client's Jira and the
   * company Jira usually want differently worded entries.
   */
  instruction: string
}

/**
 * A user-defined project: the unit of work selection. Pins one or more Jira
 * projects (targets, each with its own standing LLM instruction) and
 * optionally git repositories.
 */
export interface ProjectConfig {
  id: string
  /** Display name, e.g. "Sklep Klienta X". */
  name: string
  /** Jira projects this project logs to; entries are generated per target. */
  targets: ProjectTarget[]
  /** Repositories the project's commits come from. */
  gitFolders: GitFolder[]
  /** Hex color used to tint this project's entries in the calendar. */
  color: string
  /**
   * Archived projects keep their color/name so past calendar entries stay
   * tinted and labelled, but are hidden from the "worked on" picker so no new
   * time can be logged against them.
   */
  archived: boolean
}

/** Default colors assigned to new projects, cycled by project count. */
export const PROJECT_COLOR_PALETTE = [
  '#6d9eff',
  '#4fd28a',
  '#ffc857',
  '#ff6b6b',
  '#b78bff',
  '#4dd0e1',
  '#ff9e64',
  '#f06292'
]

export type CustomFieldType = 'string' | 'boolean'

/**
 * A custom worklog field, mapped to a Tempo work attribute of one
 * connection. Values can be filled by the LLM and edited before submitting.
 */
export interface CustomFieldConfig {
  id: string
  connectionId: string
  /** Tempo work-attribute key, e.g. "_Overtime_". */
  key: string
  /** Label shown in the UI. */
  label: string
  type: CustomFieldType
  /** When true, the LLM fills the field; otherwise it starts empty/false. */
  autoFill: boolean
  /** Optional extra instruction for the LLM on how to fill this field. */
  instruction: string
  /** Mark calendar entries that carry a truthy value of this field. */
  showInCalendar: boolean
  /** Icon (emoji) used for the calendar marker. */
  calendarIcon: string
}

/** A work attribute as returned by the Tempo API. */
export interface TempoWorkAttribute {
  key: string
  name: string
  /** Tempo type, e.g. CHECKBOX, INPUT_FIELD, STATIC_LIST. */
  type: string
}

export interface AppConfig {
  connections: JiraConnection[]
  /** Connections currently toggled on in the calendar view. */
  activeConnectionIds: string[]
  projects: ProjectConfig[]
  customFields: CustomFieldConfig[]
  llm: LlmConfig
  language: 'pl' | 'en'
  themeId: ThemeId
  /** Target working hours per day used as a hint for the LLM. */
  workingHoursPerDay: number
  /** "HH:MM" start time of the first worklog of a day. */
  workdayStart: string
  /** Show Saturday/Sunday columns in the month calendar. */
  showWeekends: boolean
  /** Country whose public holidays count as days off (ISO code, e.g. 'PL'), or 'none'. */
  holidays: string
  /** Tuning of the existing-issue pool offered to the LLM. */
  issuePool: IssuePoolConfig
  /** Automatic-update preference. */
  updates: UpdateConfig
  /** Anonymous usage telemetry preference (opt-out). */
  telemetry: TelemetryConfig
  /** PDF timesheet generation and end-of-month reminder preferences. */
  reports: ReportConfig
  /** Scheduled worklog generation and desktop integration preferences. */
  autoLogger: AutoLoggerConfig
  lastUsed: LastUsedSelection
}

export type AutoLoggerMode = 'off' | 'notify' | 'confirm' | 'auto'

export interface AutoLoggerConfig {
  /**
   * Off; notify only and open the untouched day; notify and open the review
   * wizard with suggestions already generated; or generate and submit directly.
   */
  mode: AutoLoggerMode
  /** Local time (HH:MM) at which the weekday automation runs. */
  runAt: string
  /** Start the packaged application when the user signs in. */
  launchAtLogin: boolean
  /** Closing the main window hides it in the system tray instead of quitting. */
  minimizeToTray: boolean
}

/**
 * Asks the renderer to open the suggestion wizard for one day.
 * `autoStart: false` reproduces a plain click on that day in the calendar: the
 * wizard opens on its first step and generates nothing until the user asks.
 */
export interface AutoLoggerPrompt {
  date: string
  autoStart: boolean
}

export interface AutoLoggerRunResult {
  /** Review opened the suggestion wizard; completed is a full-auto submission. */
  kind: 'review' | 'completed'
  createdCount: number
  totalSeconds: number
}

export interface IssuePoolConfig {
  /** Only issues updated within this many days are considered. */
  lookbackDays: number
  /** Upper bound on the number of issues sent to the LLM. */
  maxIssues: number
}

/**
 * How the app handles new releases.
 * - `ask`: check on start, notify, download only when the user asks (default).
 * - `auto`: download in the background and install on the next quit.
 * - `off`: never check automatically (a manual "check now" button still works).
 */
export type UpdateMode = 'ask' | 'auto' | 'off'

export interface UpdateConfig {
  mode: UpdateMode
}

/**
 * Anonymous usage telemetry (Aptabase). Opt-out: on by default, disabled from
 * Settings. When enabled the app reports anonymous sessions (for active-user
 * and version counts) and a `worklogs_created` event with a count and total
 * hours - never issue keys, descriptions, credentials or any other content.
 */
export interface TelemetryConfig {
  enabled: boolean
}

export type ReportBaseGrouping = 'project' | 'issue' | 'day' | 'connection' | 'worklog'
export type ReportGroupKey = ReportBaseGrouping | `custom:${string}`
export type ReportLayout = 'summary' | 'detailed'
export type ReportTimeFormat = 'hours' | 'hours-minutes'
export type ReportOrientation = 'portrait' | 'landscape'
export type ReportBaseColumn = 'date' | 'project' | 'issue' | 'description' | 'connection'
export type ReportColumnKey = ReportBaseColumn | `custom:${string}`

export interface ReportConfig {
  /**
   * Absolute destination directory. Empty means the app-managed folder under
   * the user's Documents directory.
   */
  outputDirectory: string
  /** Filename template, e.g. `{MM}.{YYYY}.pdf`. */
  filenameTemplate: string
  /**
   * Days relative to the end of the reported month (-7..7). Null disables
   * reminders; positive values fall in the following month.
   */
  reminderOffsetDays: number | null
  /** Kept for migration from the first report implementation. */
  defaultGrouping: ReportBaseGrouping | 'none'
  defaultLayout: ReportLayout
  defaultGroupings: ReportGroupKey[]
  defaultColumns: ReportColumnKey[]
  defaultTimeFormat: ReportTimeFormat
  defaultOrientation: ReportOrientation
  includeSummary: boolean
  accentColor: string
  title: string
  showGeneratedAt: boolean
  showPageNumbers: boolean
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'not-available'
  | 'error'

/**
 * Snapshot of the updater, broadcast to the renderer on every change. On
 * builds that cannot self-update `canAutoUpdate` is false and the UI offers
 * a manual download link (`releaseUrl`) instead.
 */
export interface UpdateState {
  status: UpdateStatus
  /** Version currently running (from package.json). */
  currentVersion: string
  /** Newest available version, without the leading "v"; '' when unknown. */
  availableVersion: string
  /** Download progress percentage (0-100) while `status` is `downloading`. */
  progressPercent: number
  /** GitHub release page for the manual-download fallback; '' when unknown. */
  releaseUrl: string
  /** False on platforms/builds that cannot install updates themselves. */
  canAutoUpdate: boolean
  /** Raw error text when `status` is `error`. */
  errorMessage: string
}

/**
 * A single published release, as shown in the "What's new" / version-history
 * view. Sourced from the GitHub releases API so even the newest release (whose
 * notes the currently-installed build cannot know) is available.
 */
export interface ReleaseNote {
  /** Version without the leading "v" (e.g. "0.1.5"). */
  version: string
  /** Release title; usually the same as the tag. */
  name: string
  /** Markdown release notes body; '' when the release has none. */
  notes: string
  /** GitHub release page URL. */
  url: string
  /** ISO publish timestamp; '' when unknown. */
  publishedAt: string
  /** True for pre-releases. */
  prerelease: boolean
}

/** Remembers the last dialog selection for the "use recent" shortcut. */
export interface LastUsedSelection {
  selections: ProjectSelection[]
}

// ---------- Jira / Tempo ----------

export interface JiraProject {
  id: string
  key: string
  name: string
}

export interface JiraIssue {
  id: string
  key: string
  summary: string
  /** Issue type name as configured in Jira (may be localized); '' = unknown. */
  typeName: string
  /** Reliable subtask flag from the API, independent of the localized name. */
  isSubtask: boolean
}

export interface JiraIssueType {
  id: string
  name: string
  subtask: boolean
}

export interface CreateIssueRequest {
  connectionId: string
  projectKey: string
  /** '' = the project's Task type (or its first non-subtask type). */
  issueTypeId: string
  summary: string
  description: string
  assignToMe: boolean
}

export interface JiraUser {
  accountId: string
  displayName: string
}

export interface Worklog {
  tempoWorklogId: number
  issueId: string
  issueKey: string
  issueSummary: string
  description: string
  timeSpentSeconds: number
  /** ISO date (yyyy-MM-dd). */
  startDate: string
  /** "HH:MM:SS" position within the day; drives the calendar day view. */
  startTime?: string
  /** Work-attribute values stored on the worklog. */
  attributes: Array<{ key: string; value: string | boolean }>
}

// ---------- Reports ----------

export interface ReportRequest {
  /** Reported calendar month in yyyy-MM format. */
  month: string
  /** Empty means every currently active connection. */
  connectionIds: string[]
  /** Empty means every project, including entries not mapped in the app. */
  projectIds: string[]
  layout: ReportLayout
  /** Filename template used for this generation. */
  filenameTemplate: string
  /** Ordered outer-to-inner hierarchy, including dynamic custom fields. */
  groupings: ReportGroupKey[]
  /** Visible detail columns; time is always the final column. */
  columns: ReportColumnKey[]
  timeFormat: ReportTimeFormat
  orientation: ReportOrientation
  includeSummary: boolean
  accentColor: string
  title: string
  showGeneratedAt: boolean
  showPageNumbers: boolean
}

export interface ReportResult {
  /** Absolute path of the generated PDF. */
  filePath: string
  entryCount: number
  totalSeconds: number
}

export interface ReportReminder {
  /** Calendar month that should be reported (yyyy-MM), or null when not due. */
  month: string | null
  /** Date on which the reminder became due (yyyy-MM-dd). */
  dueDate: string | null
}

export interface NewWorklog {
  issueKey: string
  description: string
  timeSpentSeconds: number
  startDate: string
  /** Tempo work-attribute values attached to the worklog. */
  attributes: Array<{ key: string; value: string | boolean }>
}

// ---------- Git ----------

export interface CommitInfo {
  hash: string
  /** ISO date-time of the commit. */
  date: string
  message: string
  repoLabel: string
  /** Commit body under the subject line; empty for one-liners. */
  body?: string
  /** Ref the commit was reached from (branch names often carry the ticket key). */
  branch?: string
  /** Paths the commit touched. */
  files?: string[]
  /** Lines added and removed across all files. */
  additions?: number
  deletions?: number
}

// ---------- LLM suggestions ----------

/** What the user declares about one project when generating suggestions. */
export interface ProjectSelection {
  projectId: string
  /** Per-generation note/instruction for the LLM. */
  note: string
  /** Include commits from the project's repository (when it has one). */
  useCommits: boolean
  /** The model may propose a new issue when no existing one fits. */
  allowNewIssues?: boolean
  /**
   * Soft per-date hours suggestion (yyyy-MM-dd -> hours), usually from
   * `activity.scan`. The model treats it as a starting point, not a quota.
   */
  hoursHint?: Record<string, number>
}

export interface SuggestionRequest {
  /** ISO dates (yyyy-MM-dd) selected in the calendar. */
  dates: string[]
  /** Projects the user worked on - one isolated LLM pass per project. */
  selections: ProjectSelection[]
}

/**
 * Auto mode's free-text brief for the whole day, independent of projects
 * ("daily in X, fill the rest"): one LLM pass turns it into a project
 * selection - which projects, hours per date and a note for each.
 */
export interface BriefPlanRequest {
  dates: string[]
  brief: string
  /** The selection on screen: the scan's proposal plus the user's edits. */
  selections: ProjectSelection[]
  /** The activity scan, when it finished: budgets and evidence per project. */
  scan?: ActivityScanResult
}

export interface BriefPlanResult {
  /** The new selection, replacing the one on screen. */
  selections: ProjectSelection[]
  model?: string
}

// ---------- Assistant ----------

/** One earlier message of the assistant chat, as plain text. */
export interface AssistantTurn {
  role: 'user' | 'assistant'
  text: string
}

export interface AssistantRequest {
  /** Mentions are spelled out: @2026-12-24, @2026-12-24..2026-12-31, @ABC-12, @project:ID. */
  message: string
  history: AssistantTurn[]
  /** Public holidays around today; periods skip them. */
  holidays: string[]
}

/** Logged time in a period, summed from Tempo; no issues and no projects = everything. */
export interface AssistantHours {
  from: string
  to: string
  issueKeys: string[]
  projectIds: string[]
  /** Days with matching entries, oldest first. */
  rows: Array<{ date: string; hours: number }>
  totalHours: number
}

/** A worklog the assistant proposes; nothing is written until confirmed. */
export interface AssistantPlanEntry {
  connectionId: string
  issueKey: string
  issueSummary: string
  date: string
  hours: number
  description: string
  /** Every field configured for the connection, by work-attribute key. */
  customFields: Record<string, string | boolean>
}

export interface AssistantSkippedDay {
  date: string
  /** `logged` = the day is already full. */
  reason: 'weekend' | 'holiday' | 'logged'
}

/** One thing the assistant looked up before answering. */
export interface AssistantStep {
  kind: 'log' | 'show' | 'diff' | 'files' | 'read' | 'grep' | 'issues' | 'worklogs'
  /** Repository name; empty for Jira and Tempo. */
  repo: string
  /** A commit, a path, a searched text, or a `from..to` period. */
  detail: string
}

export interface AssistantReply {
  kind: 'text' | 'hours' | 'plan'
  text: string
  hours?: AssistantHours
  entries: AssistantPlanEntry[]
  skipped: AssistantSkippedDay[]
  /** Keys the request named that no connected Jira has. */
  unknownIssues: string[]
  /** What was looked up on the way, in order. */
  steps: AssistantStep[]
  model?: string
}

/** Suggestions generated for one target (Jira project) of one configured project. */
export interface ProjectSuggestions {
  projectId: string
  projectName: string
  /** Target this group was generated for; a project has one group per target. */
  targetId: string
  connectionId: string
  connectionName: string
  jiraProjectKey: string
  /** Model that produced this group, as reported by the backend; absent when unknown. */
  model?: string
  suggestions: WorklogSuggestion[]
}

export interface WorklogSuggestion {
  /** Client-side identifier, not persisted anywhere. */
  id: string
  date: string
  /** Project suggested by the LLM (or derived from the issue key). */
  projectKey: string
  issueKey: string
  issueSummary: string
  /** Type of the chosen issue (for the type badge); '' = unknown. */
  issueTypeName: string
  issueIsSubtask: boolean
  description: string
  hours: number
  /** Values of configured custom fields, keyed by work-attribute key. */
  customFields: Record<string, string | boolean>
  /** An issue to create when the time is logged, instead of `issueKey`. */
  newIssue?: NewIssueDraft
}

/** A Jira issue that doesn't exist yet: created right before its time is logged. */
export interface NewIssueDraft {
  summary: string
  description: string
  /** '' = the project's default (Task) type. */
  issueTypeId: string
  issueTypeName: string
}

/** Debug preview of the exact prompt that would be sent for one project. */
export interface PromptPreview {
  label: string
  prompt: string
  /** Rough estimate (chars/4) of the input token count. */
  approxTokens: number
}

export interface RegenerateDescriptionRequest {
  suggestion: WorklogSuggestion
  /** User hint describing what to change in the description. */
  hint: string
  freeText: string
  commits: CommitInfo[]
  /** Connection and Jira project of the entry; with both set the model may
   *  move the entry to another issue of that project. */
  connectionId?: string
  projectKey?: string
}

export interface RegenerateDescriptionResult {
  description: string
  /** Set only when the model moved the entry to a different issue. */
  issue?: JiraIssue
}

// ---------- Errors ----------

export type AppErrorCode =
  | 'JIRA_AUTH'
  | 'JIRA_UNREACHABLE'
  | 'TEMPO_AUTH'
  | 'TEMPO_UNREACHABLE'
  | 'GIT_NOT_A_REPO'
  | 'GIT_FAILED'
  | 'LLM_AUTH_EXPIRED'
  | 'LLM_CLI_NOT_FOUND'
  | 'LLM_BAD_RESPONSE'
  | 'LLM_FAILED'
  | 'CONFIG_INVALID'
  | 'UNKNOWN'

/** Serializable error passed over IPC so the renderer can show a translated message. */
export interface AppError {
  code: AppErrorCode
  message: string
  details?: string
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError }

// ---------- Activity scan (auto mode) ----------

export interface ActivityScanRequest {
  /** ISO dates (yyyy-MM-dd) to scan. */
  dates: string[]
}

/**
 * - `evidence`: commits, uncommitted changes or the user's own Jira activity that day
 * - `likely`: no evidence, but the user logged to it on most recent working days
 *   (or, on a weekday nobody has evidence for, it is the most-logged recent project)
 * - `none`: neither
 */
export type ActivityStatus = 'evidence' | 'likely' | 'none'

export interface ActivityScanResult {
  /** One per requested date, ascending. */
  days: DayBudget[]
  /** Every non-archived project, in config order. */
  projects: ProjectActivity[]
}

export interface DayBudget {
  date: string
  workingHours: number
  /** Already in Tempo across all active connections. */
  loggedHours: number
  /** workingHours - loggedHours, never below 0; what the hours hints split. */
  remainingHours: number
}

export interface ProjectActivity {
  projectId: string
  projectName: string
  /** Strongest status over all dates. */
  status: ActivityStatus
  /** Recent days (with any worklog) the user logged to this project... */
  recentLoggedDays: number
  /** ...out of this many (up to 5). */
  recentDayCount: number
  /** Last few days before the requested ones logged to this project, oldest first. */
  recentDays: RecentDay[]
  /** One per requested date, same order as `ActivityScanResult.days`. */
  days: ProjectDayActivity[]
}

export interface ProjectDayActivity {
  date: string
  status: ActivityStatus
  commitCount: number
  additions: number
  deletions: number
  /** Local "HH:MM" of the first/last commit; empty without commits. */
  firstCommitAt: string
  lastCommitAt: string
  /** Uncommitted work right now; only present for today. */
  uncommitted?: UncommittedSummary
  jiraActivityCount: number
  jiraIssueKeys: string[]
  /** Soft hint: this project's share of the day's remaining hours (quarter hours). */
  hoursHint: number
  /** Branch of the day's latest commit; empty without commits. */
  branch: string
  /** Every trace of the day, newest first. */
  events: ActivityEvent[]
}

export interface RecentDay {
  date: string
  hours: number
  /** The issue that got most of that day's hours. */
  issueKey: string
}

export interface ActivityEvent {
  /** Local "HH:MM"; empty for uncommitted work (it is "now"). */
  time: string
  kind: 'commit' | 'jira' | 'uncommitted'
  /** Commit subject or Jira action; empty for uncommitted work. */
  text: string
  issueKey: string
  additions: number
  deletions: number
  /** Files touched (uncommitted work only). */
  files: number
}

export interface UncommittedSummary {
  files: number
  additions: number
  deletions: number
}
