import { describe, expect, it } from "vitest";
import {
  parseCommit,
  parseGitHubRepoUrl,
  renderChangelog,
  renderReleaseBody,
} from "./changelog.mjs";

const REPO_URL = "https://github.com/ymatuhin/lgtmaybe";

describe("parseGitHubRepoUrl", () => {
  it("parses SSH and HTTPS GitHub remotes", () => {
    expect(parseGitHubRepoUrl("git@github.com:ymatuhin/lgtmaybe.git")).toBe(REPO_URL);
    expect(parseGitHubRepoUrl("ssh://git@github.com/ymatuhin/lgtmaybe.git")).toBe(REPO_URL);
    expect(parseGitHubRepoUrl("https://github.com/ymatuhin/lgtmaybe.git")).toBe(REPO_URL);
    expect(parseGitHubRepoUrl("https://github.com/ymatuhin/lgtmaybe")).toBe(REPO_URL);
  });

  it("returns null for non-GitHub remotes", () => {
    expect(parseGitHubRepoUrl("https://gitlab.com/user/repo.git")).toBeNull();
    expect(parseGitHubRepoUrl("")).toBeNull();
  });
});

describe("parseCommit", () => {
  it("parses type, scope, capitalization, and strips matching release tag suffix", () => {
    const parsed = parseCommit(
      {
        hash: "64bc699475224436c61862a3362653ecd6436b3b",
        subject: "feat(header): refine actions for v0.0.11",
        body: "",
      },
      "v0.0.11",
    );

    expect(parsed).toEqual({
      hash: "64bc699475224436c61862a3362653ecd6436b3b",
      shortHash: "64bc699",
      type: "feat",
      scope: "header",
      breaking: false,
      breakingOnly: false,
      breakingFooter: null,
      description: "Refine actions",
      details: [],
    });
  });

  it("keeps tag suffix when it refers to another version and preserves camelCase/backticks", () => {
    const otherTag = parseCommit(
      {
        hash: "6988c7244c89362a05bccb8af66e2c6910a1dbc4",
        subject: "docs: update README for v0.0.9",
        body: "",
      },
      "v0.0.10",
    );
    expect(otherTag.description).toBe("Update README for v0.0.9");

    const camel = parseCommit({
      hash: "1111111111111111111111111111111111111111",
      subject: "fix: iOS viewport height",
      body: "",
    });
    expect(camel.description).toBe("iOS viewport height");

    const code = parseCommit({
      hash: "2222222222222222222222222222222222222222",
      subject: "fix: `mergeBase` field serialization",
      body: "",
    });
    expect(code.description).toBe("`mergeBase` field serialization");
  });

  it("extracts bullet details while ignoring prose paragraphs and trailers", () => {
    const parsed = parseCommit({
      hash: "a2a27fd04239d404bda212d9d9da20c99c377d10",
      subject: "feat: improve diff review",
      body: [
        "Internal context paragraph that should not appear in changelog.",
        "",
        "- Add merge-base range compare",
        "- Add fuzzy quick search",
        "",
        "Co-Authored-By: Someone <someone@example.com>",
      ].join("\n"),
    });

    expect(parsed.details).toEqual([
      "Add merge-base range compare",
      "Add fuzzy quick search",
    ]);
  });

  it("handles breaking bang and BREAKING CHANGE footer", () => {
    const bangOnly = parseCommit({
      hash: "3333333333333333333333333333333333333333",
      subject: "feat!: drop old config format",
      body: "",
    });
    expect(bangOnly.breaking).toBe(true);
    expect(bangOnly.breakingOnly).toBe(true);
    expect(bangOnly.breakingFooter).toBeNull();

    const withFooter = parseCommit({
      hash: "4444444444444444444444444444444444444444",
      subject: "feat: switch review context format",
      body: "BREAKING CHANGE: old JSON context files are no longer accepted\n  and must be regenerated.\nCo-Authored-By: Test <t@example.com>",
    });
    expect(withFooter.breaking).toBe(true);
    expect(withFooter.breakingOnly).toBe(false);
    expect(withFooter.breakingFooter).toBe(
      "Old JSON context files are no longer accepted and must be regenerated.",
    );
  });

  it("returns null for non-conventional commits", () => {
    expect(
      parseCommit({
        hash: "0c6bc000a30030b4edc96b80817a8d47ac995cd6",
        subject: "Initial commit",
        body: "",
      }),
    ).toBeNull();
  });
});

