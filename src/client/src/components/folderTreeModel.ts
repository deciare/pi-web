import type { NavigationTreeSession, SessionFolder } from "../../../shared/navigationTree";
import type { SessionActivity, SessionStatus } from "../api";
import { isCachedNewSessionInfo } from "../cachedNewSessions";
import { normalizeSessionPath } from "../sessionPaths";
import { isSessionActive } from "../../../shared/activity";
import { CORE_STATUS_FLAGS, type StatusFlags } from "../../../shared/machineStatus";
import type { ActivityIndicatorKind } from "./activityBadge";

export interface SessionNode {
  kind: "session";
  session: NavigationTreeSession;
  /** Absolute visual depth: folder depth plus session nesting. */
  depth: number;
  /** Nesting among sessions only, so a folder child is not marked as a subsession. */
  sessionDepth: number;
  /** None for Ungrouped and for the archived section. */
  folderId: string | null;
  children: SessionNode[];
  /** Parent path is recorded but no visible session answers to it. */
  hasMissingParent: boolean;
  /** The parent is visible, but rendered in another folder or group because this session has its own placement. */
  parentElsewhere: boolean;
}

export interface FolderNode {
  kind: "folder";
  folder: SessionFolder;
  depth: number;
  children: TreeNode[];
  /** Sessions in this folder and every descendant folder. */
  sessionCount: number;
}

export type TreeNode = FolderNode | SessionNode;

export interface SessionTreeInput {
  sessions: readonly NavigationTreeSession[];
  folders: readonly SessionFolder[];
  placements: Readonly<Record<string, readonly string[]>>;
  pinnedSessionIds: readonly string[];
  /** `"current"` limits rows to the selected project and workspace; `"all"` shows every session. */
  filter: "current" | "all";
  currentProjectId?: string | undefined;
  currentWorkspaceId?: string | undefined;
  /** Case-insensitive name filter; matching ancestor folders keep their matched branches. */
  query?: string | undefined;
}

export interface SessionTreeModel {
  folders: FolderNode[];
  ungrouped: SessionNode[];
  archived: SessionNode[];
  /** Sessions in the active filter, ignoring archive. */
  visibleSessionCount: number;
}

/**
 * Pure projection from daemon state to the rendered tree. Folders always
 * render, even when the active filter empties them: the structure is one
 * stable thing in both modes, and only the session rows below it change.
 *
 * Placement wins over cwd: a session in a folder stays there after it moves to
 * another project, which is why grouping is keyed by session id rather than by
 * path.
 */
export function buildSessionTree(input: SessionTreeInput): SessionTreeModel {
  const visible = input.sessions.filter((session) => sessionMatchesFilter(session, input));
  const active = visible.filter((session) => session.archived !== true);
  const archived = visible.filter((session) => session.archived === true);
  const folderFor = resolveSessionFolders(input);
  const visiblePaths = new Set(visible.filter((session) => session.path !== "").map((session) => normalizeSessionPath(session.path)));

  const sessionsByFolder = new Map<string | null, NavigationTreeSession[]>();
  for (const session of active) {
    const folderId = folderFor.get(session.id) ?? null;
    sessionsByFolder.set(folderId, [...(sessionsByFolder.get(folderId) ?? []), session]);
  }

  const sessionNodes = (sessions: readonly NavigationTreeSession[], folderId: string | null, baseDepth: number): SessionNode[] =>
    nestSessions(sessions, folderId, input.pinnedSessionIds, baseDepth, visiblePaths);

  const childrenOf = (parentId: string | null): SessionFolder[] =>
    sortFolders(input.folders.filter((folder) => folder.parentId === parentId));

  const folderNode = (folder: SessionFolder, depth: number): FolderNode => {
    const childFolders = childrenOf(folder.id).map((child) => folderNode(child, depth + 1));
    const ownSessions = sessionNodes(sessionsByFolder.get(folder.id) ?? [], folder.id, depth + 1);
    const sessionCount = childFolders.reduce((total, child) => total + child.sessionCount, 0)
      + countNested(ownSessions);
    return { kind: "folder", folder, depth, children: [...childFolders, ...ownSessions], sessionCount };
  };

  const model: SessionTreeModel = {
    folders: childrenOf(null).map((folder) => folderNode(folder, 0)),
    ungrouped: sessionNodes(sessionsByFolder.get(null) ?? [], null, 1),
    archived: sessionNodes([...archived].sort(byModifiedDescending), null, 1),
    visibleSessionCount: active.length,
  };
  const query = (input.query ?? "").trim().toLowerCase();
  return query === "" ? model : filterTreeByQuery(model, query);
}

function sessionLabelText(session: Pick<NavigationTreeSession, "name" | "firstMessage" | "id">): string {
  if (session.name !== undefined && session.name !== "") return session.name;
  return session.firstMessage !== "" ? session.firstMessage : session.id;
}

/** Whether a session's visible label contains the filter text. An empty query matches everything. */
export function sessionMatchesQuery(session: Pick<NavigationTreeSession, "name" | "firstMessage" | "id">, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle === "" || sessionLabelText(session).toLowerCase().includes(needle);
}

