#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const HEADER_RE = /^([a-z]+)(?:\(([^)]+)\))?(!)?: (.+)$/;
const BULLET_RE = /^[-*]\s+(.+)$/;
const BREAKING_FOOTER_RE = /^BREAKING[ -]CHANGE:\s*(.+)$/;
const TRAILER_RE = /^[A-Za-z0-9-]+:\s+/;

export const CHANGELOG_SECTIONS = [
  { key: "breaking", title: "Breaking Changes" },
  { key: "feat", title: "Features" },
  { key: "fix", title: "Bug Fixes" },
  { key: "perf", title: "Performance" },
  { key: "docs", title: "Documentation" },
  { key: "refactor", title: "Refactoring" },
  { key: "revert", title: "Reverts" },
];

const VISIBLE_TYPES = new Set(
  CHANGELOG_SECTIONS.filter((section) => section.key !== "breaking").map(
    (section) => section.key,
  ),
);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function capitalizeDescription(text) {
  if (/^[a-z](?![A-Z])/.test(text)) {
    return text[0].toUpperCase() + text.slice(1);
  }
  return text;
}

export function parseGitHubRepoUrl(remoteUrl) {
  if (!remoteUrl) return null;
  const trimmed = remoteUrl.trim();

  const sshMatch = /^(?:ssh:\/\/)?git@github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(
    trimmed,
  );
  if (sshMatch) {
    return `https://github.com/${sshMatch[1]}/${sshMatch[2]}`;
  }

  const httpsMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(
    trimmed,
  );
  if (httpsMatch) {
    return `https://github.com/${httpsMatch[1]}/${httpsMatch[2]}`;
  }

  return null;
}

function parseBody(body) {
  const normalized = String(body ?? "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const details = [];
  let breakingFooter = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const breakingMatch = BREAKING_FOOTER_RE.exec(line.trim());
    if (breakingMatch) {
      const parts = [breakingMatch[1].trim()];
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        if (nextLine.trim() === "" || TRAILER_RE.test(nextLine.trim())) {
          break;
        }
        parts.push(nextLine.trim());
        i += 1;
      }
      breakingFooter = capitalizeDescription(parts.join(" "));
      continue;
    }

    const bulletMatch = BULLET_RE.exec(line);
    if (bulletMatch) {
      const text = bulletMatch[1].trim();
      if (text.length > 0) {
        details.push(text);
      }
    }
  }

  return { details, breakingFooter };
}

export function parseCommit({ hash, subject, body = "" }, releaseTag = null) {
  const trimmedSubject = String(subject ?? "").trim();
  const match = HEADER_RE.exec(trimmedSubject);
  if (!match) return null;

  const [, type, scope, bang, rawDescription] = match;
  let description = rawDescription.trim();

  if (releaseTag) {
    const suffixRe = new RegExp(`\\s+for\\s+${escapeRegExp(releaseTag)}$`, "i");
    description = description.replace(suffixRe, "").trim();
  }

  description = capitalizeDescription(description);
  const { details, breakingFooter } = parseBody(body);

  return {
    hash,
    shortHash: hash.slice(0, 7),
    type,
    scope: scope ? scope.trim() : null,
    breaking: Boolean(bang) || Boolean(breakingFooter),
    breakingOnly: Boolean(bang) && !breakingFooter,
    breakingFooter,
    description,
    details,
  };
}

function groupCommits(commits, releaseTag) {
  const groups = new Map(CHANGELOG_SECTIONS.map((section) => [section.key, []]));

  for (const commit of commits) {
    const parsed = parseCommit(commit, releaseTag);
    if (!parsed) continue;

    if (parsed.breakingFooter) {
      groups.get("breaking").push({
        scope: parsed.scope,
        description: parsed.breakingFooter,
        hash: parsed.hash,
        shortHash: parsed.shortHash,
        details: [],
      });
      if (VISIBLE_TYPES.has(parsed.type)) {
        groups.get(parsed.type).push(parsed);
      }
    } else if (parsed.breakingOnly) {
      groups.get("breaking").push(parsed);
    } else if (VISIBLE_TYPES.has(parsed.type)) {
      groups.get(parsed.type).push(parsed);
    }
  }

  return groups;
}

function hasVisibleEntries(groups) {
  for (const entries of groups.values()) {
    if (entries.length > 0) return true;
  }
  return false;
}

