---
name: release
description: How to release Jira Auto Logger - version bumping, tagging, the GitHub Actions release workflow, Tauri bundles and update signing, and CI troubleshooting. Use this whenever the user asks to release, publish, ship a version, build installers, check why CI failed, or modify the GitHub workflow.
---

# Releasing and CI

## Releasing a version

Releases are **automatic**: every push to `main` publishes one. There is no
manual tag step - just merge to `main`.

The `Release` workflow (`.github/workflows/release.yml`) runs a `version` job
that computes the next version, `create-release` (notes from `CHANGELOG.md`, see
below), then a 3-OS `build` matrix where `tauri-apps/tauri-action` builds and
uploads to that release:
- Windows: NSIS installer `*-setup.exe` (+ `.sig`)
- macOS: `.dmg` and `.app.tar.gz` (+ `.sig`)
- Linux: `.AppImage` (+ `.sig`)
- `latest.json` - merged across platforms; the feed the in-app updater
  (`tauri-plugin-updater`, `src-tauri/src/updates.rs`) reads.

Updater artifacts are signed with `TAURI_SIGNING_PRIVATE_KEY` (+
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, empty) from the repo secrets; the matching
public key is `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. Losing
the private key means installed apps can no longer verify updates - it is kept
outside the repo (`~/.tauri/jira-auto-logger.key` on the maintainer's machine).

Afterwards `electron-update-feed` writes `latest.yml` / `latest-linux.yml`
(`.github/scripts/electron-update-feed.js`) pointing at the Tauri installers, so
installed **Electron** builds update themselves into the Tauri app. The NSIS
hook `src-tauri/windows/installer-hooks.nsh` then uninstalls the old Electron
copy; settings stay, both builds share the userData folder.

Repo: `doctorspider42/jira-auto-logger`. Inspect runs with
`gh run list --repo doctorspider42/jira-auto-logger` / `gh run view <id>`.

## Release notes (`CHANGELOG.md`) — do this for every user-facing change

The app has an in-app **"What's new" / version history** view (Settings →
Updates, and the update banner) that fetches the GitHub releases and shows
their descriptions. Those descriptions come from `CHANGELOG.md`, so the notes
must be **user-facing**, not a commit dump.

Because **every push to `main` publishes a release**, the CHANGELOG entry has to
land *in the same push* as the change. Whenever a change is something a user
would notice (a feature, a visible fix, a behaviour change), add a section to
the top of `CHANGELOG.md` before merging:

1. Determine the version this push will publish. It is the latest published
   release patch-bumped (`gh release list --limit 1` → e.g. `v0.1.12` →
   `0.1.13`), unless `package.json`'s version is higher (a deliberate
   minor/major jump), in which case use that. This is exactly what
   `next-version.js` computes.
2. Add `## <version> — <YYYY-MM-DD>` at the top of `CHANGELOG.md` with short
   bullet points written for users (what changed and why it matters), not
   commit messages. Group related commits into one bullet.
3. If you are batching several merges before they land, keep appending bullets
   under the same upcoming-version heading; rename it if the computed version
   shifts (e.g. someone else released in between).

**A stale heading fails the check instead of being ignored.**
`.github/scripts/check-changelog.js` compares the heading a change adds against
the version that would be published, and fails with the name to rename it to.
It runs in two places:

- **On every PR against `main`** (`.github/workflows/pr.yml`), diffing the whole
  branch against its base. The version here is a prediction - the latest release
  patch-bumped, assuming this PR merges next - so if another PR releases first,
  re-run the check to get the new number.
- **On push to `main`**, in the `create-release` job, before anything is
  published. Same script, diffing `HEAD~1..HEAD`.

Two kinds of change skip the check: one that adds no heading at all (internal
changes still fall back to auto-generated notes as intended), and one that only
renumbers an *older* heading - no new body text in the diff and the newest
section left alone. Renumbering the newest section counts as an entry for this
release and must match, because a fix-up that renumbers a stale entry is exactly
the change that can go stale a second time.

This exists because the failure used to be silent, and it bit three feature
releases in a row: the Y2K section was written as `## 0.1.15` but shipped as
v0.1.17, telemetry as `## 0.1.18` but shipped as v0.1.19, and the iteo themes as
`## 0.1.19` but shipped as v0.1.20. Each time the curated text was dropped and
the release went out with a commit dump, unnoticed until it surfaced in the
in-app "What's new". Those three headings have since been renamed to match their
tags, so "latest section + 1" is a trustworthy guess again - but derive the
number from `gh release list`, which is what CI actually uses.

