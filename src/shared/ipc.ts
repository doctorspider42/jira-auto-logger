import type {
  ActivityScanRequest,
  ActivityScanResult,
  AppConfig,
  AssistantReply,
  AssistantRequest,
  AssistantStep,
  AutoLoggerPrompt,
  AutoLoggerRunResult,
  BriefPlanRequest,
  BriefPlanResult,
  CommitInfo,
  CreateIssueRequest,
  JiraIssue,
  JiraIssueType,
  JiraProject,
  JiraUser,
  NewWorklog,
  ProjectSuggestions,
  TempoWorkAttribute,
  PromptPreview,
  RegenerateDescriptionRequest,
  RegenerateDescriptionResult,
  ReportReminder,
  ReportRequest,
  ReportResult,
  ReleaseNote,
  Result,
  SuggestionRequest,
  UpdateState,
  Worklog
} from './domain'

/**
 * Single source of truth for the IPC surface. The preload script exposes
 * exactly this interface to the renderer as `window.api`. Jira/Tempo calls
 * are scoped to one of the configured connections via `connectionId`.
 */
export interface IpcApi {
  config: {
    get(): Promise<AppConfig>
    set(config: AppConfig): Promise<Result<void>>
    /** Absolute path of the persisted config.json (shown in settings). */
    getFilePath(): Promise<string>
    /** Absolute path of the main-process debug log (shown in settings). */
    getLogFilePath(): Promise<string>
  }
  dialog: {
    pickFolder(): Promise<string | null>
  }
  jira: {
    testConnection(connectionId: string): Promise<Result<JiraUser>>
    getProjects(connectionId: string): Promise<Result<JiraProject[]>>
    searchIssues(connectionId: string, query: string, projectKeys: string[]): Promise<Result<JiraIssue[]>>
    /** Recently updated issues of a project, for local autocomplete filtering. */
    getProjectIssues(connectionId: string, projectKey: string): Promise<Result<JiraIssue[]>>
    /** Issue types a new issue in this project can have. */
    getIssueTypes(connectionId: string, projectKey: string): Promise<Result<JiraIssueType[]>>
    createIssue(request: CreateIssueRequest): Promise<Result<JiraIssue>>
  }
  tempo: {
    /** Verifies the Tempo token by fetching a minimal worklog page. */
    testConnection(connectionId: string): Promise<Result<void>>
    getWorklogs(connectionId: string, fromDate: string, toDate: string): Promise<Result<Worklog[]>>
    createWorklogs(connectionId: string, worklogs: NewWorklog[]): Promise<Result<Worklog[]>>
    /** Overwrites an existing worklog with new values, keeping its start time. */
    updateWorklog(
      connectionId: string,
      tempoWorklogId: number,
      worklog: NewWorklog
    ): Promise<Result<Worklog>>
    deleteWorklog(connectionId: string, tempoWorklogId: number): Promise<Result<void>>
    /** Custom worklog fields (work attributes) defined in this Tempo. */
    getWorkAttributes(connectionId: string): Promise<Result<TempoWorkAttribute[]>>
  }
  git: {
    getCommits(folderPaths: string[], dates: string[]): Promise<Result<CommitInfo[]>>
  }
  activity: {
    /**
     * Auto mode: which projects the user worked on per date (evidence /
     * likely / none) with a soft hours split. Never fails on a source -
     * missing git, Jira or Tempo only removes that evidence.
     */
    scan(request: ActivityScanRequest): Promise<Result<ActivityScanResult>>
  }
  llm: {
    /** One isolated LLM pass per selected project. */
    generateSuggestions(request: SuggestionRequest): Promise<Result<ProjectSuggestions[]>>
    /** Debug: the exact prompts that would be sent, with input-token estimates. */
    previewPrompt(request: SuggestionRequest): Promise<Result<PromptPreview[]>>
    /** Auto mode: turns the day's free-text brief into a project selection. */
    planBrief(request: BriefPlanRequest): Promise<Result<BriefPlanResult>>
    /** Assistant chat: answers a question or proposes entries. Writes nothing. */
    askAssistant(request: AssistantRequest): Promise<Result<AssistantReply>>
    /** Stops the question being answered; its askAssistant() then fails. */
    cancelAssistant(): Promise<Result<void>>
    /** Hears about every look-up the assistant makes while it works. */
    onAssistantStep(callback: (step: AssistantStep) => void): () => void
    regenerateDescription(request: RegenerateDescriptionRequest): Promise<Result<RegenerateDescriptionResult>>
    /** Attempts to start the Claude CLI login flow in a system terminal. */
    startClaudeLogin(): Promise<Result<void>>
  }
  reports: {
    /** Fetches Tempo worklogs, renders the report, and writes the PDF. */
    generate(request: ReportRequest): Promise<Result<ReportResult>>
    /** Returns the currently due monthly reminder, if any. */
    getReminder(): Promise<ReportReminder>
    /** Reveals a generated PDF in the operating system's file manager. */
    reveal(filePath: string): Promise<Result<void>>
  }
  updates: {
    /** Current updater snapshot (safe to poll on mount). */
    getState(): Promise<UpdateState>
    /** Manually trigger a check regardless of the configured mode. */
    check(): Promise<Result<void>>
    /** Published releases (newest first) for the "what's new" / history view. */
    getReleaseHistory(): Promise<Result<ReleaseNote[]>>
    /** Start downloading the available update (auto-updatable platforms only). */
    download(): Promise<Result<void>>
    /** Quit and install a downloaded update. */
    quitAndInstall(): Promise<Result<void>>
    /**
     * Subscribe to updater state changes. Returns an unsubscribe function.
     * Unlike the request/response methods this is a push channel.
     */
    onStateChange(callback: (state: UpdateState) => void): () => void
  }
  autoLogger: {
    /** Run immediately, bypassing the configured time and weekday check. */
    runNow(): Promise<Result<AutoLoggerRunResult>>
    /** Fired when a scheduled run wants the wizard opened for one day. */
    onPrompt(callback: (prompt: AutoLoggerPrompt) => void): () => void
  }
}

