# Review changes in lgtmaybe

Open a `lgtmaybe` window on the current repository and pass context from your work: the original task, a concise summary, and a logical breakdown of changed files into review stages.

## Steps

1. **Determine the repository root and changed file list.**
   - Repo root: `git rev-parse --show-toplevel`.
   - For uncommitted changes (default): collect actual relative paths of modified and untracked files (`git -c core.quotepath=false status --porcelain -uall`; for renames `old -> new`, take the new path without quotes).
   - If the user specified a commit or `base..head` range (`ref`): collect the changed file list for that exact `ref`.
   - If there are no changes, tell the user and do not open an empty window.

2. **Write a review context JSON file in the temp directory** (for example `/tmp/lgtmaybe-context-<timestamp>.json`):
   ```json
   {
     "summary": "**Task:** original request or goal in 1–2 sentences.\n\nBrief Markdown summary: what changed, key decisions, trade-offs, or risks.",
     "stages": [
       {
         "title": "Short stage title",
         "description": "1–2 sentence overview of the stage (optional)",
         "files": [
           {
             "path": "relative/path/from/repo/root.ts",
             "symbol": "optional function or type name",
             "note": "What specifically to check in this file"
           }
         ]
       }
     ]
   }
   ```

   Content rules:
   - Write `summary`, stage titles, descriptions, notes, and your chat reply in the user's language (English by default, or the language used in the AI tool). Keep it concise and skip long code blocks.
   - Start `summary` with the original task from the user's request (for example, `**Task:** …`), then briefly cover what changed, key decisions, trade-offs, or risks. When reviewing a commit or range without a prior request, state the goal inferred from commit messages and the diff.
   - Order stages in reading order: from contracts, models, and core logic to UI, helpers, and tests.
   - Include only real relative paths present in the diff (without a `./` prefix). Each item in `files` can be a string path or `{ path, symbol?, note? }`.
   - A single stage is fine: do not split changes into a second, third, or further stages if they would be small or the task is compact. For 1–2 files, one stage or only `summary` (without `stages`) is enough.

3. **Pick a compatible CLI and launch `lgtmaybe` in the background (non-blocking):**
   - Resolve `CLI="$(command -v lgtmaybe || true)"` (or `~/.local/bin/lgtmaybe`).
   - If the resolved file is a shell wrapper (`#!`) that does **not** contain `"$@"` (an older `lgtmaybe` wrapper with `TARGET_REF="${2:-}"` that drops `--context`), do not run it:
     - run `/Applications/lgtmaybe.app/Contents/MacOS/lgtmaybe` directly if it exists, and remind the user to reinstall the CLI in Settings (`⌘,` → **Files & CLI**);
     - if the binary is not found, stop and warn the user that the installed CLI wrapper is outdated and drops `--context` — do not claim the overview was passed.
   - If `lgtmaybe` is not in `PATH`, use `~/.local/bin/lgtmaybe` (with the same check) or `/Applications/lgtmaybe.app/Contents/MacOS/lgtmaybe`.
   - Launch:
     ```bash
     nohup "$CLI" "<repo_root>" --context "<context_file>" >/dev/null 2>&1 &
     ```
     With a `ref`:
     ```bash
     nohup "$CLI" "<repo_root>" "<ref>" --context "<context_file>" >/dev/null 2>&1 &
     ```

4. Briefly tell the user that `lgtmaybe` was opened with the summary and stages (and include the CLI reinstall hint if you had to bypass an outdated wrapper). Do not wait for the app to close.
