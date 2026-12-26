# Agent Guidelines

`lgtmaybe` is a local Tauri 2 desktop app (Rust + Vue 3 + TypeScript) for reviewing Git changes.

## Verification commands

Run relevant checks after code changes:

```bash
pnpm typecheck
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
```

## Conventional Commits (Mandatory)

Every commit in this repository **must** follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>[optional (scope)][optional !]: <description>
```

The `.githooks/commit-msg` hook enforces this automatically (configured via `core.hooksPath` on `pnpm install`). Never bypass the hook with `--no-verify` unless the user explicitly asks.

### Commit types and changelog mapping

| Type | Appears in `CHANGELOG.md` & GitHub Releases | Section |
| --- | --- | --- |
| `feat` | Yes | Features |
| `fix` | Yes | Bug Fixes |
| `perf` | Yes | Performance |
| `docs` | Yes | Documentation |
| `refactor` | Yes | Refactoring |
| `revert` | Yes | Reverts |
| `chore`, `ci`, `build`, `test`, `style` | No (unless breaking) | — |
| Any type with `!` or `BREAKING CHANGE:` footer | Yes | Breaking Changes |

### Rules for writing changelog-ready commits

- Write commit messages in **English** using the imperative mood (`add`, `fix`, `refine`, `remove`).
- Describe **user-visible behavior or impact**, not internal file names or implementation trivia.
- Keep the subject line self-contained. Do **not** append `for vX.Y.Z` to feature or fix commit subjects.
- For larger commits with multiple user-visible changes, add a blank line after the header and list details as `- ...` bullet items in the commit body. Each `- ...` bullet becomes a nested sub-item in `CHANGELOG.md` and GitHub Release notes.
- Put internal rationale or technical context in plain paragraphs in the commit body — plain paragraphs stay in Git history and are excluded from the changelog.
- For breaking changes, add `!` after `<type>`/`(<scope>)` (e.g., `feat!: ...`) and/or include a `BREAKING CHANGE: <explanation>` footer.
- Use `chore(release): vX.Y.Z` for version-bump / release commits so they do not pollute the changelog.

## Changelog and Releasing

`CHANGELOG.md` is automatically generated from Git history via `scripts/changelog.mjs`. Do **not** edit `CHANGELOG.md` by hand unless explicitly asked.

### Useful commands

```bash
# Regenerate CHANGELOG.md from Git tags and commits (adds [Unreleased] if needed)
pnpm changelog

# Regenerate CHANGELOG.md labeling unreleased commits as the version in package.json
pnpm changelog:release

# Preview GitHub Release notes for a specific tag (or upcoming release)
pnpm changelog:notes v0.0.11
```

### Release checklist

Perform commits, tags, and pushes only when explicitly requested by the user:

1. Bump the version in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`, then update `src-tauri/Cargo.lock` with `cargo check --manifest-path src-tauri/Cargo.toml`.
2. Run `pnpm changelog:release` to update `CHANGELOG.md` for the new version.
3. Run `pnpm typecheck && pnpm test && cargo test --manifest-path src-tauri/Cargo.toml`.
4. Commit the version bump and `CHANGELOG.md` as `chore(release): vX.Y.Z`.
5. Create the tag `vX.Y.Z` and push the commit and tag — `.github/workflows/release.yml` builds the universal macOS `.dmg` and publishes the GitHub Release with auto-generated release notes.
