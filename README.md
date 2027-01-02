# lgtmaybe

**English** | [Русский](README.ru.md) | [Changelog](CHANGELOG.md)

A local desktop app for reviewing Git changes — built primarily for reviewing AI agent output. Cuts visual noise, highlights syntax-level changes, preserves review progress across iterations, supports multiple projects in tabs, and displays review summary and stages passed from your coding agent.

Built with **Tauri 2** (Rust + Vue 3 + TypeScript). Code and review sessions stay local; repositories open in read-only mode (no `stage`, `discard`, or `commit`).

## Screenshots

### Split view, Agent Overview panel, and multi-project tabs (dark theme)

![Split view with Agent Overview panel and multi-project tabs, dark theme](docs/screenshots/review-split-dark.png)

### Viewing a commit in Unified mode (light theme)

![Viewing a commit in Unified mode, light theme](docs/screenshots/review-unified-light.png)

### Comparing a commit range `base..head`

![Comparing a commit range in Split view](docs/screenshots/review-compare-dark.png)

### Markdown preview with diff highlights (`Before / After`)

![Markdown preview with diff highlights in Before / After mode](docs/screenshots/review-markdown-preview.png)

## Features

- **Git comparison sources and multi-project tabs:**
  - `Uncommitted` — uncommitted working tree changes (staged, unstaged, and untracked).
  - `Commit` — inspect individual commits from local history.
  - `Compare` — compare two refs (`base..head` or `base...head` from merge-base: branches, tags, commits) and browse the commits in that range.
  - Work with multiple repositories side by side in tabs inside one window (`⌘T`, `⌘W`, `⌘1–⌘9`); launching `lgtmaybe` from the CLI or an agent while the app is open adds or updates a background tab with an update indicator without interrupting your active review.
  - Switch between recent repositories and `git worktree`, with automatic diff refresh when files change (live reload).
