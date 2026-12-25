import type { DiffFileEntry } from "../types/ipc";

export interface TreeDirNode {
  kind: "dir";
  id: string;
  name: string;
  fullPath: string;
  depth: number;
  children: TreeNode[];
  fileCount: number;
  reviewedCount: number;
  autoAcceptedCount: number;
  descendantPaths: string[];
}

export interface TreeFileNode {
  kind: "file";
  id: string;
  name: string;
  fullPath: string;
  depth: number;
  entry: DiffFileEntry;
}

export type TreeNode = TreeDirNode | TreeFileNode;

export interface VisibleTreeRow {
  kind: "dir" | "file";
  id: string;
  name: string;
  fullPath: string;
  depth: number;
  setSize: number;
  posInSet: number;
  parentId: string | null;
  isExpanded?: boolean;
  fileCount?: number;
  reviewedCount?: number;
  autoAcceptedCount?: number;
  descendantPaths?: string[];
  entry?: DiffFileEntry;
}

export type FileFilter = "all" | "unreviewed" | "updated";

export interface FileTreeFilterOptions {
  query: string;
  filter?: FileFilter;
  retainPaths?: ReadonlySet<string>;
}

export function matchesFileSearch(
  entry: DiffFileEntry,
  query: string,
): boolean {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return true;
  return (
    entry.path.toLowerCase().includes(normalizedQuery) ||
    (entry.oldPath?.toLowerCase().includes(normalizedQuery) ?? false)
  );
}

export function matchesFileFilter(
  entry: DiffFileEntry,
  filter: FileFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "unreviewed":
      return entry.reviewStatus !== "reviewed";
    case "updated":
      return entry.reviewStatus === "updated";
  }
}

const nameCollator = new Intl.Collator();

interface RawDirBuilder {
  name: string;
  fullPath: string;
  dirs: Map<string, RawDirBuilder>;
  files: DiffFileEntry[];
}

function compressDir(dir: RawDirBuilder, depth: number): TreeDirNode {
  let current = dir;
  let combinedName = dir.name;

  while (current.files.length === 0 && current.dirs.size === 1) {
    const onlyChild = Array.from(current.dirs.values())[0];
    combinedName = `${combinedName}/${onlyChild.name}`;
    current = onlyChild;
  }

  const dirChildren = Array.from(current.dirs.values())
    .sort((a, b) => nameCollator.compare(a.name, b.name))
    .map((child) => compressDir(child, depth + 1));

  const fileChildren: TreeFileNode[] = [...current.files]
    .sort((a, b) => nameCollator.compare(a.path, b.path))
    .map((entry) => {
      const segments = entry.path.split("/");
      return {
        kind: "file",
        id: `file:${entry.path}`,
        name: segments[segments.length - 1] ?? entry.path,
        fullPath: entry.path,
        depth: depth + 1,
        entry,
      };
    });

  const children: TreeNode[] = [...dirChildren, ...fileChildren];
  let fileCount = fileChildren.length;
  let reviewedCount = fileChildren.filter((f) => f.entry.reviewStatus === "reviewed").length;
  let autoAcceptedCount = fileChildren.filter(
    (f) => f.entry.autoAccepted && f.entry.reviewStatus === "reviewed",
  ).length;
  const descendantPaths: string[] = [];

  for (const childDir of dirChildren) {
    fileCount += childDir.fileCount;
    reviewedCount += childDir.reviewedCount;
    autoAcceptedCount += childDir.autoAcceptedCount;
    descendantPaths.push(...childDir.descendantPaths);
  }
  for (const fileNode of fileChildren) {
    descendantPaths.push(fileNode.fullPath);
  }

  return {
    kind: "dir",
    id: `dir:${current.fullPath}`,
    name: combinedName,
    fullPath: current.fullPath,
    depth,
    children,
    fileCount,
    reviewedCount,
    autoAcceptedCount,
    descendantPaths,
  };
}