function filterTreeByQuery(model: SessionTreeModel, query: string): SessionTreeModel {
  const keepSessions = (nodes: SessionNode[], ancestorMatched: boolean): SessionNode[] => {
    const kept: SessionNode[] = [];
    for (const node of nodes) {
      const matched = ancestorMatched || sessionMatchesQuery(node.session, query);
      const children = keepSessions(node.children, ancestorMatched);
      if (matched || children.length > 0) kept.push({ ...node, children });
    }
    return kept;
  };
  const filterFolder = (node: FolderNode, ancestorMatched: boolean): FolderNode | undefined => {
    const matched = ancestorMatched || node.folder.name.toLowerCase().includes(query);
    const children: TreeNode[] = [];
    for (const child of node.children) {
      if (child.kind === "folder") {
        const kept = filterFolder(child, matched);
        if (kept !== undefined) children.push(kept);
      } else {
        children.push(...keepSessions([child], matched));
      }
    }
    if (!matched && children.length === 0) return undefined;
    const sessionCount = children.reduce((total, child) => total + (child.kind === "folder" ? child.sessionCount : 1 + countNested(child.children)), 0);
    return { ...node, children, sessionCount };
  };
  const folders: FolderNode[] = [];
  for (const node of model.folders) {
    const kept = filterFolder(node, false);
    if (kept !== undefined) folders.push(kept);
  }
  const ungrouped = keepSessions(model.ungrouped, false);
  const archived = keepSessions(model.archived, false);
  const visibleSessionCount = folders.reduce((total, node) => total + node.sessionCount, 0) + countNested(ungrouped);
  return { folders, ungrouped, archived, visibleSessionCount };
}

/**
 * Compact last-active annotation: minutes, hours, days or weeks. Weeks are
 * the coarsest unit on purpose — month and year rounding stops being useful
 * for locating a session. Empty for under a minute so the caller can localize
 * "now".
 */
export function shortSessionAge(modified: string, now = Date.now()): string {
  const parsed = Date.parse(modified);
  if (Number.isNaN(parsed)) return "";
  const diff = Math.max(0, now - parsed);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const week = 7 * day;
  if (diff < minute) return "";
  if (diff < hour) return `${Math.floor(diff / minute)}m`;
  if (diff < day) return `${Math.floor(diff / hour)}h`;
  if (diff < week) return `${Math.floor(diff / day)}d`;
  return `${Math.floor(diff / week)}w`;
}

/**
 * The folder each visible session is rendered in. An explicit placement wins;
 * a session with none follows its nearest visible ancestor, so a spawned child
 * is shown with its parent instead of stranded in Ungrouped. Resolving through
 * the ancestor chain also means moving a parent takes its unplaced children
 * along without writing a placement for each one.
 */
export function resolveSessionFolders(
  input: Pick<SessionTreeInput, "sessions" | "folders" | "placements" | "filter" | "currentProjectId" | "currentWorkspaceId">,
): Map<string, string | null> {
  const visible = input.sessions.filter((session) => sessionMatchesFilter(session, input));
  const folderIds = new Set(input.folders.map((folder) => folder.id));
  const placedIn = (session: NavigationTreeSession): string | null => {
    const folderId = input.placements[session.id]?.[0];
    return folderId !== undefined && folderIds.has(folderId) ? folderId : null;
  };
  const byPath = new Map(visible.flatMap((session) => session.path === "" ? [] : [[normalizeSessionPath(session.path), session] as const]));
  const resolved = new Map<string, string | null>();
  const resolve = (session: NavigationTreeSession, ancestors: ReadonlySet<string>): string | null => {
    const known = resolved.get(session.id);
    if (known !== undefined) return known;
    const own = placedIn(session);
    let folderId = own;
    if (own === null && session.parentSessionPath !== undefined && !ancestors.has(session.id)) {
      const parent = byPath.get(normalizeSessionPath(session.parentSessionPath));
      if (parent !== undefined) folderId = resolve(parent, new Set(ancestors).add(session.id));
    }
    resolved.set(session.id, folderId);
    return folderId;
  };
  for (const session of visible) resolve(session, new Set());
  return resolved;
}

export function sessionMatchesFilter(session: NavigationTreeSession, input: Pick<SessionTreeInput, "filter" | "currentProjectId" | "currentWorkspaceId">): boolean {
  if (input.filter === "all") return true;
  if (input.currentProjectId === undefined) return session.projectId === undefined;
  if (session.projectId !== input.currentProjectId) return false;
  return input.currentWorkspaceId === undefined || session.workspaceId === input.currentWorkspaceId;
}