describe("renderReleaseBody", () => {
  it("groups commits in section order, hides chore/ci/test unless breaking, and renders release notes", () => {
    const body = renderReleaseBody({
      commits: [
        { hash: "aaaaaaa1111111", subject: "chore(release): v0.0.12", body: "" },
        { hash: "bbbbbbb2222222", subject: "test: add unit tests", body: "" },
        { hash: "ccccccc3333333", subject: "fix(diff): handle empty hunk", body: "" },
        {
          hash: "ddddddd4444444",
          subject: "feat: add tabs",
          body: "- Support ⌘T and ⌘W",
        },
        { hash: "eeeeeee5555555", subject: "chore!: drop Node 18 support", body: "" },
      ],
      tag: "v0.0.12",
      previousTag: "v0.0.11",
      repoUrl: REPO_URL,
      includeWhatsChangedHeader: true,
    });

    expect(body).toBe(
      [
        "## What's Changed",
        "",
        "### Breaking Changes",
        "",
        `- Drop Node 18 support ([eeeeeee](${REPO_URL}/commit/eeeeeee5555555))`,
        "",
        "### Features",
        "",
        `- Add tabs ([ddddddd](${REPO_URL}/commit/ddddddd4444444))`,
        "  - Support ⌘T and ⌘W",
        "",
        "### Bug Fixes",
        "",
        `- **diff:** Handle empty hunk ([ccccccc](${REPO_URL}/commit/ccccccc3333333))`,
        "",
        `**Full Changelog**: ${REPO_URL}/compare/v0.0.11...v0.0.12`,
      ].join("\n"),
    );
  });

  it("renders fallback text when no visible commits exist and omits compare link for first tag", () => {
    const body = renderReleaseBody({
      commits: [{ hash: "aaaaaaa1111111", subject: "chore: bump deps", body: "" }],
      tag: "v0.0.1",
      previousTag: null,
      repoUrl: REPO_URL,
      includeWhatsChangedHeader: true,
    });

    expect(body).toBe("## What's Changed\n\n- Maintenance and internal updates.");
  });
});

describe("renderChangelog", () => {
  it("omits empty Unreleased section and generates reference links", () => {
    const markdown = renderChangelog({
      repoUrl: REPO_URL,
      releases: [
        {
          unreleased: true,
          tag: null,
          previousTag: "v0.0.2",
          date: null,
          commits: [{ hash: "99999991111111", subject: "chore: tweak ci", body: "" }],
        },
        {
          unreleased: false,
          tag: "v0.0.2",
          previousTag: "v0.0.1",
          date: "2026-12-23",
          commits: [{ hash: "22222221111111", subject: "feat: add badges", body: "" }],
        },
        {
          unreleased: false,
          tag: "v0.0.1",
          previousTag: null,
          date: "2026-12-22",
          commits: [{ hash: "11111111111111", subject: "feat: initial app", body: "" }],
        },
      ],
    });

    expect(markdown).not.toContain("## [Unreleased]");
    expect(markdown).toContain("## [0.0.2] - 2026-12-23");
    expect(markdown).toContain("## [0.0.1] - 2026-12-22");
    expect(markdown).toContain(`[0.0.2]: ${REPO_URL}/compare/v0.0.1...v0.0.2`);
    expect(markdown).toContain(`[0.0.1]: ${REPO_URL}/releases/tag/v0.0.1`);
  });

  it("includes Unreleased section when visible commits exist", () => {
    const markdown = renderChangelog({
      repoUrl: REPO_URL,
      releases: [
        {
          unreleased: true,
          tag: null,
          previousTag: "v0.0.1",
          date: null,
          commits: [{ hash: "33333331111111", subject: "fix: trim spaces", body: "" }],
        },
      ],
    });

    expect(markdown).toContain("## [Unreleased]");
    expect(markdown).toContain(`[Unreleased]: ${REPO_URL}/compare/v0.0.1...HEAD`);
  });
});
