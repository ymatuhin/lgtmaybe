#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ALLOWED_TYPES = [
  "feat",
  "fix",
  "perf",
  "refactor",
  "docs",
  "style",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
];

const TYPE_PATTERN = ALLOWED_TYPES.join("|");
const CONVENTIONAL_HEADER_RE = new RegExp(
  `^(${TYPE_PATTERN})(\\([a-z0-9][a-z0-9._/-]*\\))?(!)?: (.+)$`,
);

const ALLOWED_GIT_HEADERS = [
  /^Merge (branch|pull request|remote-tracking branch|tag) /,
  /^Revert ".+"$/,
  /^(fixup|squash|amend)! /,
];

const SCISSORS_RE = /^# -+ >8 -+$/m;

export function validateCommitMessage(rawMessage) {
  const normalized = String(rawMessage ?? "").replace(/\r\n/g, "\n");
  const withoutScissors = normalized.split(SCISSORS_RE)[0];
  const lines = withoutScissors
    .split("\n")
    .filter((line) => !line.startsWith("#"));

  while (lines.length > 0 && lines[0].trim() === "") {
    lines.shift();
  }

  if (lines.length === 0) {
    return {
      valid: false,
      error: "Commit message is empty.",
    };
  }

  const header = lines[0];
  const rest = lines.slice(1);

  if (ALLOWED_GIT_HEADERS.some((pattern) => pattern.test(header))) {
    return { valid: true, header };
  }

  const match = CONVENTIONAL_HEADER_RE.exec(header);
  if (!match) {
    return {
      valid: false,
      header,
      error: `Header does not match Conventional Commits format: "${header}"`,
    };
  }

  const description = match[4];
  if (description.trim().length === 0 || /^\s/.test(description)) {
    return {
      valid: false,
      header,
      error: `Commit description must be non-empty and start immediately after ": ": "${header}"`,
    };
  }

  const hasBody = rest.some((line) => line.trim() !== "");
  if (hasBody && rest[0].trim() !== "") {
    return {
      valid: false,
      header,
      error: "Add a blank line between the commit header and body.",
    };
  }

  return { valid: true, header };
}

function formatError(result) {
  return [
    `Invalid commit message: ${result.error}`,
    "",
    "Expected format:",
    "  <type>[optional (scope)][optional !]: <description>",
    "",
    `Allowed types: ${ALLOWED_TYPES.join(", ")}`,
    "",
    "Examples:",
    "  feat: add merge-base toggle for range compare",
    "  fix(diff): preserve markdown preview mode on refresh",
    "  feat!: drop legacy review context schema",
  ].join("\n");
}

function checkRange(range) {
  const raw = execFileSync("git", ["log", "--format=%H%x1f%B%x1e", range], {
    encoding: "utf8",
  });
  const records = raw.split("\x1e").filter((entry) => entry.trim() !== "");
  let hasFailures = false;

  for (const record of records) {
    const sepIndex = record.indexOf("\x1f");
    if (sepIndex === -1) continue;
    const hash = record.slice(0, sepIndex).trim();
    const message = record.slice(sepIndex + 1);
    const result = validateCommitMessage(message);
    if (!result.valid) {
      hasFailures = true;
      console.error(`Commit ${hash.slice(0, 7)}:\n${formatError(result)}\n`);
    }
  }

  return hasFailures ? 1 : 0;
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error(
      "Usage: node scripts/check-commit-msg.mjs <commit-msg-file> | --message <msg> | --range <rev-range>",
    );
    process.exit(1);
  }

  if (args[0] === "--range") {
    const range = args[1];
    if (!range) {
      console.error("Missing revision range for --range.");
      process.exit(1);
    }
    process.exit(checkRange(range));
  }

  let message;
  if (args[0] === "--message") {
    message = args.slice(1).join(" ");
  } else {
    message = fs.readFileSync(args[0], "utf8");
  }

  const result = validateCommitMessage(message);
  if (!result.valid) {
    console.error(formatError(result));
    process.exit(1);
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  main();
}
