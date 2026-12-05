# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

`astp` (`@fozy-labs/astp`) is a Node ≥ 22 CLI that installs, updates, checks and deletes bundles of agent files (skills, agents, rules) for Claude Code. The repo holds both the CLI (`src/`) and the bundles it ships (`templates/`).

## Commands

- `npm run check:all` - everything CI checks, plus the marketplace staleness check
- `npm test` - type-checks tests (`tsconfig.test.json`), then `vitest run`
- `npx vitest run src/core/__tests__/manifest.test.ts` - one file; add `-t "<name>"` for one test
- `npm run ts-check` / `npm run lint` / `npm run format:check` - checks one by one
- `npm run build` - `tsc` + `tsc-alias` into `dist/` (rewrites the `@/` alias)
- `npm run generate:skills` - rewrite `.claude-plugin/marketplace.json` after any `templates/manifest.json` change

## Map

- `src/` - CLI source; `@/*` aliases `src/*`
  - `cli.ts` - commander entry, parses `--platform` / `--target`; no subcommand → wizard
  - `commands/` - one `execute*` per command: install, update, sync, check, delete, list, proxy
    - `sources.ts` - open each `--source` / lock source once per command, merge reports
  - `core/` - no UI; everything goes through `core/index.ts`
    - `manifest.ts` - validate `templates/manifest.json`, including no two units on the same or nested paths
    - `source.ts` - parse a `--source` / lock source, format it for `astp.lock`
    - `git.ts` - resolve a Git source to the exact commit recorded in `astp.lock`
    - `fetcher.ts` - download a bundle dir into a temp dir
    - `installer.ts` - write an agent/rule file or a whole skill dir under the install root, path-traversal guard
    - `path-safety.ts` - shared path guards
    - `units.ts` - group manifest items: one unit per skill dir, one per other file
    - `unit-descriptions.ts` - read a downloaded unit's `description` for prompts and `list`
    - `skill-tree.ts` - skill dir hash over all its files
    - `frontmatter.ts` - read / strip legacy `astp-*` fields, `description`, content hash
    - `lock.ts` - read, validate and atomically write `astp.lock`
    - `sync.ts` - bring one bundle to a selection: remove, install, record
    - `version.ts` - installed state from the lock plus legacy units, compare with manifest
    - `proxy.ts` - state, manifest and per-bundle sync of an `astp proxy` source
  - `types/` - `Manifest`, `Bundle`, `Platform`
    - `platform.ts` - bundle ↔ platform filter
    - `resolve-target.ts` - platform × project/user → root dir (`.claude`, `$CLAUDE_CONFIG_DIR` or `~/.claude`)
  - `ui/` - `@clack/prompts` wizard and prompts; `format.ts` - unit counts and printed retry commands
- `templates/` - shipped bundles; author guide in [templates/README.md](templates/README.md)
  - `manifest.json` - source of truth: bundles, versions, platforms, `source` → `target` items
  - `<bundle>/` - astp, fozy-labs, docs, thinking, ponytail, agreement, web
- `scripts/` - marketplace generator (run by Node type stripping, own `tsconfig.json`)
- `tests/`
  - `e2e/` - command flows with `fetchManifest` / `downloadBundle` mocked, no network, plus a real-CLI no-terminal test
  - `scripts/` - marketplace generator tests
- `docs/CHANGELOG.md` - CLI release notes, Keep a Changelog
- `.claude-plugin/marketplace.json` - generated for `npx skills`; never edit by hand

## Architecture

```mermaid
flowchart LR
    cli[cli.ts / wizard] --> cmd[commands/*]
    cmd --> mf["manifest.ts"]
    cmd --> dl["fetcher.ts<br/>giget templates/&lt;bundle&gt;"]
    dl --> inst["installer.ts + frontmatter.ts"]
    inst --> root["platform root<br/>.claude · ~/…"]
    root --> ver["version.ts<br/>read astp.lock"]
    ver --> cmd
```

- By default the CLI reads templates from the `templates/v<N>` branch for the newest supported manifest schema major: a `templates/` change reaches users when that branch advances, not on npm release.
- `astp.lock` in the install root is the whole install state: `kind`, `version`, `hash` per unit (a skill's hash covers every file in its dir), `declined` per bundle. `install` and `update` skip modified or foreign units unless `--force`.
- Units installed with `<astp-block>` blocks before 0.6.0 keep `blocks`/`declinedBlocks`/`keptBlocks` in the lock as an opaque marker: unverifiable, so treated as modified, and `sync` skips them even with `--force`. Never parse or create these fields.
- Installed files are byte-identical to templates; `astp-*` fields mark only legacy installs.
- A manifest item's default `target` is its `source` minus the bundle prefix; optional `targets` overrides select the effective path per platform, and downloads lay files out by it.
- Watch that changes to shipped templates come with a version bump for their bundle in `manifest.json`: one bump per release over the published version, not one per change on `develop`.
- Claude Code is the only supported platform. A new platform needs `Platform`, `ALL_PLATFORMS` (`types/`), `PLATFORM_ROOTS` (`resolve-target.ts`) and UI labels (`ui/prompts.ts`).

Commits follow Conventional Commits with scopes such as `templates`, `fozy-labs`, `markdown-craft`, `claude-code`; releases are `chore(release): vX.Y.Z` plus a `v*` tag.
Consumer-visible CLI changes get an entry under `## [Unreleased]` in `docs/CHANGELOG.md`, template changes never do; the release commit turns that heading into the version.
