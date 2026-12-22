//! Reads commit history from local repositories using the system `git`.

use crate::domain::{CommitInfo, GitFolder};
use crate::error::{AppError, AppResult, ErrorCode};
use crate::logger;
use async_trait::async_trait;
use regex::Regex;
use serde_json::json;
use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

// Explicit escapes (unit/record separator) - literal control chars in source
// are invisible and easy to lose in editors, which silently breaks parsing.
const FIELD_SEPARATOR: char = '\x1f';
const RECORD_SEPARATOR: char = '\x1e';

/// Anything that can provide commits for folders and dates (real git or mock).
#[async_trait]
pub trait CommitSource: Send + Sync {
    async fn get_commits(&self, folder_paths: &[String], dates: &[String]) -> AppResult<Vec<CommitInfo>>;
    /// Uncommitted work sitting in each repository right now.
    async fn get_working_changes(&self, _folder_paths: &[String]) -> Vec<WorkingChanges> {
        Vec::new()
    }
    /// Date (yyyy-MM-dd) of the first commit on `branch` that the mainline
    /// does not have - how long the work on that branch has been going on.
    /// None when it cannot be told cheaply.
    async fn branch_started(&self, _folder_path: &str, _branch: &str) -> Option<String> {
        None
    }
    /// Answers one question about a repository, as plain text for the model.
    async fn look(&self, folder_path: &str, look: &RepoLook) -> AppResult<String>;
}

/// The questions the assistant may ask about a repository. The model only
/// fills in the blanks and git is run by us, because handing it git itself is
/// not read-only: `git branch -D`, `git diff --output=...` and
/// `git grep --open-files-in-pager=...` all pass for reading.
#[derive(Clone, Debug, PartialEq)]
pub enum RepoLook {
    Log { from: String, to: String, branch: String, path: String, text: String, everyone: bool },
    Show { commit: String, path: String },
    /// Uncommitted changes.
    Diff { path: String },
    Files { text: String },
    /// A committed file; what is only in the working tree shows in `Diff`.
    Read { path: String, line: usize },
    Grep { text: String, path: String },
}

