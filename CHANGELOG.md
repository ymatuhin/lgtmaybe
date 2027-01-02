# Changelog

All notable changes to this project are documented in this file.

This changelog is automatically generated from [Conventional Commits](https://www.conventionalcommits.org/) via `pnpm changelog`.

## [0.1.2] - 2027-01-02

### Features

- Add cross-file move markers and range commit browsing ([389b68d](https://github.com/ymatuhin/lgtmaybe/commit/389b68df676293c4c83576fd69bb0ee4f4a2dd2a))
  - Detect moved code blocks across files with jumpable markers in code diff
  - Filter false-positive intra-file move markers on unrelated edits
  - List commits inside Compare ranges with quick inspection and return to range
  - Remove branch switching to keep repositories strictly read-only
  - Configure large file size threshold in megabytes in Settings

## [0.1.1] - 2027-01-02

### Bug Fixes

- Distinguish removed and added sides of modified lines in unified diff ([8f84dbc](https://github.com/ymatuhin/lgtmaybe/commit/8f84dbc7480e09881e5433d1e3aba2733a6a6a56))
- Align markdown diff highlight with bullet markers on nested list items ([25aa991](https://github.com/ymatuhin/lgtmaybe/commit/25aa991503b411bf2532034115e04895969b8d8e))
- Eliminate border artifact above sticky file headers when scrolling ([b13792d](https://github.com/ymatuhin/lgtmaybe/commit/b13792d0fb41a8ee3a3c26cfa119d5d6ef79ecfb))

## [0.1.0] - 2027-01-02

### Features

- Add split-diff connector ribbons and compact split mode ([0bab315](https://github.com/ymatuhin/lgtmaybe/commit/0bab3159e52442d5cad902e5f7825b5010a4f9f1))
  - Connect matching Before and After blocks in split code diff with smooth curved ribbons and blended mixed-tone transitions
  - Add a persisted "Hide empty rows" option in split mode to collapse alignment gaps
  - Add continuous subtle block outlines with a 2px anchor stripe on the empty side across fractional zoom levels
  - Remove redundant +, ~, and - line markers and noisy whole-line inline highlights inside added or deleted blocks
- Collapse unchanged sections in markdown diff preview ([5a1d057](https://github.com/ymatuhin/lgtmaybe/commit/5a1d057e73c0d6434218907438fded9f774ce327))
  - Collapse unchanged Markdown blocks into expandable gaps with step-by-step and full reveal controls
  - Collapse unchanged table rows and list items inside modified sections with inline expand buttons
  - Align split-view Markdown diff bands with hatched placeholders for pure additions and deletions
  - Show a compact no-changes state with a "Show document" toggle when a Markdown file has no visible diff

### Bug Fixes

- Refine tab bar width and new-tab button spacing ([49aae20](https://github.com/ymatuhin/lgtmaybe/commit/49aae20bcb8706ee48f8fdf027254d4b2484e979))

## [0.0.13] - 2026-12-28

### Bug Fixes

- Disambiguate HEAD ref when a file or folder named HEAD exists ([e212936](https://github.com/ymatuhin/lgtmaybe/commit/e2129363b9b353a1d34c0fd8afdb5d206b896c28))
- Place selection copy button before ref-only button ([fe34485](https://github.com/ymatuhin/lgtmaybe/commit/fe34485b06f8e65afae522ab09561f9c17c83c63))
- Add copy icon and clarify selection copy button label ([457a872](https://github.com/ymatuhin/lgtmaybe/commit/457a872d907fcf61a989b38b2c343bc0abef2b8b))

## [0.0.12] - 2026-12-28

### Features

- Distinguish added and deleted files in headers and markdown preview ([a444698](https://github.com/ymatuhin/lgtmaybe/commit/a4446983a9a39e3a6f0e70cf870b524d8aefd251))
  - Show New and Deleted status badges in sticky file headers
  - Highlight added and deleted Markdown documents in preview with a tinted background, accent edge, and dimmed deleted prose
- Add automated changelog generation, release notes, and commit rules ([81e3522](https://github.com/ymatuhin/lgtmaybe/commit/81e35225f6c0192a463afbd85679887186d0406c))
  - Auto-generate CHANGELOG.md and GitHub Release notes from Conventional Commits
  - Enforce Conventional Commits via .githooks/commit-msg and document agent guidelines in AGENTS.md
  - Link CHANGELOG.md and AGENTS.md from README.md and README.ru.md

## [0.0.11] - 2026-12-26

### Features

- Refine file summary cards, header actions, and range merge-base toggle ([64bc699](https://github.com/ymatuhin/lgtmaybe/commit/64bc699475224436c61862a3362653ecd6436b3b))
- Improve diff review, navigation, search, and fix audit bugs ([a2a27fd](https://github.com/ymatuhin/lgtmaybe/commit/a2a27fd04239d404bda212d9d9da20c99c377d10))
  - Add merge-base range compare, uncommitted scope filter, commit body and prev/next navigation
  - Add outside-stages filter, inline review notes, line actions menu, gap expansion on jump, and fuzzy quick search
  - Fix CompareSource camelCase serde field mismatch (mergeBase), oversized-file review hash mismatch and unbounded reads
  - Fix submodule edge cases (uninitialized, advanced+dirty, type change) and combined-diff conflict header parsing
  - Fix multiline import comment masking, inline block-comment token gluing, mixed CRLF/LF reporting, cache downgrades/TOCTOU, snapshot GC grace window, and async reset_review_session
  - Fix enrichment HEAD lag race, auto-accept hash checks, stale outside-stage clearing, markdown preview mode preservation, line-actions popover dismiss/focus/editor line, virtualized tree focus and roving tabindex, and fuzzy symbol search ranking
  - Restore thin scrollbars across inner containers and v0.0.10 tab width

### Bug Fixes

- Resolve audit bugs, UX issues, and performance bottlenecks ([715bf8c](https://github.com/ymatuhin/lgtmaybe/commit/715bf8cd9793c089979be28b57be66920baf1c47))

## [0.0.10] - 2026-12-25

### Bug Fixes

- Improve git/worktree live refresh and auto-clear updated badge ([5781316](https://github.com/ymatuhin/lgtmaybe/commit/5781316bca500ee0cbc8d3f9bb95f95204ebda3e))

### Documentation

- Update README descriptions and screenshots for v0.0.9 ([6988c72](https://github.com/ymatuhin/lgtmaybe/commit/6988c7244c89362a05bccb8af66e2c6910a1dbc4))

## [0.0.9] - 2026-12-24

### Features

- Add multi-project tabs and show file actions on section hover ([8ff1af8](https://github.com/ymatuhin/lgtmaybe/commit/8ff1af8313986ddf87ac1a7c04de5d1938e9da6a))
- Inherit default markdown preview mode from view mode ([d0daa24](https://github.com/ymatuhin/lgtmaybe/commit/d0daa24f5bd4eb2ffa0f9129fdbd96eb00701b2d))
- Persist markdown preview mode across all markdown files ([4d00611](https://github.com/ymatuhin/lgtmaybe/commit/4d006110167bceb5d549bae5d6e4b98bc1f7f070))

## [0.0.8] - 2026-12-24

### Features

- Polish markdown preview with diff highlights and make right panel state per-window ([5a7c21d](https://github.com/ymatuhin/lgtmaybe/commit/5a7c21d28ac769623e1a47d44b6afec1f35cf52d))
- Include original task in lgtmaybe skill summary and generalize RU heading ([47c08d4](https://github.com/ymatuhin/lgtmaybe/commit/47c08d4dbeefd7bbb01bf38f7dea971b9d56ebc9))

### Bug Fixes

- Keep overlay titlebar centered with macOS traffic lights under UI zoom ([de5284e](https://github.com/ymatuhin/lgtmaybe/commit/de5284e8b91ba9f8f4d3ba35817967e27a1010b7))

## [0.0.7] - 2026-12-24

### Features

- Replace built-in AI CLI and comments with agent review context and quick line refs ([ba3b08a](https://github.com/ymatuhin/lgtmaybe/commit/ba3b08a3f7816aa0e485def8da248dc5dcf87fad))
- Sharpen AI review prompts and ensure APCA dark syntax contrast ([ae6441e](https://github.com/ymatuhin/lgtmaybe/commit/ae6441ed3164afc38636b680d28a9eece8c49a59))

## [0.0.6] - 2026-12-24

### Features

- Filter AI stage grouping candidates and auto-advance reviewed stages ([db276e0](https://github.com/ymatuhin/lgtmaybe/commit/db276e01dfd45e262eab276869afa360c510a129))

### Documentation

- Make README English by default and add Russian README ([60a5cbe](https://github.com/ymatuhin/lgtmaybe/commit/60a5cbe073d6c43f84ac7e5b005c50be10ab4196))

## [0.0.5] - 2026-12-23

### Features

- Add AI response language setting and README screenshots ([d8ee7cf](https://github.com/ymatuhin/lgtmaybe/commit/d8ee7cfdbbce59f704a7600e3a73f793a3227512))

## [0.0.4] - 2026-12-23

### Bug Fixes

- Omit inline diff spans for whole-file additions and deletions ([7c37be8](https://github.com/ymatuhin/lgtmaybe/commit/7c37be8a5df98ce6ff3abb6b7558e648be3fed34))

## [0.0.3] - 2026-12-23

### Features

- Add inline AI questions, explain model settings and diff UX refinements ([4e99aa1](https://github.com/ymatuhin/lgtmaybe/commit/4e99aa19429faf1848a394af14d80331e7b35826))

## [0.0.2] - 2026-12-23

### Features

- Add change badges, refine review controls and auto-accept rules ([3a1f1c4](https://github.com/ymatuhin/lgtmaybe/commit/3a1f1c43e6e211125e5992ae75c2e9dc613f6eab))

## [0.0.1] - 2026-12-22

### Features

- Add file icon packs, expand theme support and refresh review controls ([d232f98](https://github.com/ymatuhin/lgtmaybe/commit/d232f98a84fb99b8a8f8f41b7c0c4e91dfc6178f))
- Localize review workspace, refine repository controls and add release workflow ([cc791af](https://github.com/ymatuhin/lgtmaybe/commit/cc791af796cdcd518fdd6d87bc41593cf85aab8b))
- Rename to lgtmaybe, refine review UI and add README ([fd9e182](https://github.com/ymatuhin/lgtmaybe/commit/fd9e182ab0c97cce04fef36e473503dede0478db))
- Implement diffreview desktop app with review UX improvements ([907ecb3](https://github.com/ymatuhin/lgtmaybe/commit/907ecb3cbf2aba3f7afa5e21a90b749f7f04013b))

### Bug Fixes

- Compact diff context controls and hide redundant headers after expansion ([9cbbed6](https://github.com/ymatuhin/lgtmaybe/commit/9cbbed6337c856c84b573b30864408267a0ac226))
- Detect comments-only diffs in Vue/HTML embedded blocks and drop word-wrap help popover ([d44a741](https://github.com/ymatuhin/lgtmaybe/commit/d44a74105af541c522b850ea4da52fc321aae9ec))

### Documentation

- Add v1 functional requirements ([aaaac3b](https://github.com/ymatuhin/lgtmaybe/commit/aaaac3b2793608bfb761e133fe7c7130d9bafe1a))

[0.1.2]: https://github.com/ymatuhin/lgtmaybe/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/ymatuhin/lgtmaybe/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.13...v0.1.0
[0.0.13]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.12...v0.0.13
[0.0.12]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.11...v0.0.12
[0.0.11]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.10...v0.0.11
[0.0.10]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.9...v0.0.10
[0.0.9]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.8...v0.0.9
[0.0.8]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.7...v0.0.8
[0.0.7]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.6...v0.0.7
[0.0.6]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.5...v0.0.6
[0.0.5]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.4...v0.0.5
[0.0.4]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.3...v0.0.4
[0.0.3]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/ymatuhin/lgtmaybe/compare/v0.0.1...v0.0.2
[0.0.1]: https://github.com/ymatuhin/lgtmaybe/releases/tag/v0.0.1