function formatEntry(entry, repoUrl) {
  const scopePrefix = entry.scope ? `**${entry.scope}:** ` : "";
  const commitLink = repoUrl
    ? ` ([${entry.shortHash}](${repoUrl}/commit/${entry.hash}))`
    : ` (${entry.shortHash})`;
  const lines = [`- ${scopePrefix}${entry.description}${commitLink}`];

  for (const detail of entry.details) {
    lines.push(`  - ${detail}`);
  }

  return lines.join("\n");
}

export function renderReleaseBody({
  commits,
  tag = null,
  previousTag = null,
  repoUrl = null,
  headingLevel = 3,
  includeWhatsChangedHeader = false,
}) {
  const groups = groupCommits(commits, tag);
  const sectionHeading = "#".repeat(headingLevel);
  const blocks = [];

  if (includeWhatsChangedHeader) {
    blocks.push("## What's Changed");
  }

  if (!hasVisibleEntries(groups)) {
    if (includeWhatsChangedHeader) {
      blocks.push("- Maintenance and internal updates.");
    } else {
      blocks.push(`${sectionHeading} Maintenance\n\n- Maintenance and internal updates.`);
    }
  } else {
    for (const section of CHANGELOG_SECTIONS) {
      const entries = groups.get(section.key);
      if (!entries || entries.length === 0) continue;
      const items = entries.map((entry) => formatEntry(entry, repoUrl)).join("\n");
      blocks.push(`${sectionHeading} ${section.title}\n\n${items}`);
    }
  }

  if (includeWhatsChangedHeader && repoUrl && previousTag && tag) {
    blocks.push(`**Full Changelog**: ${repoUrl}/compare/${previousTag}...${tag}`);
  }

  return blocks.join("\n\n");
}

export function renderChangelog({ releases, repoUrl = null }) {
  const blocks = [
    "# Changelog",
    "All notable changes to this project are documented in this file.",
    "This changelog is automatically generated from [Conventional Commits](https://www.conventionalcommits.org/) via `pnpm changelog`.",
  ];

  const referenceLinks = [];

  for (const release of releases) {
    const groups = groupCommits(release.commits, release.tag);
    if (release.unreleased && !hasVisibleEntries(groups)) {
      continue;
    }

    let heading;
    if (release.unreleased) {
      heading = repoUrl && release.previousTag ? "## [Unreleased]" : "## Unreleased";
      if (repoUrl && release.previousTag) {
        referenceLinks.push(
          `[Unreleased]: ${repoUrl}/compare/${release.previousTag}...HEAD`,
        );
      }
    } else {
      const version = release.tag.replace(/^v/, "");
      heading = repoUrl
        ? `## [${version}] - ${release.date}`
        : `## ${version} - ${release.date}`;
      if (repoUrl) {
        if (release.previousTag) {
          referenceLinks.push(
            `[${version}]: ${repoUrl}/compare/${release.previousTag}...${release.tag}`,
          );
        } else {
          referenceLinks.push(
            `[${version}]: ${repoUrl}/releases/tag/${release.tag}`,
          );
        }
      }
    }

    const body = renderReleaseBody({
      commits: release.commits,
      tag: release.tag,
      previousTag: release.previousTag,
      repoUrl,
      headingLevel: 3,
      includeWhatsChangedHeader: false,
    });

    blocks.push(`${heading}\n\n${body}`);
  }

  if (referenceLinks.length > 0) {
    blocks.push(referenceLinks.join("\n"));
  }

  return `${blocks.join("\n\n")}\n`;
}

function runGit(args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function getRepoUrl() {
  try {
    return parseGitHubRepoUrl(runGit(["remote", "get-url", "origin"]));
  } catch {
    return null;
  }
}

function getTags() {
  const output = runGit([
    "for-each-ref",
    "--sort=-v:refname",
    "--format=%(refname:short)\t%(creatordate:short)",
    "refs/tags/v*",
  ]);

  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [tag, date] = line.split("\t");
      return { tag, date };
    })
    .filter((entry) => SEMVER_TAG_RE.test(entry.tag));
}