/// Files that hold secrets even when somebody committed them.
const SECRET_FILES: [&str; 9] = [".env*", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore", "id_rsa*", "id_ed25519*"];
const LOOK_TIMEOUT: Duration = Duration::from_secs(20);
const LOG_ROWS: &str = "-n80";

fn is_secret(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_lowercase();
    SECRET_FILES.iter().any(|pattern| match (pattern.strip_prefix('*'), pattern.strip_suffix('*')) {
        (Some(end), _) => name.ends_with(end),
        (_, Some(start)) => name.starts_with(start),
        _ => name == *pattern,
    })
}

/// Everything (or one path, taken literally) except the secrets.
fn pathspecs(path: &str) -> Vec<String> {
    let mut specs = vec!["--".to_string(), if path.is_empty() { ":(top)".into() } else { format!(":(top,literal){path}") }];
    specs.extend(SECRET_FILES.iter().map(|f| format!(":(top,exclude,icase,glob)**/{f}")));
    specs
}

/// The git command behind a look. Whatever the model wrote ends up attached
/// to an option, after `--`, or checked here, so it can never be an option.
fn look_args(look: &RepoLook, authors: &[String]) -> Result<Vec<String>, String> {
    let own = |args: &[&str]| args.iter().map(|a| a.to_string()).collect::<Vec<_>>();
    match look {
        RepoLook::Log { from, to, branch, path, text, .. } => {
            let mut args = own(&["log", "--source", "--shortstat", "--date=format:%Y-%m-%d %H:%M", "--pretty=format:%h %ad %an (%S) %s", LOG_ROWS]);
            args.push(format!("--since={from}T00:00:00"));
            args.push(format!("--until={to}T23:59:59"));
            args.extend(authors.iter().map(|a| format!("--author={a}")));
            if !text.is_empty() {
                args.push("-i".into());
                args.push(format!("--grep={}", escape_basic_regex(text)));
            }
            if branch.is_empty() {
                args.push("--all".into());
            } else if Regex::new(r"^[\w][\w./#+-]*$").unwrap().is_match(branch) && !branch.contains("..") {
                args.push(branch.clone());
            } else {
                return Err("not a branch name".into());
            }
            args.push("--".into());
            if !path.is_empty() {
                args.push(format!(":(top,literal){path}"));
            }
            Ok(args)
        }
        RepoLook::Show { commit, path } => {
            if !Regex::new("^[0-9a-fA-F]{4,40}$").unwrap().is_match(commit) {
                return Err("not a commit hash".into());
            }
            let mut args = own(&["show", "--no-ext-diff", "--no-textconv", "--stat", "--patch", "--format=%h %an %aI%n%B", commit]);
            args.extend(pathspecs(path));
            Ok(args)
        }
        RepoLook::Diff { path } => {
            let mut args = own(&["diff", "--no-ext-diff", "--no-textconv", "--stat", "--patch", "HEAD"]);
            args.extend(pathspecs(path));
            Ok(args)
        }
        RepoLook::Files { .. } => Ok(own(&["ls-files", "--full-name", "--", ":(top)"])),
        RepoLook::Read { path, .. } => {
            if path.is_empty() || is_secret(path) {
                return Err("this file is not available".into());
            }
            Ok(own(&["cat-file", "-p", &format!("HEAD:{path}")]))
        }
        RepoLook::Grep { text, path } => {
            if text.is_empty() {
                return Err("no text to look for".into());
            }
            let mut args = own(&["grep", "-n", "-I", "-i", "-F", "--full-name", "--no-textconv", "-e", text, "HEAD"]);
            args.extend(pathspecs(path));
            Ok(args)
        }
    }
}

/// Branches that are a mainline, not a topic - their age says nothing.
pub fn is_mainline(branch: &str) -> bool {
    let name = branch.trim_start_matches("origin/");
    branch.is_empty() || matches!(name, "HEAD" | "main" | "master" | "develop" | "development" | "dev" | "trunk")
}

/// Work in a repository's working tree that no commit shows yet.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct WorkingChanges {
    pub repo_label: String,
    pub branch: String,
    pub files: Vec<String>,
    pub additions: u32,
    pub deletions: u32,
    pub untracked: Vec<String>,
}

/// `--numstat` lines (`added<TAB>removed<TAB>path`, `-` for binary files)
/// -> paths and line totals.
fn parse_numstat(text: &str) -> (Vec<String>, u32, u32) {
    let (mut files, mut additions, mut deletions) = (Vec::new(), 0, 0);
    for line in text.lines() {
        let mut parts = line.splitn(3, '\t');
        let (Some(added), Some(removed), Some(path)) = (parts.next(), parts.next(), parts.next()) else { continue };
        additions += added.trim().parse::<u32>().unwrap_or(0);
        deletions += removed.trim().parse::<u32>().unwrap_or(0);
        files.push(path.trim().to_string());
    }
    (files, additions, deletions)
}

pub fn folder_label(path: &str) -> String {
    Path::new(path.trim_end_matches(['/', '\\']))
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}

pub struct GitService {
    folders: Arc<dyn Fn() -> Vec<GitFolder> + Send + Sync>,
}

impl GitService {
    pub fn new(folders: Arc<dyn Fn() -> Vec<GitFolder> + Send + Sync>) -> Self {
        Self { folders }
    }