export function buildCompressedFileTree(
  entries: DiffFileEntry[],
  options: FileTreeFilterOptions,
): {
  mainTree: TreeNode[];
  visibleMainCount: number;
} {
  const mainFiles: DiffFileEntry[] = [];

  for (const entry of entries) {
    if (!matchesFileSearch(entry, options.query)) {
      continue;
    }

    if (
      !matchesFileFilter(entry, options.filter ?? "all") &&
      !(
        entry.reviewStatus !== "reviewed" &&
        options.retainPaths?.has(entry.path)
      )
    ) {
      continue;
    }
    mainFiles.push(entry);
  }

  const root: RawDirBuilder = {
    name: "",
    fullPath: "",
    dirs: new Map(),
    files: [],
  };

  for (const entry of mainFiles) {
    const parts = entry.path.split("/");
    if (parts.length === 1) {
      root.files.push(entry);
      continue;
    }
    let cursor = root;
    let accum = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      accum = accum ? `${accum}/${part}` : part;
      let next = cursor.dirs.get(part);
      if (!next) {
        next = { name: part, fullPath: accum, dirs: new Map(), files: [] };
        cursor.dirs.set(part, next);
      }
      cursor = next;
    }
    cursor.files.push(entry);
  }

  const dirNodes = Array.from(root.dirs.values())
    .sort((a, b) => nameCollator.compare(a.name, b.name))
    .map((d) => compressDir(d, 0));

  const rootFileNodes: TreeFileNode[] = [...root.files]
    .sort((a, b) => nameCollator.compare(a.path, b.path))
    .map((entry) => ({
      kind: "file",
      id: `file:${entry.path}`,
      name: entry.path,
      fullPath: entry.path,
      depth: 0,
      entry,
    }));

  return {
    mainTree: [...dirNodes, ...rootFileNodes],
    visibleMainCount: mainFiles.length,
  };
}

export function flattenVisibleTree(
  nodes: TreeNode[],
  collapsedDirIds: Set<string>,
): VisibleTreeRow[] {
  const rows: VisibleTreeRow[] = [];

  const visit = (list: TreeNode[], parentId: string | null) => {
    const setSize = list.length;
    list.forEach((node, index) => {
      const posInSet = index + 1;
      if (node.kind === "dir") {
        const isExpanded = !collapsedDirIds.has(node.id);
        rows.push({
          kind: "dir",
          id: node.id,
          name: node.name,
          fullPath: node.fullPath,
          depth: node.depth,
          setSize,
          posInSet,
          parentId,
          isExpanded,
          fileCount: node.fileCount,
          reviewedCount: node.reviewedCount,
          autoAcceptedCount: node.autoAcceptedCount,
          descendantPaths: node.descendantPaths,
        });
        if (isExpanded) {
          visit(node.children, node.id);
        }
      } else {
        rows.push({
          kind: "file",
          id: node.id,
          name: node.name,
          fullPath: node.fullPath,
          depth: node.depth,
          setSize,
          posInSet,
          parentId,
          entry: node.entry,
        });
      }
    });
  };

  visit(nodes, null);
  return rows;
}

export function flattenTreeEntries(nodes: TreeNode[]): DiffFileEntry[] {
  const result: DiffFileEntry[] = [];

  const visit = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.kind === "dir") {
        visit(node.children);
      } else {
        result.push(node.entry);
      }
    }
  };

  visit(nodes);
  return result;
}

export function findAncestorDirIds(
  nodes: TreeNode[],
  targetPath: string,
): string[] | null {
  for (const node of nodes) {
    if (node.kind === "file") {
      if (node.fullPath === targetPath) {
        return [];
      }
      continue;
    }
    const found = findAncestorDirIds(node.children, targetPath);
    if (found !== null) {
      return [node.id, ...found];
    }
  }
  return null;
}

export function collectFullyReviewedDirIds(nodes: TreeNode[]): Set<string> {
  const result = new Set<string>();

  const visit = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.kind !== "dir") continue;
      if (node.fileCount > 0 && node.reviewedCount === node.fileCount) {
        result.add(node.id);
      }
      visit(node.children);
    }
  };

  visit(nodes);
  return result;
}