export function nestSessions(
  sessions: readonly NavigationTreeSession[],
  folderId: string | null,
  pinnedSessionIds: readonly string[] = [],
  baseDepth = 0,
  knownPaths?: ReadonlySet<string>,
): SessionNode[] {
  const byPath = new Map(sessions.flatMap((session) => session.path === "" ? [] : [[normalizeSessionPath(session.path), session] as const]));
  const visiblePaths = knownPaths ?? new Set(byPath.keys());
  const childrenByParent = new Map<string, NavigationTreeSession[]>();
  const roots: NavigationTreeSession[] = [];
  for (const session of sessions) {
    const parent = session.parentSessionPath === undefined ? undefined : byPath.get(normalizeSessionPath(session.parentSessionPath));
    if (parent === undefined) {
      roots.push(session);
      continue;
    }
    childrenByParent.set(parent.id, [...(childrenByParent.get(parent.id) ?? []), session]);
  }
  for (const list of childrenByParent.values()) list.sort(byModifiedDescending);
  const pinOrder = new Map(pinnedSessionIds.map((id, index) => [id, index]));
  const nodes = (list: readonly NavigationTreeSession[], depth: number, sessionDepth: number): SessionNode[] =>
    list.map((session) => ({
      kind: "session",
      session,
      depth,
      sessionDepth,
      folderId,
      hasMissingParent: session.parentSessionPath !== undefined && !visiblePaths.has(normalizeSessionPath(session.parentSessionPath)),
      parentElsewhere: session.parentSessionPath !== undefined && visiblePaths.has(normalizeSessionPath(session.parentSessionPath)) && !byPath.has(normalizeSessionPath(session.parentSessionPath)),
      children: nodes(childrenByParent.get(session.id) ?? [], depth + 1, sessionDepth + 1),
    }));
  return nodes(roots.sort((left, right) => {
    const leftPin = pinOrder.get(left.id);
    const rightPin = pinOrder.get(right.id);
    if (leftPin === undefined && rightPin === undefined) return byModifiedDescending(left, right);
    if (leftPin === undefined) return 1;
    if (rightPin === undefined) return -1;
    return leftPin - rightPin;
  }), baseDepth, 0);
}

/** Folders are always alphabetical; a numbered or prefixed name is the way to choose an order. */
export function sortFolders(folders: readonly SessionFolder[]): SessionFolder[] {
  return [...folders].sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

/** Rejects a drop that would detach a folder from under itself. */
export function isFolderDescendant(folders: readonly SessionFolder[], candidateId: string, folderId: string): boolean {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  let current: string | null = candidateId;
  const seen = new Set<string>();
  while (current !== null && !seen.has(current)) {
    if (current === folderId) return true;
    seen.add(current);
    current = byId.get(current)?.parentId ?? null;
  }
  return false;
}

export function countNested(nodes: readonly SessionNode[]): number {
  return nodes.reduce((total, node) => total + 1 + countNested(node.children), 0);
}

function byModifiedDescending(left: NavigationTreeSession, right: NavigationTreeSession): number {
  return Date.parse(right.modified) - Date.parse(left.modified);
}

/**
 * Row attention rules, restated here rather than imported from `SessionList`
 * so the unmounted component stays out of the shipped bundle. The semantics
 * are the same: the daemon's complete status projection owns working and
 * intervention state, live status is only a compatibility fallback, and
 * cached-new or archived rows never carry unread.
 */
export function treeRowActivityKind(
  session: NavigationTreeSession,
  status: SessionStatus | undefined,
  activity: SessionActivity | undefined,
  sending: boolean,
  sessionFlags?: Readonly<Record<string, StatusFlags>>,
): ActivityIndicatorKind | undefined {
  if (isCachedNewSessionInfo(session) || session.archived === true) return undefined;
  const intervention = sessionFlags !== undefined
    ? sessionFlags[session.id]?.[CORE_STATUS_FLAGS.interventionRequired] === true
    : (status?.sessionId === session.id ? status.interventionRequired : undefined) ?? session.interventionRequired;
  if (intervention === true) return "intervention-required";
  if (sending) return "sending";
  return treeRowIsWorking(session, status, activity, sessionFlags) ? "session" : undefined;
}

export function treeRowIsWorking(
  session: NavigationTreeSession,
  status: SessionStatus | undefined,
  activity: SessionActivity | undefined,
  sessionFlags?: Readonly<Record<string, StatusFlags>>,
): boolean {
  return sessionFlags === undefined
    ? isSessionActive(status, activity)
    : sessionFlags[session.id]?.[CORE_STATUS_FLAGS.working] === true;
}

export function treeRowUnread(session: NavigationTreeSession, unreadSessionIds: ReadonlySet<string>): boolean {
  if (isCachedNewSessionInfo(session) || session.archived === true) return false;
  return unreadSessionIds.has(session.id);
}

/** Depth-first folder order, used by the move-to-folder dialog's indented list. */
export function flattenFolders(folders: readonly SessionFolder[], parentId: string | null = null, depth = 0): { folder: SessionFolder; depth: number }[] {
  return sortFolders(folders.filter((folder) => folder.parentId === parentId))
    .flatMap((folder) => [{ folder, depth }, ...flattenFolders(folders, folder.id, depth + 1)]);
}

export function flattenSessionNodes(nodes: readonly TreeNode[]): SessionNode[] {
  return nodes.flatMap((node) => node.kind === "folder"
    ? flattenSessionNodes(node.children)
    : [node, ...flattenSessionNodes(node.children)]);
}