    async fn repo_commits(&self, folder: GitFolder, since: &str, until: &str) -> AppResult<Vec<CommitInfo>> {
        let authors = if folder.include_all_authors { Vec::new() } else { author_patterns(&folder).await };
        // The record separator leads each record because `--numstat` prints
        // the file list after the formatted header.
        let format = format!("--pretty=format:{RECORD_SEPARATOR}%H{FIELD_SEPARATOR}%aI{FIELD_SEPARATOR}%s{FIELD_SEPARATOR}%b{FIELD_SEPARATOR}%S{FIELD_SEPARATOR}");
        let since = format!("--since={since}");
        let until = format!("--until={until}");
        let author_args: Vec<String> = authors.iter().map(|a| format!("--author={a}")).collect();
        let mut args = vec!["log", "--all", "--source", "--numstat", since.as_str(), until.as_str(), format.as_str()];
        // Several --author flags match a commit by ANY of them.
        args.extend(author_args.iter().map(String::as_str));
        let stdout = git(&folder.path, &args).await?;
        let label = if folder.label.is_empty() { folder_label(&folder.path) } else { folder.label.clone() };
        let parsed: Vec<CommitInfo> = stdout.split(RECORD_SEPARATOR).filter_map(|record| parse_record(record, &label)).collect();
        let current = git(&folder.path, &["rev-parse", "--abbrev-ref", "HEAD"]).await.map(|b| b.trim().to_string()).unwrap_or_default();
        let commits = drop_rewritten_copies(parsed, &current);
        logger::debug("git", &format!("{label}: {} commits", commits.len()), Some(json!({ "authors": if authors.is_empty() { vec!["(all)".to_string()] } else { authors } })));
        Ok(commits)
    }
}

/// `--author` patterns for one folder: the configured author plus the name
/// and email git itself stamps on new commits in that repo. A repo without
/// `user.email` commits as `name <user@host.local>`, so filtering by the
/// configured work email alone silently found nothing.
async fn author_patterns(folder: &GitFolder) -> Vec<String> {
    let mut patterns = Vec::new();
    if !folder.author.trim().is_empty() {
        patterns.push(folder.author.trim().to_string());
    }
    if let Ok(ident) = git(&folder.path, &["var", "GIT_AUTHOR_IDENT"]).await {
        if let Some((name, email)) = parse_ident(&ident) {
            for value in [email, name] {
                let pattern = escape_basic_regex(&value);
                if !value.is_empty() && !patterns.contains(&pattern) && !patterns.contains(&value) {
                    patterns.push(pattern);
                }
            }
        }
    }
    patterns
}

/// A rebase, amend or cherry-pick leaves the old commit reachable (a backup
/// branch, the remote's copy, a stash) next to the new one, and `--all` sees
/// both: same subject, same author time, different hash. Keep one per work
/// item, preferring the copy on the checked-out branch, then a remote one.
fn drop_rewritten_copies(commits: Vec<CommitInfo>, current_branch: &str) -> Vec<CommitInfo> {
    let rank = |c: &CommitInfo| {
        if c.branch == current_branch {
            0
        } else if c.branch.starts_with("origin/") {
            1
        } else {
            2
        }
    };
    let mut kept: Vec<CommitInfo> = Vec::new();
    for commit in commits {
        match kept.iter_mut().find(|k| k.date == commit.date && k.message == commit.message) {
            Some(existing) if rank(&commit) < rank(existing) => *existing = commit,
            Some(_) => {}
            None => kept.push(commit),
        }
    }
    kept
}

/// `Name <email> 1700000000 +0100` -> (name, email).
fn parse_ident(ident: &str) -> Option<(String, String)> {
    let open = ident.find('<')?;
    let close = ident[open..].find('>')? + open;
    Some((ident[..open].trim().to_string(), ident[open + 1..close].trim().to_string()))
}

/// `--author` takes a POSIX basic regex; identities are literal text.
fn escape_basic_regex(value: &str) -> String {
    value.chars().fold(String::new(), |mut out, c| {
        if matches!(c, '.' | '[' | ']' | '*' | '^' | '$' | '\\') {
            out.push('\\');
        }
        out.push(c);
        out
    })
}