- **Structural and line-based diffs:**
  - Built-in Tree-sitter AST engine [`omnidiff`](https://crates.io/crates/omnidiff): fine-grained highlighting of changed syntax nodes and jumpable markers for moved functions and blocks within and across files.
  - Line-based mode with word-level highlighting and automatic fallback for unsupported languages.
  - `Unified` and `Split` view modes, word wrap, expandable hidden context, and syntax highlighting (Shiki).
  - Noise filters: hide whitespace/formatting and collapse import blocks.
  - Rename detection (`git -M`), collapsed mode for large/minified files, and metadata cards for binary files.
- **Mechanical edit classification and auto-accept:**
  - Automatic badges and compact summaries for: pure file rename, formatting only, imports only, comments only, types only, symbol rename, and identifier replace.
  - Global auto-accept rules by glob pattern, mechanical edit kind, and max changed lines — matching files are automatically marked reviewed in the file tree and collapsed in the diff feed.
- **Persistent review progress across iterations:**
  - Marking a file as "Reviewed" saves a snapshot of its version. After new edits, unchanged files stay reviewed, while modified ones get an `Updated` badge and a "Since review" toggle.
  - Review state and review context (summary and stages) are stored locally per repository and comparison target.
- **Image and Markdown previews:**
  - Image comparison (PNG, JPEG, WebP, GIF, SVG, etc.) in `Side-by-side` and `Overlay` (onion skin) modes showing resolution, format, and size change.
  - Rendered Markdown preview (`After` and `Before / After`) with inline diff highlights, Shiki syntax highlighting and copy buttons for code blocks, and GitHub-style alerts. The selected preview mode persists across Markdown files and defaults to match `Unified` / `Split`.
- **Agent review context and quick line references:**
  - Accepts a `--context <file.json>` payload from an AI coding agent (via the bundled [skills/lgtmaybe/SKILL.md](skills/lgtmaybe/SKILL.md) skill) with a Markdown summary and staged file breakdown, automatically opening the Overview panel for that session.
  - Filter the file tree by stage, mark whole stages as reviewed with automatic advance to the next stage, and keep the right panel state per window.
  - Click any line number to copy `path:line`, or select lines to copy `path:start-end` (with or without the code snippet) directly into your agent chat.
- **Navigation and environment:**
  - File tree with single-child folder compaction, quick search for files and changed symbols (`/` or `⌘P`), and diff text search (`⌘F`).
  - Open a file at the target line in an external editor (Cursor, VS Code, Zed, WebStorm, or a custom command).
  - Built-in light and dark themes (with system theme support), configurable code font, and UI scale (`75%–200%`).

## Installation (macOS)

Prebuilt binaries (universal `.dmg` for Apple Silicon and Intel) are published on [GitHub Releases](https://github.com/ymatuhin/lgtmaybe/releases/latest).

1. Download the `.dmg` from the latest release, open it, and drag `lgtmaybe.app` into **Applications**.
2. Builds are not yet signed with an Apple Developer certificate, so macOS Gatekeeper may block the app on first launch. Remove the quarantine attribute in the terminal:
   ```bash
   xattr -cr /Applications/lgtmaybe.app
   ```
3. Open `lgtmaybe` as usual.

## Launching from the terminal (CLI)

```bash
lgtmaybe [path] [ref] [--context <file.json>]
```

- `path` — path to the repository (defaults to the current directory).
- `ref` — optional comparison target (branch, commit, or `base..head` range).
- `--context` — optional JSON file with `summary` (Markdown) and `stages` (grouped review files) opened in the Overview panel.

You can install the `lgtmaybe` command to `~/.local/bin/lgtmaybe` from the app settings (`⌘,` → Files & CLI tab) or use the [bin/lgtmaybe](bin/lgtmaybe) script directly. If `lgtmaybe` is already running, a new CLI invocation opens the repository in a background tab (or updates its existing tab with an update dot) so it does not interrupt your current review. To let coding agents (Claude Code, Codex, Antigravity, OpenCode) open `lgtmaybe` with a summary and stages automatically, link [skills/lgtmaybe](skills/lgtmaybe/SKILL.md) into your skills directory.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `j` / `↓` | Next file |
| `k` / `↑` | Previous file |
| `]` / `[` | Next / previous hunk |
| `n` | Next unreviewed file |
| `v` | Toggle Reviewed and jump to next file |
| `c` | Copy path to current file or selected lines |
| `s` | Toggle Unified / Split view |
| `⌘T` (`Ctrl+T`) | New tab |
| `⌘W` (`Ctrl+W`) | Close current tab |
| `⌘1`–`⌘9` (`Ctrl+1`–`9`) | Switch to tab by position |
| `⌘⇧[` / `⌘⇧]` or `Ctrl+Tab` | Previous / next tab |
| `/` or `⌘P` (`Ctrl+P`) | Quick jump to file or symbol |
| `⌘F` (`Ctrl+F`) | Search diff text |
| `⌘,` (`Ctrl+,`) | Open settings |
| `⌘+` / `⌘−` / `⌘0` | UI scale (zoom in / out / 100%) |
| `?` | Keyboard shortcuts help |

## Building from source

### Prerequisites

- Node.js and `pnpm`
- Rust `1.92+` (edition 2024)
- [Tauri 2](https://v2.tauri.app/start/prerequisites/) system prerequisites (Xcode Command Line Tools on macOS)

### Commands

```bash
# Install frontend dependencies
pnpm install

# Run in development mode
pnpm tauri dev

# Build release bundle (.app / .dmg on macOS)
pnpm tauri build
```

On macOS, the release bundle is created at `src-tauri/target/release/bundle/macos/lgtmaybe.app`.

### Checks and tests

```bash
pnpm typecheck
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
```

### Releasing

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (enforced by `.githooks/commit-msg`; see [AGENTS.md](AGENTS.md)).

1. Bump the version in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml` (and update `src-tauri/Cargo.lock` via `cargo check --manifest-path src-tauri/Cargo.toml`).
2. Run `pnpm changelog:release` to update [CHANGELOG.md](CHANGELOG.md) for the new version.
3. Commit the changes as `chore(release): vX.Y.Z`, create a `vX.Y.Z` tag, and push — the [.github/workflows/release.yml](.github/workflows/release.yml) workflow will build a universal macOS `.dmg` and publish the GitHub Release with auto-generated release notes.

## Documentation and license

- Changelog: [CHANGELOG.md](CHANGELOG.md)
- Agent and commit guidelines: [AGENTS.md](AGENTS.md)
- Functional requirements v1 (in Russian): [docs/requirements.md](docs/requirements.md)
- License: [AGPL-3.0-only](LICENSE)