function getCommits(range) {
  const args = ["log", "--no-merges", "--format=%H%x1f%s%x1f%b%x1e"];
  if (range) {
    args.push(range);
  }
  const output = runGit(args);
  const commits = [];

  for (const record of output.split("\x1e")) {
    if (record.trim() === "") continue;
    const firstSep = record.indexOf("\x1f");
    if (firstSep === -1) continue;
    const secondSep = record.indexOf("\x1f", firstSep + 1);
    if (secondSep === -1) continue;

    const hash = record.slice(0, firstSep).trim();
    const subject = record.slice(firstSep + 1, secondSep).trim();
    const body = record.slice(secondSep + 1).trim();
    commits.push({ hash, subject, body });
  }

  return commits;
}

function readPackageVersion() {
  const pkgPath = path.resolve(process.cwd(), "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  return pkg.version;
}

function formatToday() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function buildReleases({ nextVersion = null } = {}) {
  const tags = getTags();
  const releases = [];

  if (tags.length === 0) {
    const commits = getCommits("HEAD");
    if (nextVersion) {
      const tag = nextVersion.startsWith("v") ? nextVersion : `v${nextVersion}`;
      releases.push({
        unreleased: false,
        tag,
        previousTag: null,
        date: formatToday(),
        commits,
      });
    } else {
      releases.push({
        unreleased: true,
        tag: null,
        previousTag: null,
        date: null,
        commits,
      });
    }
    return releases;
  }

  const latestTag = tags[0].tag;
  const unreleasedCommits = getCommits(`${latestTag}..HEAD`);

  if (nextVersion) {
    const nextTag = nextVersion.startsWith("v") ? nextVersion : `v${nextVersion}`;
    const alreadyTagged = tags.some((entry) => entry.tag === nextTag);
    if (!alreadyTagged) {
      releases.push({
        unreleased: false,
        tag: nextTag,
        previousTag: latestTag,
        date: formatToday(),
        commits: unreleasedCommits,
      });
    }
  } else if (unreleasedCommits.length > 0) {
    releases.push({
      unreleased: true,
      tag: null,
      previousTag: latestTag,
      date: null,
      commits: unreleasedCommits,
    });
  }

  for (let i = 0; i < tags.length; i += 1) {
    const current = tags[i];
    const previous = tags[i + 1] ?? null;
    const range = previous ? `${previous.tag}..${current.tag}` : current.tag;
    releases.push({
      unreleased: false,
      tag: current.tag,
      previousTag: previous ? previous.tag : null,
      date: current.date,
      commits: getCommits(range),
    });
  }

  return releases;
}

function buildReleaseNotes(targetTag) {
  const normalizedTag = targetTag.startsWith("v") ? targetTag : `v${targetTag}`;
  const tags = getTags();
  const repoUrl = getRepoUrl();
  const index = tags.findIndex((entry) => entry.tag === normalizedTag);

  let previousTag = null;
  let range;

  if (index !== -1) {
    previousTag = tags[index + 1]?.tag ?? null;
    range = previousTag ? `${previousTag}..${normalizedTag}` : normalizedTag;
  } else {
    previousTag = tags[0]?.tag ?? null;
    range = previousTag ? `${previousTag}..HEAD` : "HEAD";
  }

  const commits = getCommits(range);
  return renderReleaseBody({
    commits,
    tag: normalizedTag,
    previousTag,
    repoUrl,
    headingLevel: 3,
    includeWhatsChangedHeader: true,
  });
}

function main() {
  const args = process.argv.slice(2);
  let stdoutOnly = false;
  let nextVersion = null;
  let releaseNotesTag = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--stdout") {
      stdoutOnly = true;
    } else if (arg === "--next-version") {
      const maybeVersion = args[i + 1];
      if (maybeVersion && !maybeVersion.startsWith("--")) {
        nextVersion = maybeVersion;
        i += 1;
      } else {
        nextVersion = readPackageVersion();
      }
    } else if (arg === "--release-notes") {
      const tag = args[i + 1];
      if (!tag) {
        console.error("Missing tag for --release-notes (e.g. --release-notes v0.0.11).");
        process.exit(1);
      }
      releaseNotesTag = tag;
      i += 1;
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }

  if (releaseNotesTag) {
    console.log(buildReleaseNotes(releaseNotesTag));
    return;
  }

  const repoUrl = getRepoUrl();
  const releases = buildReleases({ nextVersion });
  const markdown = renderChangelog({ releases, repoUrl });

  if (stdoutOnly) {
    process.stdout.write(markdown);
    return;
  }

  const outputPath = path.resolve(process.cwd(), "CHANGELOG.md");
  fs.writeFileSync(outputPath, markdown, "utf8");
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  main();
}