/// One `git log` record: header fields, then one numstat line per touched path.
/// Malformed records are skipped so one odd line cannot break the rest.
fn parse_record(record: &str, label: &str) -> Option<CommitInfo> {
    let mut parts = record.split(FIELD_SEPARATOR);
    let (hash, date, message, body, source) = (parts.next()?.trim(), parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    if hash.is_empty() || date.is_empty() {
        return None;
    }
    let (files, additions, deletions) = parse_numstat(parts.next().unwrap_or(""));
    let branch = source.trim().trim_start_matches("refs/heads/").trim_start_matches("refs/remotes/").to_string();
    Some(CommitInfo {
        hash: hash.into(),
        date: date.into(),
        message: message.into(),
        repo_label: label.into(),
        body: body.trim().into(),
        branch,
        files,
        additions,
        deletions,
    })
}

#[async_trait]
impl CommitSource for GitService {
    /// Commits authored on any of the given ISO dates, across all folders.
    /// Each folder has its own author filter; `includeAllAuthors` folders
    /// return everyone's commits.
    async fn get_commits(&self, folder_paths: &[String], dates: &[String]) -> AppResult<Vec<CommitInfo>> {
        if folder_paths.is_empty() || dates.is_empty() {
            return Ok(Vec::new());
        }
        let wanted: BTreeSet<String> = dates.iter().cloned().collect();
        let since = format!("{}T00:00:00", wanted.first().unwrap());
        let until = format!("{}T23:59:59", wanted.last().unwrap());
        let configured: HashMap<String, GitFolder> = (self.folders)().into_iter().map(|f| (f.path.clone(), f)).collect();

        let mut all = Vec::new();
        // One repository at a time: git calls are short and this keeps the
        // first failure the reported one, like Promise.all.
        for path in folder_paths {
            let folder = configured.get(path).cloned().unwrap_or_else(|| GitFolder {
                path: path.clone(),
                label: folder_label(path),
                author: String::new(),
                include_all_authors: false,
            });
            all.extend(self.repo_commits(folder, &since, &until).await?);
        }
        all.retain(|c| wanted.contains(c.date.get(..10).unwrap_or("")));
        all.sort_by(|a, b| a.date.cmp(&b.date));
        Ok(all)
    }

    /// Best effort per repo: a folder git cannot read simply contributes nothing.
    async fn get_working_changes(&self, folder_paths: &[String]) -> Vec<WorkingChanges> {
        let configured: HashMap<String, GitFolder> = (self.folders)().into_iter().map(|f| (f.path.clone(), f)).collect();
        let mut out = Vec::new();
        for path in folder_paths {
            // Staged and unstaged together; fails on a repo without commits.
            let Ok(diff) = git(path, &["diff", "HEAD", "--numstat"]).await else { continue };
            let (files, additions, deletions) = parse_numstat(&diff);
            let untracked: Vec<String> = git(path, &["ls-files", "--others", "--exclude-standard"])
                .await
                .unwrap_or_default()
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(String::from)
                .collect();
            if files.is_empty() && untracked.is_empty() {
                continue;
            }
            let branch = git(path, &["rev-parse", "--abbrev-ref", "HEAD"]).await.map(|b| b.trim().to_string()).unwrap_or_default();
            let label = configured.get(path).map(|f| f.label.clone()).filter(|l| !l.is_empty()).unwrap_or_else(|| folder_label(path));
            out.push(WorkingChanges { repo_label: label, branch, files, additions, deletions, untracked });
        }
        out
    }
    async fn branch_started(&self, folder_path: &str, branch: &str) -> Option<String> {
        if is_mainline(branch) || branch.starts_with('-') || branch.starts_with("refs/tags/") {
            return None;
        }
        let mut base = None;
        for candidate in ["origin/HEAD", "origin/main", "origin/master", "origin/develop", "main", "master", "develop"] {
            if candidate != branch && git(folder_path, &["rev-parse", "--verify", "--quiet", candidate]).await.is_ok() {
                base = Some(candidate);
                break;
            }
        }
        let range = format!("{}..{branch}", base?);
        let out = git(folder_path, &["log", "--reverse", "--format=%aI", &range]).await.ok()?;
        out.lines().next().and_then(|l| l.get(..10)).map(String::from)
    }

    async fn look(&self, folder_path: &str, look: &RepoLook) -> AppResult<String> {
        let folder = (self.folders)().into_iter().find(|f| f.path == folder_path).unwrap_or_else(|| GitFolder { path: folder_path.into(), ..Default::default() });
        let authors = match look {
            RepoLook::Log { everyone: false, .. } if !folder.include_all_authors => author_patterns(&folder).await,
            _ => Vec::new(),
        };
        let args = look_args(look, &authors).map_err(|why| AppError::new(ErrorCode::GitFailed, why))?;
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let out = match tokio::time::timeout(LOOK_TIMEOUT, git(folder_path, &args)).await {
            Err(_) => return Err(AppError::new(ErrorCode::GitFailed, "git took too long")),
            // grep exits with 1 when it finds nothing.
            Ok(Err(e)) if matches!(look, RepoLook::Grep { .. }) && e.details.as_deref().unwrap_or_default().is_empty() => String::new(),
            Ok(result) => result?,
        };
        Ok(match look {
            RepoLook::Files { text } => {
                let wanted = text.to_lowercase();
                out.lines().filter(|f| f.to_lowercase().contains(&wanted)).collect::<Vec<_>>().join("\n")
            }
            RepoLook::Read { .. } if out.contains('\0') => "(binary file)".into(),
            RepoLook::Read { line, .. } => out.lines().skip(line.saturating_sub(1)).collect::<Vec<_>>().join("\n"),
            _ => out,
        })
    }
}

async fn git(folder: &str, args: &[&str]) -> AppResult<String> {
    let mut command = tokio::process::Command::new("git");
    command.arg("-C").arg(folder).args(args).kill_on_drop(true);
    #[cfg(windows)]
    {
        // No console window flashing up for every git call.
        command.creation_flags(0x0800_0000);
    }
    let output = command
        .output()
        .await
        .map_err(|e| AppError::with_details(ErrorCode::GitFailed, format!("git failed in {folder}"), e.to_string()))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        if stderr.contains("not a git repository") {
            return Err(AppError::new(ErrorCode::GitNotARepo, format!("Not a git repository: {folder}")));
        }
        return Err(AppError::with_details(ErrorCode::GitFailed, format!("git failed in {folder}"), stderr));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewritten_copies_collapse_onto_the_current_branch() {
        let commit = |hash: &str, branch: &str| CommitInfo {
            hash: hash.into(),
            date: "2026-11-18T17:09:08+01:00".into(),
            message: "Limit AI".into(),
            branch: branch.into(),
            ..Default::default()
        };
        let kept = drop_rewritten_copies(vec![commit("old", "backup/before"), commit("new", "feature"), commit("other", "origin/feature")], "feature");
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].hash, "new");
    }

    /// A throwaway repository with one commit, removed when dropped.
    struct TestRepo(std::path::PathBuf);

    impl TestRepo {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("jal-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(dir.join("src")).unwrap();
            std::fs::write(dir.join("src/export.rs"), "fn a() {}\nfn export_csv() {}\n").unwrap();
            std::fs::write(dir.join(".env"), "TOKEN=hunter2\n").unwrap();
            let repo = Self(dir);
            repo.git(&["init", "-q", "-b", "feature/APP-1"]);
            repo.git(&["add", "-A"]);
            repo.git(&["commit", "-q", "-m", "Add [CSV] export"]);
            repo
        }

        fn git(&self, args: &[&str]) {
            let ident = ["-c", "user.name=Dev", "-c", "user.email=dev@x.y", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
            assert!(std::process::Command::new("git").arg("-C").arg(&self.0).args(ident).args(args).status().unwrap().success());
        }

        async fn look(&self, look: RepoLook) -> AppResult<String> {
            GitService::new(Arc::new(Vec::new)).look(self.0.to_str().unwrap(), &look).await
        }
    }

    impl Drop for TestRepo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn looks_answer_from_the_repository_without_its_secrets() {
        let repo = TestRepo::new("looks");
        let none = String::new;
        let log = RepoLook::Log { from: "2020-01-01".into(), to: "2099-01-01".into(), branch: none(), path: "src".into(), text: "[csv]".into(), everyone: true };
        let row = repo.look(log).await.unwrap();
        assert!(row.contains("Add [CSV] export") && row.contains("feature/APP-1"), "{row}");
        let hash = row.split(' ').next().unwrap().to_string();

        let shown = repo.look(RepoLook::Show { commit: hash, path: none() }).await.unwrap();
        assert!(shown.contains("+fn export_csv") && !shown.contains("hunter2"), "{shown}");
        assert_eq!(repo.look(RepoLook::Read { path: "src/export.rs".into(), line: 2 }).await.unwrap(), "fn export_csv() {}");
        assert!(repo.look(RepoLook::Read { path: ".env".into(), line: 1 }).await.is_err());
        assert_eq!(repo.look(RepoLook::Files { text: "EXPORT".into() }).await.unwrap(), "src/export.rs");
        assert!(repo.look(RepoLook::Grep { text: "export_csv".into(), path: none() }).await.unwrap().contains("src/export.rs:2:"));
        assert_eq!(repo.look(RepoLook::Grep { text: "hunter2".into(), path: none() }).await.unwrap(), "");

        std::fs::write(repo.0.join("src/export.rs"), "fn a() {}\nfn export_xlsx() {}\n").unwrap();
        std::fs::write(repo.0.join(".env"), "TOKEN=hunter3\n").unwrap();
        let diff = repo.look(RepoLook::Diff { path: none() }).await.unwrap();
        assert!(diff.contains("+fn export_xlsx") && !diff.contains("hunter3"), "{diff}");
    }

    #[tokio::test]
    async fn looks_cannot_smuggle_git_options() {
        let repo = TestRepo::new("options");
        let target = repo.0.join("pwned");
        let option = format!("--output={}", target.display());
        let log = |branch: &str, path: &str| RepoLook::Log { from: "2020-01-01".into(), to: "2099-01-01".into(), branch: branch.into(), path: path.into(), text: String::new(), everyone: true };
        assert!(repo.look(log(&option, "")).await.is_err());
        assert!(repo.look(RepoLook::Show { commit: option.clone(), path: String::new() }).await.is_err());
        for look in [
            log("", &option),
            RepoLook::Diff { path: option.clone() },
            RepoLook::Read { path: option.clone(), line: 1 },
            RepoLook::Read { path: "../../../etc/hosts".into(), line: 1 },
            RepoLook::Grep { text: "--open-files-in-pager=touch pwned".into(), path: option.clone() },
        ] {
            let out = repo.look(look).await.unwrap_or_default();
            assert_eq!(out, "");
        }
        assert!(!target.exists());
    }

    #[test]
    fn parses_identity() {
        let ident = "Paweł Pająk <papaj@host.local> 1700000000 +0100\n";
        assert_eq!(parse_ident(ident), Some(("Paweł Pająk".into(), "papaj@host.local".into())));
    }

    #[test]
    fn escapes_identity_for_author_regex() {
        assert_eq!(escape_basic_regex("a.b@c.local"), "a\\.b@c\\.local");
    }

    #[test]
    fn parses_record_with_body_branch_and_files() {
        let record = format!("abc{FIELD_SEPARATOR}2026-11-18T17:09:08+01:00{FIELD_SEPARATOR}Subject{FIELD_SEPARATOR}Line one\nLine two\n{FIELD_SEPARATOR}refs/heads/feature/FOP-1{FIELD_SEPARATOR}\n10\t2\tsrc/a.rs\n-\t-\tlogo.png\n\n");
        let commit = parse_record(&record, "repo").unwrap();
        assert_eq!(commit.message, "Subject");
        assert_eq!(commit.body, "Line one\nLine two");
        assert_eq!(commit.branch, "feature/FOP-1");
        assert_eq!(commit.files, vec!["src/a.rs", "logo.png"]);
        assert_eq!((commit.additions, commit.deletions), (10, 2));
        assert!(parse_record("\n", "repo").is_none());
    }
}
