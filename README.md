# lgtmaybe

**English** | [Русский](README.ru.md)

A local desktop app for reviewing Git changes — built primarily for reviewing AI agent output. Cuts visual noise, highlights syntax-level changes, preserves review progress across iterations, and compiles feedback into a ready-to-paste prompt.

Built with **Tauri 2** (Rust + Vue 3 + TypeScript). Code and review sessions stay local; repositories open in read-only mode (no `stage`, `discard`, or `commit`).

## Screenshots

### Uncommitted changes, Split view, and Stages panel (dark theme)

![Uncommitted changes in Split view, dark theme](docs/screenshots/review-split-dark.png)

### Viewing a commit in Unified mode (light theme)

![Viewing a commit in Unified mode, light theme](docs/screenshots/review-unified-light.png)

### Comparing a commit range `base..head`

![Comparing a commit range in Split view](docs/screenshots/review-compare-dark.png)

## Features

- **Git comparison sources:**
  - `Uncommitted` — uncommitted working tree changes (staged, unstaged, and untracked).
  - `History` — inspect individual commits from local history.
  - `Compare` — compare two refs (`base..head`: branches, tags, commits).
  - Switch between recent repositories and `git worktree`, with automatic diff refresh when files change (live reload).
- **Structural and line-based diffs:**
  - Built-in Tree-sitter AST engine [`omnidiff`](https://crates.io/crates/omnidiff): fine-grained highlighting of changed syntax nodes and markers for moved blocks within a file.
  - Line-based mode with word-level highlighting and automatic fallback for unsupported languages.
  - `Unified` and `Split` view modes, word wrap, expandable hidden context, and syntax highlighting (Shiki).
  - Noise filters: hide whitespace/formatting and collapse import blocks.
  - Rename detection (`git -M`), collapsed mode for large/minified files, and metadata cards for binary files.
- **Mechanical edit classification and auto-accept:**
  - Automatic badges and compact summaries for: pure file rename, formatting only, imports only, comments only, types only, symbol rename, and identifier replace.
  - Global auto-accept rules by glob pattern, mechanical edit kind, and max changed lines — matching files are grouped into a separate collapsed section in the file tree.
- **Persistent review progress across iterations:**
  - Marking a file as "Reviewed" saves a snapshot of its version. After new edits, unchanged files stay reviewed, while modified ones get an `Updated` badge and a "Since review" toggle.
  - Review state, comments, and AI stages are stored locally per repository and comparison target.
- **Image and Markdown previews:**
  - Image comparison (PNG, JPEG, WebP, GIF, SVG, etc.) in `Side-by-side` and `Overlay` (onion skin) modes showing resolution, format, and size change.
  - Markdown preview (`After` and `Before / After`).
- **Comments and prompt export:**
  - Comments on a line, line range, or whole file with `Draft` and `Sent` statuses.
  - Compiles drafts into a structured Markdown prompt (path, lines, code snippet, comment text) and copies it to the clipboard.
- **AI grouping and explanations via local CLI:**
  - Splits a diff into logical review stages (`Stages (AI)`) and explains changes per file.
  - Built-in presets: Claude (`claude -p`), Codex (`codex exec`), Antigravity (`agy -p`), or a custom CLI command. External calls run only through the selected local CLI.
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
lgtmaybe [path] [ref]
```

- `path` — path to the repository (defaults to the current directory).
- `ref` — optional comparison target (branch, commit, or `base..head` range).

You can install the `lgtmaybe` command to `~/.local/bin/lgtmaybe` from the app settings (`⌘,` → Files & CLI tab) or use the [bin/lgtmaybe](bin/lgtmaybe) script directly.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `j` / `↓` | Next file |
| `k` / `↑` | Previous file |
| `]` / `[` | Next / previous hunk |
| `n` | Next unreviewed file |
| `v` | Toggle Reviewed and jump to next file |
| `c` | Add comment to selected line(s) or file |
| `s` | Toggle Unified / Split view |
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

1. Bump the version in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml` (and update `src-tauri/Cargo.lock` via `cargo check --manifest-path src-tauri/Cargo.toml`).
2. Commit the changes, create a `vX.Y.Z` tag, and push it — the [.github/workflows/release.yml](.github/workflows/release.yml) workflow will build a universal macOS `.dmg` and publish the release on GitHub.

## Documentation and license

- Functional requirements v1 (in Russian): [docs/requirements.md](docs/requirements.md)
- License: [AGPL-3.0-only](LICENSE)
