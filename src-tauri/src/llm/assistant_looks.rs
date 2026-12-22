//! What the assistant may look up before it answers: the repositories of the
//! configured projects, issues in Jira, older worklogs. The model asks in
//! JSON, everything runs here, and the findings go into its next prompt - so
//! it works the same on every backend and there is nothing it could change.

use super::assistant::{seconds_to_hours, valid_date};
use super::{clip, js_number, repo_label, LlmService};
use crate::activity;
use crate::domain::*;
use crate::services::git::RepoLook;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

/// Commits listed up front, newest first; older ones can be looked up.
const COMMIT_DAYS: i64 = 45;
const COMMIT_LIMIT: usize = 150;
/// One finding, and all findings of one question together.
const FINDING_LIMIT: usize = 8000;
const FINDINGS_LIMIT: usize = 70_000;
const LOOKS_PER_ROUND: usize = 6;
const FOUND_ISSUES: usize = 20;

pub(super) struct Repo {
    pub name: String,
    path: String,
    project_id: String,
}

/// Git folders of the projects in use. Names are what the model calls them
/// by, so two repositories never share one.
pub(super) fn repos(config: &AppConfig) -> Vec<Repo> {
    let mut out: Vec<Repo> = Vec::new();
    for project in config.projects.iter().filter(|p| !p.archived) {
        for folder in &project.git_folders {
            if folder.path.is_empty() || out.iter().any(|r| r.path == folder.path) {
                continue;
            }
            let label = repo_label(folder);
            let mut name = label.clone();
            let mut n = 2;
            while out.iter().any(|r| r.name == name) {
                name = format!("{label} ({n})");
                n += 1;
            }
            out.push(Repo { name, path: folder.path.clone(), project_id: project.id.clone() });
        }
    }
    out
}

