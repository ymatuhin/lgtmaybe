import { describe, expect, it } from "vitest";
import { validateCommitMessage } from "./check-commit-msg.mjs";

describe("validateCommitMessage", () => {
  it("accepts standard conventional commit headers", () => {
    expect(validateCommitMessage("feat: add range compare")).toEqual({
      valid: true,
      header: "feat: add range compare",
    });
    expect(validateCommitMessage("fix(diff): preserve scroll position")).toEqual({
      valid: true,
      header: "fix(diff): preserve scroll position",
    });
    expect(validateCommitMessage("feat!: drop legacy schema")).toEqual({
      valid: true,
      header: "feat!: drop legacy schema",
    });
    expect(validateCommitMessage("chore(release): v0.0.12")).toEqual({
      valid: true,
      header: "chore(release): v0.0.12",
    });
    expect(validateCommitMessage("refactor(src-tauri/git): simplify range parsing")).toEqual({
      valid: true,
      header: "refactor(src-tauri/git): simplify range parsing",
    });
  });

  it("accepts multi-line commits with blank line, bullets, and breaking footer", () => {
    const msg = [
      "feat: improve diff review and search",
      "",
      "- Add merge-base toggle",
      "- Add fuzzy quick search",
      "",
      "BREAKING CHANGE: remove old CLI flag",
    ].join("\n");

    expect(validateCommitMessage(msg)).toEqual({
      valid: true,
      header: "feat: improve diff review and search",
    });
  });

  it("ignores git comment lines and verbose scissors diff section", () => {
    const msg = [
      "# Please enter the commit message",
      "fix: handle empty diff",
      "# ------------------------ >8 ------------------------",
      "# Do not modify or remove the line above.",
      "diff --git a/foo.ts b/foo.ts",
      "not a conventional commit line",
    ].join("\n");

    expect(validateCommitMessage(msg)).toEqual({
      valid: true,
      header: "fix: handle empty diff",
    });
  });

  it("allows git-generated merge, revert, and fixup headers", () => {
    expect(validateCommitMessage("Merge branch 'main' into feature/tabs").valid).toBe(true);
    expect(validateCommitMessage('Revert "feat: add tabs"').valid).toBe(true);
    expect(validateCommitMessage("fixup! feat: add tabs").valid).toBe(true);
    expect(validateCommitMessage("squash! fix: handle empty diff").valid).toBe(true);
  });

  it("rejects empty or comment-only messages", () => {
    expect(validateCommitMessage("").valid).toBe(false);
    expect(validateCommitMessage("   \n# only comments\n").valid).toBe(false);
  });

  it("rejects non-conventional headers", () => {
    expect(validateCommitMessage("Initial commit").valid).toBe(false);
    expect(validateCommitMessage("update: refresh dependencies").valid).toBe(false);
    expect(validateCommitMessage("Feat: uppercase type").valid).toBe(false);
    expect(validateCommitMessage("feat:missing space").valid).toBe(false);
    expect(validateCommitMessage("feat:   ").valid).toBe(false);
    expect(validateCommitMessage("fix(My Scope): invalid scope").valid).toBe(false);
  });

  it("rejects missing blank line between header and body", () => {
    const msg = "feat: add feature\n- missing blank line before body";
    const result = validateCommitMessage(msg);
    expect(result.valid).toBe(false);
    expect(result.error).toContain("blank line");
  });
});
