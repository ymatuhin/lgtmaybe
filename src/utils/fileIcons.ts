import iconMapData from "./catppuccinIconMap.json";
import packs from "./iconPacks.json";

export const ICON_PACKS = {
  catppuccin: "Catppuccin (Mocha, Macchiato, Latte)",
  material: "Material Icon Theme (Material Theme)",
  vscode: "VSCode Icons",
  jetbrains: "JetBrains New UI",
  great: "VSCode Great Icons",
  charmed: "Charmed Icons",
  symbols: "Symbols",
  gruvbox: "Gruvbox Material (Gruvbox Dark, Gruvbox Light)",
  phosphor: "Phosphor",
  monospace: "Monospace",
  lucide: "Lucide (Tokyo Night)",
} satisfies Record<keyof typeof packs | "catppuccin", string>;

export type IconThemeMode = "dark" | "light";

interface CatppuccinIconMap {
  stems: Record<string, string>;
  suffixes: Record<string, string>;
  dirs: Record<string, string>;
}

const iconMap = iconMapData as CatppuccinIconMap;

function lookup(table: Record<string, string>, key: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

export function resolveFileIconName(path: string): string {
  const slashIdx = path.lastIndexOf("/");
  const fileName = slashIdx >= 0 ? path.slice(slashIdx + 1) : path;
  if (!fileName) return "_file";

  // 1. Exact stem match (e.g. Cargo.lock, Cargo.toml, LICENSE, README.md)
  const exactStem = lookup(iconMap.stems, fileName);
  if (exactStem) return exactStem;

  // 2. Exact filename in suffixes (e.g. .gitignore, package.json, tauri.conf.json, Dockerfile)
  const exactSuffix =
    lookup(iconMap.suffixes, fileName) ??
    lookup(iconMap.suffixes, fileName.toLowerCase());
  if (exactSuffix) return exactSuffix;

  // 3. Compound & simple extensions from longest to shortest (e.g. fileTree.test.ts -> test.ts -> ts)
  let dotIdx = fileName.indexOf(".");
  while (dotIdx >= 0 && dotIdx < fileName.length - 1) {
    const suffix = fileName.slice(dotIdx + 1);
    const hit =
      lookup(iconMap.suffixes, suffix) ??
      lookup(iconMap.suffixes, suffix.toLowerCase());
    if (hit) return hit;
    dotIdx = fileName.indexOf(".", dotIdx + 1);
  }

  // 4. Stem before first dot (e.g. LICENSE.txt -> LICENSE)
  const firstDot = fileName.indexOf(".");
  if (firstDot > 0) {
    const stemHit = lookup(iconMap.stems, fileName.slice(0, firstDot));
    if (stemHit) return stemHit;
  }

  return "_file";
}

function iconUrl(
  name: string,
  fallback: string,
  mode: IconThemeMode,
  pack: string,
): string {
  if (!Object.hasOwn(packs, pack)) return `/file-icons/${mode}/${name}.svg`;

  // Light variants store only the icons that differ from the dark set.
  const { dark, light } = packs[pack as keyof typeof packs];
  const find = (key: string) =>
    (mode === "light" ? lookup(light, key) : undefined) ?? lookup(dark, key);
  return `/file-icons/${pack}/${find(name) ?? find(fallback)}`;
}

export function resolveFileIconUrl(
  path: string,
  mode: IconThemeMode,
  pack = "catppuccin",
): string {
  return iconUrl(resolveFileIconName(path), "_file", mode, pack);
}

export function resolveDirIconUrl(
  nameOrPath: string,
  expanded: boolean,
  mode: IconThemeMode,
  pack = "catppuccin",
): string {
  const suffix = expanded ? "_open" : "";
  const fallback = "_folder" + suffix;
  const segments = nameOrPath.split("/").filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    const base =
      lookup(iconMap.dirs, seg) ?? lookup(iconMap.dirs, seg.toLowerCase());
    if (base) return iconUrl(base + suffix, fallback, mode, pack);
  }
  return iconUrl(fallback, fallback, mode, pack);
}