/** IPC channel names derived from the API shape: `domain:method`. */
export const IPC_CHANNELS = {
  configGet: 'config:get',
  configSet: 'config:set',
  configGetFilePath: 'config:getFilePath',
  configGetLogFilePath: 'config:getLogFilePath',
  dialogPickFolder: 'dialog:pickFolder',
  jiraTestConnection: 'jira:testConnection',
  jiraGetProjects: 'jira:getProjects',
  jiraSearchIssues: 'jira:searchIssues',
  jiraGetProjectIssues: 'jira:getProjectIssues',
  jiraGetIssueTypes: 'jira:getIssueTypes',
  jiraCreateIssue: 'jira:createIssue',
  tempoTestConnection: 'tempo:testConnection',
  tempoGetWorklogs: 'tempo:getWorklogs',
  tempoCreateWorklogs: 'tempo:createWorklogs',
  tempoUpdateWorklog: 'tempo:updateWorklog',
  tempoDeleteWorklog: 'tempo:deleteWorklog',
  tempoGetWorkAttributes: 'tempo:getWorkAttributes',
  gitGetCommits: 'git:getCommits',
  activityScan: 'activity:scan',
  llmGenerateSuggestions: 'llm:generateSuggestions',
  llmPreviewPrompt: 'llm:previewPrompt',
  llmPlanBrief: 'llm:planBrief',
  llmAskAssistant: 'llm:askAssistant',
  llmCancelAssistant: 'llm:cancelAssistant',
  llmRegenerateDescription: 'llm:regenerateDescription',
  llmStartClaudeLogin: 'llm:startClaudeLogin',
  reportsGenerate: 'reports:generate',
  reportsGetReminder: 'reports:getReminder',
  reportsReveal: 'reports:reveal',
  updatesGetState: 'updates:getState',
  updatesCheck: 'updates:check',
  updatesGetReleaseHistory: 'updates:getReleaseHistory',
  updatesDownload: 'updates:download',
  updatesQuitAndInstall: 'updates:quitAndInstall',
  autoLoggerRunNow: 'autoLogger:runNow'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]

/** Push channel: main → renderer updater state snapshots (see IpcApi.updates.onStateChange). */
export const ASSISTANT_STEP_EVENT = 'llm:assistantStep'
export const UPDATES_STATE_EVENT = 'updates:stateChange'
export const AUTO_LOGGER_PROMPT_EVENT = 'autoLogger:promptRequested'
