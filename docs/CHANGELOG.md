# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- [`/settup-git`](../templates/agreement/skills/settup-git/SKILL.md) sets up Git and Git-host work in the project's own instructions — host CLI, branches, checks, issues and PRs/MRs, worktrees — and the guard for destructive git commands. `/git isolation --native` uses the harness's worktree tools; `/git commit --new` and `push --new` commit on a new branch.
- [`/settup-working-agreement`](../templates/agreement/skills/settup-working-agreement/SKILL.md) writes the working agreement into the project's own instructions, so it no longer depends on astp blocks or Claude Code rules.
- [`/settup-release`](../templates/agreement/skills/settup-release/SKILL.md) writes the project's own release skills, `/release` or one per product or package: an exact release procedure or a checklist.

### Removed

- **Breaking:** `agreement` no longer ships the optional `brainstorming` skill.
- **Breaking:** `agreement` no longer ships the `tracker` skill, `/git guard` or the `/git` project overrides block; `/settup-git` migrates a filled `tracker` skill.
- **Breaking:** `agreement` no longer ships the `working-agreement` rule; `astp update` deletes an unedited `rules/working-agreement.md`. Run `/settup-working-agreement` to restore the agreement.
- **Breaking:** `agreement` no longer ships the optional `/release` fill-in skill; `astp update` deletes an unfilled copy and leaves a filled one in place as the project's own skill.
- **Breaking:** the `astp` skill no longer has `/astp fill` for `<SETUP_REQUIRED>` and `<FILL_INSTRUCTION>` blocks.

## [0.5.1] - 2026-11-15

### Added

- [`astp sync`](../README.md#sync) restores locked units and block selections without changing `astp.lock`; schema 2 records exact Git commits for bundle sources and external refs, reused by `install` and `sync` and advanced by `update`. Run `update` once to migrate older Git locks.
- [`astp proxy`](../README.md#proxy) creates an editable template source in `./templates`, with independent versions, local-edit protection, lazy remote refs, materialized local refs, and downstream install from the generated manifest.
- Bundle `refs` install external skill directories without vendoring them, and optional refs download only when selected; the first is `web`, which installs Google Chrome's `modern-web-guidance` skill.
- Nested `<astp-block>` blocks with independent selection, updates and local-edit protection; selecting a child selects its ancestors.
- Skill, agent and rule descriptions from frontmatter in install and update selection prompts.
- `platforms` filters on bundle items and `<astp-block>` tags, including `!<name>` exclusions; bundle filters now support exclusions too.
- [`targets`](../templates/README.md#templateitem-fields) on agent and rule manifest items overrides the install path per platform without duplicating the source. The shipped manifest now uses schema `3.1`; older CLIs must be updated before fetching it.
- Install can adopt an existing block file, preserving consumer text and declining conflicting regions instead of rejecting the whole file.
- The optional `agreement` skill [`/release`](../templates/agreement/skills/release/SKILL.md) captures either an exact release procedure or a checklist of release considerations during astp setup.

### Changed

- The default template source is the `templates/v<N>` branch for the newest manifest schema major supported by the CLI. Explicit `--source` values and sources recorded in `astp.lock` are used unchanged.

### Removed

- **Breaking:** the `kimi-code` platform and its `.kimi-code/` install root; Claude Code is the only supported platform.

## [0.5.0] - 2026-10-19

### Added

- [`description` attribute](../templates/README.md#blocks) on `<astp-block>` tags, shown in block selection prompts and `astp list`.
- [`optional` and `labels`](../templates/README.md#templateitem-fields) on bundle units and [`labels` attribute](../templates/README.md#blocks) on `<astp-block>` tags: optional units start unchecked on `install` and `update`, and labels show in selection prompts and `astp list`.
- [`use-when`](../templates/README.md#bundle-fields) on bundles and [`use-when` attribute](../templates/README.md#blocks) on `<astp-block>` tags, shown in `astp list` and omitted from interactive prompts.
- [`schemaVersion`](../templates/README.md#top-level-fields) `"major.minor"` manifest versions: a newer minor version warns and suggests `npm install -g @fozy-labs/astp`, and an unsupported major version fails with the same update command.

## [0.4.0] - 2026-10-12

Upgrading from 0.3.x: [migration steps](../README.md#upgrading-from-03x).

### Added

- Selective install: pick bundles, skills, agents, rules and their `<astp-block>` blocks in one
  tree prompt, or with `install --skill` / `--block` and `delete --skill`.
- `astp list`, with `--json` for scripts.
- `--source` reads bundles from another manifest; `astp.lock` keeps each bundle's source for
  `update` and `check`.
- `astp --help` describes every command and flag.
- The `astp` bundle (a skill for running the CLI from an agent) and the `agreement` bundle (a
  working-agreement rule).

### Changed

- **Breaking:** install state moves from `astp-*` frontmatter to `astp.lock` in the install root;
  0.3.x cannot manage migrated installs.
- **Breaking:** a skill is managed as a whole directory, including its references and assets.
- The license is MIT instead of GPL-3.0-or-later, for the CLI and the bundles in `templates/`.

### Removed

- **Breaking:** the VS Code Copilot platform (`--platform vscode`) and its `base` and `rdpi`
  bundles; Claude Code is the only platform.

### Fixed

- `install` overwrote locally modified files and files astp did not install. Now it skips them
  unless `--force`.
- `update` left files dropped from a bundle on disk. Now it removes them; modified ones stay on
  disk, out of `astp.lock`, unless `--force`.
- Without a terminal, a command missing arguments waited for a prompt forever. Now it fails with
  an error naming what to pass.

[Unreleased]: https://github.com/fozy-labs/astp/compare/v0.5.1...HEAD
[0.5.1]: https://github.com/fozy-labs/astp/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/fozy-labs/astp/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/fozy-labs/astp/compare/v0.3.1...v0.4.0
