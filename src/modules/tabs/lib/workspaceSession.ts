import { LazyStore } from "@tauri-apps/plugin-store";
import type { PaneNode, SplitDir } from "@/modules/terminal/lib/panes";
import {
  MAX_PANES_PER_TAB,
  type EditorTab,
  type PreviewTab,
  type Tab,
  type TerminalTab,
} from "./useTabs";

export type RestorableTerminalTab = Pick<
  TerminalTab,
  "id" | "kind" | "title" | "cwd" | "paneTree" | "activeLeafId" | "private"
>;

export type RestorableEditorTab = Pick<
  EditorTab,
  "id" | "kind" | "title" | "path" | "preview"
> & {
  dirty: false;
};

export type RestorablePreviewTab = Pick<
  PreviewTab,
  "id" | "kind" | "title" | "url"
>;

export type RestorableTab =
  | RestorableTerminalTab
  | RestorableEditorTab
  | RestorablePreviewTab;

export type WorkspaceSessionSnapshot = {
  version: 1;
  savedAt: number;
  activeId: number;
  tabs: RestorableTab[];
};

export type RestoredWorkspaceSession = {
  activeId: number;
  tabs: RestorableTab[];
};

const STORE_PATH = "terax-workspace-session.json";
const KEY_SESSION = "workspaceSession";

const store = new LazyStore(STORE_PATH, { defaults: {}, autoSave: 250 });

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : fallback;
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path || "file";
}

function titleFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host || url || "preview";
  } catch {
    return url || "preview";
  }
}

function clonePaneNode(node: PaneNode): PaneNode {
  if (node.kind === "leaf") {
    return { kind: "leaf", id: node.id, cwd: node.cwd };
  }
  return {
    kind: "split",
    id: node.id,
    dir: node.dir,
    children: node.children.map(clonePaneNode),
  };
}

function collectLeafIds(node: PaneNode): number[] {
  if (node.kind === "leaf") return [node.id];
  return node.children.flatMap(collectLeafIds);
}

function parsePaneNode(
  value: unknown,
  usedIds: Set<number>,
): PaneNode | null {
  if (!isObject(value)) return null;
  if (!isSafeId(value.id) || usedIds.has(value.id)) return null;
  usedIds.add(value.id);

  if (value.kind === "leaf") {
    return {
      kind: "leaf",
      id: value.id,
      ...(typeof value.cwd === "string" && { cwd: value.cwd }),
    };
  }

  if (value.kind !== "split") return null;
  const dir = value.dir;
  if (dir !== "row" && dir !== "col") return null;
  if (!Array.isArray(value.children) || value.children.length < 1) return null;

  const children: PaneNode[] = [];
  for (const child of value.children) {
    const parsed = parsePaneNode(child, usedIds);
    if (!parsed) return null;
    children.push(parsed);
  }

  return {
    kind: "split",
    id: value.id,
    dir: dir as SplitDir,
    children,
  };
}

function parseTab(value: unknown): RestorableTab | null {
  if (!isObject(value) || !isSafeId(value.id)) return null;

  if (value.kind === "terminal") {
    const usedPaneIds = new Set<number>();
    const paneTree = parsePaneNode(value.paneTree, usedPaneIds);
    if (!paneTree) return null;
    const leaves = collectLeafIds(paneTree);
    if (leaves.length < 1 || leaves.length > MAX_PANES_PER_TAB) return null;
    const activeLeafId =
      isSafeId(value.activeLeafId) && leaves.includes(value.activeLeafId)
        ? value.activeLeafId
        : leaves[0];
    return {
      id: value.id,
      kind: "terminal",
      title: text(value.title, value.private === true ? "private" : "shell"),
      ...(typeof value.cwd === "string" && { cwd: value.cwd }),
      paneTree,
      activeLeafId,
      ...(value.private === true && { private: true }),
    };
  }

  if (value.kind === "editor") {
    if (typeof value.path !== "string" || value.path.length === 0) return null;
    return {
      id: value.id,
      kind: "editor",
      title: text(value.title, basename(value.path)),
      path: value.path,
      dirty: false,
      preview: value.preview === true,
    };
  }

  if (value.kind === "preview") {
    if (typeof value.url !== "string") return null;
    return {
      id: value.id,
      kind: "preview",
      title: text(value.title, titleFromUrl(value.url)),
      url: value.url,
    };
  }

  return null;
}

function serializeTab(tab: Tab): RestorableTab | null {
  if (tab.kind === "terminal") {
    return {
      id: tab.id,
      kind: "terminal",
      title: tab.title,
      ...(tab.cwd !== undefined && { cwd: tab.cwd }),
      paneTree: clonePaneNode(tab.paneTree),
      activeLeafId: tab.activeLeafId,
      ...(tab.private === true && { private: true }),
    };
  }

  if (tab.kind === "editor") {
    return {
      id: tab.id,
      kind: "editor",
      title: tab.title,
      path: tab.path,
      dirty: false,
      preview: tab.preview,
    };
  }

  if (tab.kind === "preview") {
    return {
      id: tab.id,
      kind: "preview",
      title: tab.title,
      url: tab.url,
    };
  }

  return null;
}

export function createWorkspaceSessionSnapshot(
  tabs: Tab[],
  activeId: number,
): WorkspaceSessionSnapshot | null {
  const restorableTabs = tabs
    .map(serializeTab)
    .filter((tab): tab is RestorableTab => tab !== null);

  if (restorableTabs.length === 0) return null;

  return {
    version: 1,
    savedAt: Date.now(),
    activeId: restorableTabs.some((tab) => tab.id === activeId)
      ? activeId
      : restorableTabs[0].id,
    tabs: restorableTabs,
  };
}

export function parseWorkspaceSessionSnapshot(
  value: unknown,
): RestoredWorkspaceSession | null {
  if (!isObject(value) || value.version !== 1 || !Array.isArray(value.tabs)) {
    return null;
  }

  const usedTabIds = new Set<number>();
  const tabs: RestorableTab[] = [];
  for (const rawTab of value.tabs) {
    const tab = parseTab(rawTab);
    if (!tab || usedTabIds.has(tab.id)) continue;
    usedTabIds.add(tab.id);
    tabs.push(tab);
  }

  if (tabs.length === 0) return null;
  const activeId =
    isSafeId(value.activeId) && tabs.some((tab) => tab.id === value.activeId)
      ? value.activeId
      : tabs[0].id;

  return { activeId, tabs };
}

export async function loadWorkspaceSession(): Promise<RestoredWorkspaceSession | null> {
  try {
    const raw = await store.get<unknown>(KEY_SESSION);
    return parseWorkspaceSessionSnapshot(raw);
  } catch (error) {
    console.warn("[terax] Failed to load workspace session:", error);
    return null;
  }
}

export async function saveWorkspaceSession(
  tabs: Tab[],
  activeId: number,
): Promise<void> {
  const snapshot = createWorkspaceSessionSnapshot(tabs, activeId);
  if (!snapshot) return;
  try {
    await store.set(KEY_SESSION, snapshot);
    await store.save();
  } catch (error) {
    console.warn("[terax] Failed to save workspace session:", error);
  }
}
