import { describe, expect, it } from "vitest";

import {
  resolveDirIconUrl,
  resolveFileIconName,
  resolveFileIconUrl,
} from "./fileIcons";

describe("fileIcons", () => {
  it("resolves Zed Catppuccin file icons accurately", () => {
    const cases: Array<[string, string]> = [
      ["bin/diffreview", "_file"],
      ["src/api/tauri.ts", "typescript"],
      ["src/utils/fileTree.test.ts", "typescript-test"],
      ["src/App.vue", "vue"],
      ["src-tauri/capabilities/default.json", "json"],
      ["src-tauri/build.rs", "rust"],
      ["src-tauri/Cargo.lock", "cargo-lock"],
      ["src-tauri/Cargo.toml", "cargo"],
      ["src-tauri/tauri.conf.json", "tauri"],
      [".gitignore", "git"],
      ["index.html", "html"],
      ["LICENSE", "license"],
      ["package.json", "package-json"],
      ["pnpm-lock.yaml", "pnpm-lock"],
      ["tsconfig.json", "typescript-config"],
      ["vite.config.ts", "vite"],
      ["Foo.stories.ts", "storybook"],
    ];

    for (const [path, expected] of cases) {
      expect(resolveFileIconName(path), path).toBe(expected);
    }

    expect(resolveFileIconUrl("src/App.vue", "dark")).toBe(
      "/file-icons/dark/vue.svg",
    );
    expect(resolveFileIconUrl("src/App.vue", "light")).toBe(
      "/file-icons/light/vue.svg",
    );
  });

  it("resolves named, compressed, and fallback directory icons", () => {
    expect(resolveDirIconUrl("src", false, "dark")).toBe(
      "/file-icons/dark/folder_src.svg",
    );
    expect(resolveDirIconUrl("src", true, "dark")).toBe(
      "/file-icons/dark/folder_src_open.svg",
    );
    expect(resolveDirIconUrl("src-tauri", false, "light")).toBe(
      "/file-icons/light/folder_tauri.svg",
    );
    expect(resolveDirIconUrl("apps/components", false, "dark")).toBe(
      "/file-icons/dark/folder_components.svg",
    );
    expect(resolveDirIconUrl("some-custom-dir", false, "dark")).toBe(
      "/file-icons/dark/_folder.svg",
    );
    expect(resolveDirIconUrl("some-custom-dir", true, "light")).toBe(
      "/file-icons/light/_folder_open.svg",
    );
  });
});
