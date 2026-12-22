//! Domain model shared with the renderer. Mirrors `src/shared/domain.ts`; field
//! names are camelCase on the wire so the renderer sees exactly the same shapes.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

// ---------- Configuration ----------

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JiraConfig {
    pub base_url: String,
    pub email: String,
    pub api_token: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TempoConfig {
    pub api_token: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JiraConnection {
    pub id: String,
    pub name: String,
    pub jira: JiraConfig,
    pub tempo: TempoConfig,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OpenAiConfig {
    pub api_key: String,
    pub model: String,
    pub base_url: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmConfig {
    pub backend: String,
    pub open_ai: OpenAiConfig,
    pub claude_cli_path: String,
    pub claude_model: String,
    pub copilot_cli_path: String,
    pub copilot_model: String,
    pub additional_instructions: String,
    /// The user's own wishes for the assistant chat: tone, habits, usual issues.
    #[serde(default)]
    pub assistant_instructions: String,
    pub enable_thinking: bool,
    /// Claude CLI only: let the model run read-only git commands in the
    /// project's repositories when the commits it was given are not enough.
    pub git_tools: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GitFolder {
    pub path: String,
    pub label: String,
    pub author: String,
    pub include_all_authors: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectTarget {
    pub id: String,
    pub connection_id: String,
    pub jira_project_key: String,
    pub instruction: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectConfig {
    pub id: String,
    pub name: String,
    pub targets: Vec<ProjectTarget>,
    pub git_folders: Vec<GitFolder>,
    pub color: String,
    pub archived: bool,
}

pub const PROJECT_COLOR_PALETTE: [&str; 8] =
    ["#6d9eff", "#4fd28a", "#ffc857", "#ff6b6b", "#b78bff", "#4dd0e1", "#ff9e64", "#f06292"];

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomFieldConfig {
    pub id: String,
    pub connection_id: String,
    pub key: String,
    pub label: String,
    /// "string" or "boolean".
    #[serde(rename = "type")]
    pub field_type: String,
    pub auto_fill: bool,
    pub instruction: String,
    pub show_in_calendar: bool,
    pub calendar_icon: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TempoWorkAttribute {
    pub key: String,
    pub name: String,
    #[serde(rename = "type")]
    pub attribute_type: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AutoLoggerConfig {
    pub mode: String,
    pub run_at: String,
    pub launch_at_login: bool,
    pub minimize_to_tray: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoLoggerPrompt {
    pub date: String,
    pub auto_start: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoLoggerRunResult {
    /// "review" or "completed".
    pub kind: String,
    pub created_count: usize,
    pub total_seconds: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IssuePoolConfig {
    pub lookback_days: f64,
    pub max_issues: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateConfig {
    pub mode: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TelemetryConfig {
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReportConfig {
    pub output_directory: String,
    pub filename_template: String,
    pub reminder_offset_days: Option<i64>,
    pub default_grouping: String,
    pub default_layout: String,
    pub default_groupings: Vec<String>,
    pub default_columns: Vec<String>,
    pub default_time_format: String,
    pub default_orientation: String,
    pub include_summary: bool,
    pub accent_color: String,
    pub title: String,
    pub show_generated_at: bool,
    pub show_page_numbers: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectSelection {
    pub project_id: String,
    pub note: String,
    pub use_commits: bool,
    /// The model may propose a new issue when no existing one fits.
    pub allow_new_issues: bool,
    /// Soft per-date hours suggestion (date -> hours) from the activity scan.
    /// The model treats it as a starting point, not a quota.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub hours_hint: BTreeMap<String, f64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LastUsedSelection {
    pub selections: Vec<ProjectSelection>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub connections: Vec<JiraConnection>,
    pub active_connection_ids: Vec<String>,
    pub projects: Vec<ProjectConfig>,
    pub custom_fields: Vec<CustomFieldConfig>,
    pub llm: LlmConfig,
    pub language: String,
    pub theme_id: String,
    pub working_hours_per_day: f64,
    pub workday_start: String,
    pub show_weekends: bool,
    /// Country whose public holidays count as days off (ISO code, e.g. `PL`), or `none`.
    pub holidays: String,
    pub issue_pool: IssuePoolConfig,
    pub updates: UpdateConfig,
    pub telemetry: TelemetryConfig,
    pub reports: ReportConfig,
    pub auto_logger: AutoLoggerConfig,
    pub last_used: LastUsedSelection,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    pub status: String,
    pub current_version: String,
    pub available_version: String,
    pub progress_percent: f64,
    pub release_url: String,
    pub can_auto_update: bool,
    pub error_message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseNote {
    pub version: String,
    pub name: String,
    pub notes: String,
    pub url: String,
    pub published_at: String,
    pub prerelease: bool,
}

// ---------- Jira / Tempo ----------

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraProject {
    pub id: String,
    pub key: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraIssue {
    pub id: String,
    pub key: String,
    pub summary: String,
    pub type_name: String,
    pub is_subtask: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraIssueType {
    pub id: String,
    pub name: String,
    pub subtask: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateIssueRequest {
    pub connection_id: String,
    pub project_key: String,
    /// Empty = the project's Task type (or its first non-subtask type).
    #[serde(default)]
    pub issue_type_id: String,
    pub summary: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub assign_to_me: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraUser {
    pub account_id: String,
    pub display_name: String,
}

/// A custom field / work attribute value: Tempo stores text or yes/no.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum AttrValue {
    Bool(bool),
    Text(String),
}


#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attribute {
    pub key: String,
    pub value: AttrValue,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Worklog {
    pub tempo_worklog_id: i64,
    pub issue_id: String,
    pub issue_key: String,
    pub issue_summary: String,
    pub description: String,
    pub time_spent_seconds: i64,
    pub start_date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_time: Option<String>,
    pub attributes: Vec<Attribute>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewWorklog {
    pub issue_key: String,
    pub description: String,
    pub time_spent_seconds: i64,
    pub start_date: String,
    #[serde(default)]
    pub attributes: Vec<Attribute>,
}

// ---------- Reports ----------

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportRequest {
    pub month: String,
    pub connection_ids: Vec<String>,
    pub project_ids: Vec<String>,
    pub layout: String,
    pub filename_template: String,
    pub groupings: Vec<String>,
    pub columns: Vec<String>,
    pub time_format: String,
    pub orientation: String,
    pub include_summary: bool,
    pub accent_color: String,
    pub title: String,
    pub show_generated_at: bool,
    pub show_page_numbers: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportResult {
    pub file_path: String,
    pub entry_count: usize,
    pub total_seconds: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportReminder {
    pub month: Option<String>,
    pub due_date: Option<String>,
}

// ---------- Git ----------

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitInfo {
    pub hash: String,
    pub date: String,
    pub message: String,
    pub repo_label: String,
    /// Commit body under the subject line, trimmed; empty for one-liners.
    #[serde(default)]
    pub body: String,
    /// The ref `git log --all --source` reached the commit from - branch
    /// names often carry the ticket key the subject leaves out.
    #[serde(default)]
    pub branch: String,
    /// Paths the commit touched.
    #[serde(default)]
    pub files: Vec<String>,
    /// Lines added and removed across all files (binary files count 0).
    #[serde(default)]
    pub additions: u32,
    #[serde(default)]
    pub deletions: u32,
}

// ---------- LLM suggestions ----------

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestionRequest {
    pub dates: Vec<String>,
    pub selections: Vec<ProjectSelection>,
}

/// Auto mode's free-text brief for the whole day, independent of projects:
/// one LLM pass turns it into a project selection (hours and per-project notes).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BriefPlanRequest {
    pub dates: Vec<String>,
    pub brief: String,
    /// The selection on screen: the scan's proposal plus the user's edits.
    pub selections: Vec<ProjectSelection>,
    /// The activity scan, when it finished: budgets and evidence per project.
    pub scan: Option<ActivityScanResult>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefPlanResult {
    /// The new selection, replacing the one on screen.
    pub selections: Vec<ProjectSelection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// One earlier message of the assistant chat, as plain text.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantTurn {
    /// `user` or `assistant`.
    pub role: String,
    pub text: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantRequest {
    /// Mentions are spelled out: @2026-12-24, @2026-12-24..2026-12-31, @ABC-12, @project:ID.
    pub message: String,
    pub history: Vec<AssistantTurn>,
    /// Public holidays around today; periods skip them.
    pub holidays: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantDayHours {
    pub date: String,
    pub hours: f64,
}

/// Logged time in a period; no issues and no projects = everything.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantHours {
    pub from: String,
    pub to: String,
    pub issue_keys: Vec<String>,
    pub project_ids: Vec<String>,
    /// Days with matching entries, oldest first.
    pub rows: Vec<AssistantDayHours>,
    pub total_hours: f64,
}

/// A worklog the assistant proposes; nothing is written until confirmed.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantPlanEntry {
    pub connection_id: String,
    pub issue_key: String,
    pub issue_summary: String,
    pub date: String,
    pub hours: f64,
    pub description: String,
    /// Every field configured for the connection, by work-attribute key.
    pub custom_fields: BTreeMap<String, AttrValue>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantSkippedDay {
    pub date: String,
    /// `weekend`, `holiday` or `logged` (the day is already full).
    pub reason: String,
}

/// One thing the assistant looked up before answering.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantStep {
    /// `log`, `show`, `diff`, `files`, `read`, `grep`, `issues` or `worklogs`.
    pub kind: String,
    /// Repository name; empty for Jira and Tempo.
    pub repo: String,
    /// A commit, a path, a searched text, or a `from..to` period.
    pub detail: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantReply {
    /// `text`, `hours` or `plan`.
    pub kind: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hours: Option<AssistantHours>,
    pub entries: Vec<AssistantPlanEntry>,
    pub skipped: Vec<AssistantSkippedDay>,
    /// Keys the request named that no connected Jira has.
    pub unknown_issues: Vec<String>,
    /// What was looked up on the way, in order.
    pub steps: Vec<AssistantStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSuggestions {
    pub project_id: String,
    pub project_name: String,
    pub target_id: String,
    pub connection_id: String,
    pub connection_name: String,
    pub jira_project_key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub suggestions: Vec<WorklogSuggestion>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorklogSuggestion {
    pub id: String,
    pub date: String,
    pub project_key: String,
    pub issue_key: String,
    pub issue_summary: String,
    pub issue_type_name: String,
    pub issue_is_subtask: bool,
    pub description: String,
    pub hours: f64,
    pub custom_fields: BTreeMap<String, AttrValue>,
    /// An issue to create when the time is logged, instead of `issue_key`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_issue: Option<NewIssueDraft>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewIssueDraft {
    pub summary: String,
    pub description: String,
    /// Empty = the project's default (Task) type.
    pub issue_type_id: String,
    pub issue_type_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptPreview {
    pub label: String,
    pub prompt: String,
    pub approx_tokens: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegenerateDescriptionRequest {
    pub suggestion: WorklogSuggestion,
    pub hint: String,
    pub free_text: String,
    pub commits: Vec<CommitInfo>,
    /// Connection and Jira project the entry belongs to; with both set the
    /// model may move the entry to another issue of that project.
    #[serde(default)]
    pub connection_id: String,
    #[serde(default)]
    pub project_key: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegenerateDescriptionResult {
    pub description: String,
    /// Set only when the model moved the entry to a different issue.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub issue: Option<JiraIssue>,
}

// ---------- Activity scan (auto mode) ----------

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ActivityScanRequest {
    pub dates: Vec<String>,
}

/// What the scan found: the hours budget per date and the evidence per project.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ActivityScanResult {
    pub days: Vec<DayBudget>,
    pub projects: Vec<ProjectActivity>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DayBudget {
    pub date: String,
    pub working_hours: f64,
    /// Already in Tempo across all active connections.
    pub logged_hours: f64,
    /// working - logged, never below 0; what the hours hints split.
    pub remaining_hours: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectActivity {
    pub project_id: String,
    pub project_name: String,
    /// Strongest status over all dates: "evidence" | "likely" | "none".
    pub status: String,
    /// Recent days (with any worklog) the user logged to this project, out of `recentDayCount`.
    pub recent_logged_days: u32,
    pub recent_day_count: u32,
    /// The last few days before the requested ones the user logged to this
    /// project, oldest first - what a thin day most likely continues.
    pub recent_days: Vec<RecentDay>,
    pub days: Vec<ProjectDayActivity>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct RecentDay {
    pub date: String,
    pub hours: f64,
    /// The issue that got most of that day's hours.
    pub issue_key: String,
}

/// One trace of work on a day, for the auto-mode timeline.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ActivityEvent {
    /// Local "HH:MM"; empty for uncommitted work (it is "now").
    pub time: String,
    /// "commit" | "jira" | "uncommitted".
    pub kind: String,
    /// Commit subject, Jira action, or nothing for uncommitted work.
    pub text: String,
    pub issue_key: String,
    pub additions: u32,
    pub deletions: u32,
    /// Files touched (uncommitted work only).
    pub files: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectDayActivity {
    pub date: String,
    /// "evidence" | "likely" | "none".
    pub status: String,
    pub commit_count: u32,
    pub additions: u32,
    pub deletions: u32,
    /// Local "HH:MM" of the day's first and last commit; empty without commits.
    pub first_commit_at: String,
    pub last_commit_at: String,
    /// Uncommitted work right now; only for today.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uncommitted: Option<UncommittedSummary>,
    pub jira_activity_count: u32,
    pub jira_issue_keys: Vec<String>,
    /// Soft hint: this project's share of the day's remaining hours.
    pub hours_hint: f64,
    /// Branch of the day's latest commit; empty without commits.
    pub branch: String,
    /// Every trace of the day, newest first.
    pub events: Vec<ActivityEvent>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct UncommittedSummary {
    pub files: u32,
    pub additions: u32,
    pub deletions: u32,
}
