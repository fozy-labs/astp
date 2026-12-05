# Template Author Guide

This directory contains the canonical template files for the `astp` CLI tool. Templates are organized into **bundles** — named, versioned collections of skills, agents and rules.

## Directory Structure

```
templates/
├── manifest.json    ← source of truth
├── README.md        ← this guide
└── <bundle>/        ← astp, fozy-labs, docs, thinking, ponytail, agreement
    └── <category>/  ← skills, agents or rules
```

A bundle mirrors the install root: `fozy-labs/skills/fozy-labs-di/SKILL.md` installs to `<install-root>/skills/fozy-labs-di/SKILL.md`. Agent and rule items can override the path per platform with `targets`.

## Skill Scope

- A skill governs only its domain's steps. Request handling, default decisions such as naming, and executing the task itself stay with the base flow (`working-agreement`, `communication`).
- Do not restate or override the base flow unless that override is the skill's explicit purpose. Reference other skills or bundles conditionally (`when installed`) and provide a fallback: bundles and units install separately.

## Manifest Schema

`manifest.json` defines the bundles and their contents; it is the contract between the CLI and the template repository.

### Top-level fields

| Field | Type | Description |
|-------|------|-------------|
| `schemaVersion` | `number \| string` | Schema version (positive integer `N` or `"major.minor"` string, e.g. `1` or `"1.1"`). A newer minor version on a supported major version warns to update `astp`; an unsupported major version fails. |
| `repository` | `string` | Source repository in `owner/repo` format. |
| `bundles` | `Record<string, Bundle>` | Available bundles, keyed by bundle name. |

### Bundle fields

| Field | Type | Description |
|-------|------|-------------|
| `name` | `string` | Bundle identifier (matches the key in `bundles`). |
| `version` | `string` | Semver version string (e.g., `"1.0.0"`). |
| `description` | `string` | Human-readable description for display in prompts. |
| `use-when` | `string` *(optional)* | Non-empty guidance on when to install or use the bundle; shown in `astp list`, omitted from interactive prompts. |
| `default` | `boolean` | Whether this bundle is pre-selected by default in the interactive wizard. |
| `platforms` | `PlatformFilter[]` *(optional)* | Coding agents this bundle supports: `"claude-code"` is the only value. Defaults to all platforms when omitted. |
| `items` | `TemplateItem[]` | Files included in this bundle. Use `[]` for a refs-only bundle. |
| `refs` | `BundleRef[]` *(optional)* | External skill directories downloaded without vendoring their files. |

### BundleRef fields

| Field | Type | Description |
|-------|------|-------------|
| `source` | `string` | Giget source of the external skill directory, e.g. `gh:owner/repo/skills/name#ref`. Pin shipped refs to a commit and bump the bundle version when updating the pin. For a local manifest, a local path inside the manifest directory also works. |
| `target` | `string` | Install directory in the form `skills/<name>`. |
| `optional`, `labels`, `platforms` | Same as `TemplateItem` *(optional)* | Unit selection and platform metadata for the whole referenced skill. |

A referenced directory must contain `SKILL.md`. Astp installs every regular file in it as one skill unit; refs cannot overlap regular items or other refs. Referenced skills are not published in `.claude-plugin/marketplace.json`, which points only to committed files.

### Platform values

| Value | Project root | User root |
|-------|--------------|-----------|
| `claude-code` | `./.claude/` | `$CLAUDE_CONFIG_DIR`, else `~/.claude/` |

The same `target` path lands under the platform's own root, so write bundle items as if they live directly under `skills/<name>/SKILL.md`, `agents/...`, etc. Agent and rule items can override that path for a platform with `targets`.

A platform filter is a platform value or its negation, such as `"claude-code"` or `"!claude-code"`. Positive entries form an allowlist; negated entries exclude a platform. With negations only, every platform except the excluded ones is supported.

### TemplateItem fields

| Field | Type | Description |
|-------|------|-------------|
| `source` | `string` | Path relative to `templates/` (e.g., `fozy-labs/skills/fozy-labs-di/SKILL.md`). |
| `target` | `string` | Default path relative to install root (e.g., `skills/fozy-labs-di/SKILL.md`). |
| `targets` | `Partial<Record<Platform, string>>` *(optional)* | Per-platform overrides of `target` for agent/rule file items. Requires manifest schema 3; for example, `{ "claude-code": "AGENTS.md" }`. |
| `category` | `string` | Category: `agent`, `skill`, or `rule`. |
| `optional` | `boolean` *(optional)* | Unchecked by default on `install` and `update`. For a skill, set on its `SKILL.md` item only. |
| `labels` | `string[]` *(optional)* | Distinct `[a-z][a-z0-9_-]*` tags (e.g. `["experimental"]`, `["deprecated"]`) shown in prompts and `astp list`. For a skill, set on its `SKILL.md` item only. |
| `platforms` | `PlatformFilter[]` *(optional)* | Platforms this unit supports, including `"!<name>"` exclusions. For a skill, set on its `SKILL.md` item only; the filter covers the whole directory. |

### Path conventions

- `source` paths follow the pattern `<bundleName>/<category>/<filename>`.
- The default `target` equals `source` with the bundle name prefix stripped. `targets` changes only the install path, not the canonical source.
- On each platform, unit targets cannot coincide or nest, even across bundles. A skill owns its entire directory.
- Bundle names and every `/`-separated target segment must be valid file names on Windows, macOS and Linux: at most 255 UTF-8 bytes, no `\ : * ? " < > |`, control or bidi characters, no trailing dot or space, no reserved device names (`con`, `nul`, `com1`…) or short names like `NAME~1`. No two bundle names, and no two effective targets or folders in a bundle for one platform, may differ only in letter case or Unicode normalization. A target may not end in an OS clutter file name (`.DS_Store`, `Thumbs.db`, `desktop.ini`); astp ignores such files inside skills.

## Add a Bundle or File

1. Put files under `templates/<bundle>/<category>/`.
2. Register each item in `manifest.json` with `source`, `target` and `category`. A new bundle also needs `name`, `version` (`"1.0.0"`), `description`, `default`, `platforms` and `items`.
3. Adding a file to an existing bundle bumps its minor version; see [Versioning](#versioning).

## Versioning

Bundle versions follow semver:

- **Major**: Breaking changes — files renamed/removed, directory structure changes.
- **Minor**: New files added to the bundle.
- **Patch**: Content fixes to existing files.

## Install State

Files are installed byte-for-byte from template sources. A skill directory is one unit: its hash covers every file in it, and install, update and delete handle it as a whole. Install state is recorded in `astp.lock` at the target root.