/// The look-ups on offer, for the prompt.
pub(super) fn looks_help(repos: &[Repo], code: bool) -> String {
    let mut ops = vec![
        r#"{"op":"issues","text":"..."} - search all of Jira by words or key, for an issue missing from "issues""#,
        r#"{"op":"worklogs","from":"yyyy-MM-dd","to":"yyyy-MM-dd"} - entries older than the ones in "worklogs""#,
    ];
    if !repos.is_empty() {
        ops.push(r#"{"op":"log","repo":"...","from":"yyyy-MM-dd","to":"yyyy-MM-dd","text":"","branch":"","path":"","everyone":false} - commits older than the ones in "commits", or narrowed to words in the message, a branch or a path; "everyone" includes other people's"#);
        if code {
            ops.extend([
                r#"{"op":"show","repo":"...","commit":"hash","path":""} - a commit's full message, changed files and diff"#,
                r#"{"op":"diff","repo":"...","path":""} - uncommitted changes"#,
                r#"{"op":"files","repo":"...","text":"..."} - tracked files whose path contains the text, ignoring case"#,
                r#"{"op":"grep","repo":"...","text":"...","path":""} - lines of code containing the text, ignoring case"#,
                r#"{"op":"read","repo":"...","path":"...","line":1} - a file, from the given line on"#,
            ]);
        }
    }
    let mut help = ops.iter().map(|op| format!("   - {op}")).collect::<Vec<_>>().join("\n");
    if !repos.is_empty() && !code {
        help.push_str("\n   Reading code and diffs is switched off. If the developer asks for something that needs it, say it can be turned on in Settings, in the AI section.");
    }
    help
}

fn text(value: &Value) -> String {
    clip(value.as_str().unwrap_or_default().trim(), 300)
}

enum Look {
    Repo { path: String, look: RepoLook },
    Issues { text: String },
    Worklogs { from: String, to: String },
}

/// A requested look-up with the step shown for it, or why it cannot be done.
fn parse_look(raw: &Value, repos: &[Repo], code: bool) -> Result<(Look, AssistantStep), String> {
    let op = raw["op"].as_str().unwrap_or_default();
    let period = || match (valid_date(&raw["from"]), valid_date(&raw["to"])) {
        (Some(from), Some(to)) if from <= to => Ok((from, to)),
        _ => Err("needs a valid \"from\" and \"to\"".to_string()),
    };
    let step = |repo: &str, detail: String| AssistantStep { kind: op.into(), repo: repo.into(), detail };
    match op {
        "issues" => {
            let words = text(&raw["text"]);
            if words.is_empty() {
                return Err("no text to look for".into());
            }
            Ok((Look::Issues { text: words.clone() }, step("", words)))
        }
        "worklogs" => {
            let (from, to) = period()?;
            let detail = format!("{from}..{to}");
            Ok((Look::Worklogs { from, to }, step("", detail)))
        }
        "log" | "show" | "diff" | "files" | "grep" | "read" => {
            if op != "log" && !code {
                return Err("reading code is switched off in Settings".into());
            }
            let name = raw["repo"].as_str().unwrap_or_default();
            let repo = repos.iter().find(|r| r.name == name).ok_or("there is no such repo")?;
            let path = text(&raw["path"]);
            let words = text(&raw["text"]);
            let (look, detail) = match op {
                "log" => {
                    let (from, to) = period()?;
                    let detail = format!("{from}..{to}");
                    let everyone = raw["everyone"].as_bool().unwrap_or(false);
                    (RepoLook::Log { from, to, branch: text(&raw["branch"]), path, text: words, everyone }, detail)
                }
                "show" => {
                    let commit = text(&raw["commit"]);
                    let detail = commit.chars().take(10).collect();
                    (RepoLook::Show { commit, path }, detail)
                }
                "diff" => (RepoLook::Diff { path: path.clone() }, path),
                "files" => (RepoLook::Files { text: words.clone() }, words),
                "grep" => (RepoLook::Grep { text: words.clone(), path }, words),
                _ => (RepoLook::Read { path: path.clone(), line: raw["line"].as_u64().unwrap_or(1) as usize }, path),
            };
            Ok((Look::Repo { path: repo.path.clone(), look }, step(&repo.name, detail)))
        }
        _ => Err("there is no such op".into()),
    }
}

/// Cut at a line, saying so: a silently shortened diff reads as a whole one.
fn clip_finding(found: &str, limit: usize) -> String {
    let found = found.trim_end();
    if found.is_empty() {
        return "(nothing found)".into();
    }
    if found.chars().count() <= limit {
        return found.into();
    }
    let kept: String = found.chars().take(limit).collect();
    let kept = kept.rfind('\n').map_or(kept.as_str(), |end| &kept[..end]);
    format!("{kept}\n(cut here, there is more - narrow it down)")
}

impl LlmService {
    /// Runs one round of look-ups and returns the text for the next prompt.
    /// One that fails says so to the model, which can ask differently.
    pub(super) async fn run_looks(
        &self,
        asked: &[Value],
        config: &AppConfig,
        repos: &[Repo],
        steps: &mut Vec<AssistantStep>,
        budget: usize,
        on_step: &(dyn Fn(&AssistantStep) + Send + Sync),
    ) -> String {
        let mut out = String::new();
        for raw in asked.iter().take(LOOKS_PER_ROUND) {
            let left = budget.saturating_sub(out.chars().count()).min(FINDING_LIMIT);
            let found = match parse_look(raw, repos, config.llm.git_tools) {
                Err(why) => format!("(failed: {why})"),
                Ok(_) if left < 200 => "(no room left for this, answer with what you have)".into(),
                Ok((look, step)) => {
                    on_step(&step);
                    if !steps.contains(&step) {
                        steps.push(step);
                    }
                    match self.run_look(&look, config).await {
                        Ok(found) => clip_finding(&found, left),
                        Err(e) => format!("(failed: {} {})", e.message, clip(e.details.as_deref().unwrap_or_default(), 300)),
                    }
                }
            };
            out.push_str(&format!("\n### {raw}\n{found}\n"));
        }
        if asked.len() > LOOKS_PER_ROUND {
            out.push_str(&format!("\n(only the first {LOOKS_PER_ROUND} look-ups of a round are done)\n"));
        }
        out
    }

    async fn run_look(&self, look: &Look, config: &AppConfig) -> crate::error::AppResult<String> {
        match look {
            Look::Repo { path, look } => self.git.look(path, look).await,
            Look::Issues { text } => {
                let mut rows = Vec::new();
                for id in &config.active_connection_ids {
                    let found = self.connections.jira(id).search_issues(text, &[]).await?;
                    rows.extend(found.iter().take(FOUND_ISSUES).map(|i| format!("{} {}", i.key, clip(&i.summary, 120))));
                }
                Ok(rows.join("\n"))
            }
            Look::Worklogs { from, to } => {
                let worklogs = self.assistant_worklogs(config, from, to).await?;
                let mut rows: Vec<String> = worklogs
                    .iter()
                    .flat_map(|(_, list)| list)
                    .map(|w| format!("{} {} {}h {}", w.start_date, w.issue_key, js_number(seconds_to_hours(w.time_spent_seconds)), clip(&w.description, 100)))
                    .collect();
                rows.sort();
                Ok(rows.join("\n"))
            }
        }
    }

    /// The developer's recent commits per date and what is still uncommitted.
    /// A repository git cannot read contributes nothing.
    pub(super) async fn repo_context(&self, repos: &[Repo], today: &str) -> Map<String, Value> {
        let dates: Vec<String> = (0..=COMMIT_DAYS).map(|n| activity::shift_date(today, -n)).collect();
        let mut commits: Vec<(&str, CommitInfo)> = Vec::new();
        let mut uncommitted = Vec::new();
        for repo in repos {
            let path = [repo.path.clone()];
            commits.extend(self.git.get_commits(&path, &dates).await.unwrap_or_default().into_iter().map(|c| (repo.name.as_str(), c)));
            for changes in self.git.get_working_changes(&path).await {
                let mut row = super::working_for_prompt(&changes);
                row["repo"] = json!(repo.name);
                uncommitted.push(row);
            }
        }
        commits.sort_by(|a, b| b.1.date.cmp(&a.1.date));
        commits.truncate(COMMIT_LIMIT);
        let mut by_date: BTreeMap<String, Vec<Value>> = BTreeMap::new();
        for (repo, c) in commits.iter().rev() {
            by_date.entry(c.date.chars().take(10).collect()).or_default().push(json!([
                c.date.get(11..16).unwrap_or_default(),
                repo,
                clip(&c.branch, 80),
                c.hash.get(..10).unwrap_or(&c.hash),
                clip(&c.message, 140),
                format!("+{}/-{}", c.additions, c.deletions),
            ]));
        }
        let mut out = Map::new();
        out.insert("repos".into(), json!(repos.iter().map(|r| json!({ "name": r.name, "projectId": r.project_id })).collect::<Vec<_>>()));
        out.insert("commits".into(), json!(by_date));
        if !uncommitted.is_empty() {
            out.insert("uncommitted".into(), json!(uncommitted));
        }
        out
    }
}

pub(super) fn findings_budget(found: &str) -> usize {
    FINDINGS_LIMIT.saturating_sub(found.chars().count())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> Vec<Repo> {
        vec![Repo { name: "api".into(), path: "/x/api".into(), project_id: "p".into() }]
    }

    #[test]
    fn repositories_get_distinct_names_and_archived_projects_are_left_out() {
        let folder = |path: &str| GitFolder { path: path.into(), label: "api".into(), ..Default::default() };
        let project = |folders: Vec<GitFolder>, archived| ProjectConfig { git_folders: folders, archived, ..Default::default() };
        let config = AppConfig {
            projects: vec![project(vec![folder("/a/api"), folder("/b/api")], false), project(vec![folder("/a/api")], false), project(vec![folder("/old")], true)],
            ..crate::config::default_config()
        };
        assert_eq!(repos(&config).iter().map(|r| r.name.clone()).collect::<Vec<_>>(), vec!["api", "api (2)"]);
    }

    #[test]
    fn looks_are_limited_to_known_repositories_and_the_setting() {
        let ask = |raw: Value, code| parse_look(&raw, &repo(), code).map(|(_, step)| step).map_err(|_| ());
        let step = |kind: &str, detail: &str| AssistantStep { kind: kind.into(), repo: "api".into(), detail: detail.into() };
        assert_eq!(ask(json!({"op":"show","repo":"api","commit":"abcdef1234567"}), true), Ok(step("show", "abcdef1234")));
        assert_eq!(ask(json!({"op":"show","repo":"api","commit":"abcdef1234567"}), false), Err(()));
        assert_eq!(ask(json!({"op":"log","repo":"api","from":"2026-12-01","to":"2026-12-02"}), false), Ok(step("log", "2026-12-01..2026-12-02")));
        assert_eq!(ask(json!({"op":"read","repo":"/etc","path":"hosts"}), true), Err(()));
        assert_eq!(ask(json!({"op":"push","repo":"api"}), true), Err(()));
        assert!(!looks_help(&repo(), false).contains("\"grep\"") && looks_help(&repo(), true).contains("\"grep\""));
    }

    #[test]
    fn a_long_finding_is_cut_at_a_line_and_says_so() {
        assert_eq!(clip_finding("ab\ncd\nef", 7), "ab\ncd\n(cut here, there is more - narrow it down)");
        assert_eq!(clip_finding("ąę\n", 2), "ąę");
        assert_eq!(clip_finding("  \n", 9), "(nothing found)");
    }
}