The protest theme (#24) then hit it from the other side: the check caught the
stale `## 0.1.26` heading, but only after the merge, so `main` sat on a red
release with the branch already gone. That is why the check now runs on the PR.

The `create-release` job runs `.github/scripts/release-notes.js <version>`,
which extracts the matching `## <version>` section and uses it as the release
body. **Purely internal pushes** (refactors, CI, docs) need no entry — with no
matching section the workflow falls back to GitHub's auto-generated commit
notes, which is fine for releases users don't need to read about.

## Versioning

`.github/scripts/next-version.js` computes the version: **latest published
release, patch-bumped** (0.1.4 → 0.1.5). `package.json` is *not* committed back
- it is only the "floor". The built app still reports the correct version
because CI runs `npm version <computed>` on the runner before building, and
`tauri.conf.json` takes its version from `../package.json`.

To jump a **minor/major**, bump `"version"` in `package.json` above the latest
release (e.g. to `0.2.0`) and push - the script honours it because it exceeds
the latest release, and patch-bumping resumes from there. With no releases yet,
the first release uses `package.json`'s version as-is.

`concurrency: group: release` serializes runs so two quick pushes don't compute
the same version. `workflow_dispatch` behaves the same as a push (publishes).

## Facts about the build

- **macOS is Developer ID signed and notarized**; Windows and Linux are **not code-signed** (SmartScreen warns). The updater signature above only proves an update came from us; it is not OS code signing.
  - The Apple secrets are the same as Entangled Desktop's, under the same names: `APPLE_DEVELOPER_ID_P12_BASE64`, `APPLE_DEVELOPER_ID_P12_PASSWORD`, `APPLE_TEAM_ID`, `APPLE_API_KEY_P8_BASE64`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`. The macOS job fails if any is missing rather than shipping an unsigned DMG.
  - The workflow maps them onto Tauri's own variables (`APPLE_CERTIFICATE`, `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_PATH`), so `tauri-action` signs the app with the hardened runtime, notarizes and staples it. A follow-up step notarizes and staples the DMG itself and re-uploads it over tauri-action's copy. A rejected submission leaves Apple's log in the `macos-notarization` run artifact.
  - The DMG window artwork is `build/dmg-background.svg`; `npm run dmg-background` (macOS + Chrome) renders it to `src-tauri/macos/dmg-background.tiff`. Window size and icon positions are in `bundle.macOS.dmg` in `tauri.conf.json` and must match the SVG.
- Packaging config lives in `src-tauri/tauri.conf.json` (identifier `com.doctorspider42.jira-auto-logger`, bundle targets, updater). macOS self-updates like the others now that it is signed: the `app` target produces the `.app.tar.gz` updater bundle behind the `darwin-*` entries in `latest.json` (before 1.0.3 the targets had only `dmg`, so no macOS update ever reached the feed).
- Linux builds run on `ubuntu-22.04` and need `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`.
- `npm ci` in CI retries twice with pauses - hosted runners occasionally throw `ECONNRESET` from the npm registry. A single red job that died in `npm ci` within seconds is almost certainly that flake: `gh run rerun <id> --failed` first, investigate only if it fails repeatedly.
- A job that fails with "The job was not acquired by Runner" never got a machine, usually because no macOS arm64 runner was free. Our code is not the cause. `gh run rerun <id> --failed` fixes it, and the release stays a draft until every build passes.
- Typecheck and `cargo test` run in CI before the build; a failure stops the release on all three platforms.
- `origin` is the HTTPS remote, authenticated through the `gh` token. The token carries the `workflow` scope, so changes under `.github/workflows/` push like any other commit. SSH to GitHub is not set up on the maintainer's Mac (`Permission denied (publickey)`). If a workflow push is rejected for a missing scope, run `gh auth refresh -s workflow`.

## Local installers

`npm run build` builds the installer for the OS you are on into
`src-tauri/target/release/bundle/`. Without `TAURI_SIGNING_PRIVATE_KEY` set the
build still produces installers but fails at signing the updater artifacts;
`npx tauri build --no-bundle` skips both. `out/` and `src-tauri/target/` are
gitignored.
