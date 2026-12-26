import type { FastifyInstance, FastifyReply } from "fastify";
import type { SessionInfo } from "../shared/apiTypes.js";
import {
  InvalidNavigationTreeError,
  NAVIGATION_TREE_ROUTES,
  parseFolderWrite,
  parsePinWrite,
  parsePlacementWrite,
  type NavigationTreeSession,
  type NavigationTreeSnapshot,
} from "../shared/navigationTree.js";
import type { SessionFolderStore } from "./storage/sessionFolderStore.js";
import { SessionFolderConflictError } from "./storage/sessionFolderStore.js";
import type { SessionPinStore } from "./storage/sessionPinStore.js";

export interface NavigationTreeSessionEntry {
  id: string;
  path: string;
  cwd: string;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
  name?: string;
  parentSessionPath?: string;
  interventionRequired?: boolean;
  agentSubsession?: boolean;
  metadata?: SessionInfo["metadata"];
}

export interface NavigationTreeArchivedEntry {
  sessionId: string;
  cwd: string;
  archivedAt: string;
  originalPath?: string;
  archivePath?: string;
  created?: string;
  modified?: string;
  messageCount?: number;
  firstMessage?: string;
  name?: string;
  parentSessionPath?: string;
  metadata?: SessionInfo["metadata"];
}

export interface NavigationTreeDependencies {
  folders: SessionFolderStore;
  pins: SessionPinStore;
  sessions: { listAll(): Promise<readonly NavigationTreeSessionEntry[]> };
  archives: { list(): Promise<readonly NavigationTreeArchivedEntry[]> };
  attribution: {
    attribute(cwds: Iterable<string>): Promise<ReadonlyMap<string, { projectId: string; workspaceId: string }>>;
  };
  logger: { warn(details: Record<string, unknown>, message: string): void };
  /**
   * Session ids the daemon is hosting right now. A session has no file until
   * its first message, so the catalog cannot list it yet; its placement must
   * still survive pruning, or a row started inside a folder would be dropped
   * before it ever becomes durable.
   */
  activeSessionIds?: () => Iterable<string>;
  /** Published after any committed structural change, so other browsers refetch. */
  onChanged?: () => void;
  /** Reuse of one catalog read for a burst of loads; structural writes clear it. */
  cacheTtlMs?: number;
  now?: () => number;
}

/**
 * The whole flat catalog the tree renders: every session the daemon knows,
 * joined to the project and workspace that own its cwd. Sessions whose cwd
 * matches no registered workspace stay in the list without ids, which is how
 * they reach the browser's (no project) bucket instead of disappearing.
 */
export function buildNavigationTreeSessions(
  sessions: readonly NavigationTreeSessionEntry[],
  archives: readonly NavigationTreeArchivedEntry[],
  attribution: ReadonlyMap<string, { projectId: string; workspaceId: string }>,
): NavigationTreeSession[] {
  const active: NavigationTreeSession[] = sessions.map((session) => ({
    id: session.id,
    path: session.path,
    cwd: session.cwd,
    created: session.created.toISOString(),
    modified: session.modified.toISOString(),
    messageCount: session.messageCount,
    firstMessage: session.firstMessage,
    ...(session.name === undefined || session.name === "" ? {} : { name: session.name }),
    ...(session.parentSessionPath === undefined ? {} : { parentSessionPath: session.parentSessionPath }),
    ...(session.interventionRequired === true ? { interventionRequired: true } : {}),
    ...(session.agentSubsession === true ? { agentSubsession: true } : {}),
    ...(session.metadata === undefined ? {} : { metadata: session.metadata }),
    ...scopeFor(attribution.get(session.cwd)),
  }));
  const archived: NavigationTreeSession[] = archives.map((record) => ({
    id: record.sessionId,
    path: record.originalPath ?? record.archivePath ?? "",
    cwd: record.cwd,
    created: record.created ?? record.archivedAt,
    modified: record.modified ?? record.created ?? record.archivedAt,
    messageCount: record.messageCount ?? 0,
    firstMessage: record.firstMessage ?? "",
    archived: true,
    archivedAt: record.archivedAt,
    ...(record.name === undefined || record.name === "" ? {} : { name: record.name }),
    ...(record.parentSessionPath === undefined ? {} : { parentSessionPath: record.parentSessionPath }),
    ...(record.metadata === undefined ? {} : { metadata: record.metadata }),
    ...scopeFor(attribution.get(record.cwd)),
  }));
  return [...active, ...archived];
}

function scopeFor(attribution: { projectId: string; workspaceId: string } | undefined): Pick<NavigationTreeSession, "projectId" | "workspaceId"> {
  return attribution === undefined ? {} : { projectId: attribution.projectId, workspaceId: attribution.workspaceId };
}

export interface NavigationTreeRouteHandle {
  /** Drop the short-lived snapshot cache after a session catalog change (name, creation). */
  invalidate: () => void;
}

export function registerNavigationTreeRoutes(
  app: FastifyInstance,
  dependencies: NavigationTreeDependencies,
  prefix = "",
): NavigationTreeRouteHandle {
  const now = dependencies.now ?? (() => Date.now());
  const cacheTtlMs = dependencies.cacheTtlMs ?? 2_000;
  let cached: { expiresAt: number; snapshot: Promise<NavigationTreeSnapshot> } | undefined;
  const invalidate = (): void => { cached = undefined; };
  const changed = (): void => { invalidate(); dependencies.onChanged?.(); };

  const snapshot = (): Promise<NavigationTreeSnapshot> => {
    const current = cached;
    if (current !== undefined && now() < current.expiresAt) return current.snapshot;
    const entry = { expiresAt: now() + cacheTtlMs, snapshot: loadSnapshot() };
    cached = entry;
    // A failed read is not cached: the next request retries.
    entry.snapshot.catch(() => { if (cached === entry) cached = undefined; });
    return entry.snapshot;
  };

  const loadSnapshot = async (): Promise<NavigationTreeSnapshot> => {
    const [folders, pins, sessions, archives] = await Promise.all([
      dependencies.folders.get(),
      dependencies.pins.sessionIds(),
      dependencies.sessions.listAll(),
      dependencies.archives.list(),
    ]);
    const attributions = await dependencies.attribution.attribute([...sessions, ...archives].map((entry) => entry.cwd));
    const catalog = buildNavigationTreeSessions(sessions, archives, attributions);
    const resolvable = new Set(catalog.map((session) => session.id));
    for (const sessionId of dependencies.activeSessionIds?.() ?? []) resolvable.add(sessionId);
    const pruned = await dependencies.folders.prune(resolvable);
    if (pruned.revision !== folders.revision) dependencies.logger.warn({ sessionCount: resolvable.size }, "pruned session folder placements with no resolvable session");
    return { ...pruned, sessionIds: [...pins], sessions: catalog };
  };

  app.get(`${prefix}${NAVIGATION_TREE_ROUTES.tree}`, async (_request, reply) => {
    try {
      return await snapshot();
    } catch (error) {
      dependencies.logger.warn({ err: error }, "navigation tree load failed");
      return reply.code(500).send({ error: "Navigation tree is unavailable" });
    }
  });

  app.put(`${prefix}${NAVIGATION_TREE_ROUTES.folders}`, async (request, reply) => {
    let write;
    try {
      write = parseFolderWrite(request.body);
    } catch (error) {
      return invalidTree(reply, error);
    }
    try {
      const state = await dependencies.folders.put(write);
      changed();
      return state;
    } catch (error) {
      return folderWriteError(reply, error);
    }
  });

  app.put<{ Params: { sessionId: string } }>(`${prefix}${NAVIGATION_TREE_ROUTES.placement}`, async (request, reply) => {
    let placement;
    try {
      placement = parsePlacementWrite(request.body);
    } catch (error) {
      return invalidTree(reply, error);
    }
    if (request.params.sessionId === "") return reply.code(400).send({ error: "Session id is required" });
    try {
      const state = await dependencies.folders.setPlacement(request.params.sessionId, placement.folderIds);
      changed();
      return state;
    } catch (error) {
      return folderWriteError(reply, error);
    }
  });

  app.get(`${prefix}${NAVIGATION_TREE_ROUTES.pins}`, async () => ({ sessionIds: await dependencies.pins.sessionIds() }));

  app.put(`${prefix}${NAVIGATION_TREE_ROUTES.pins}`, async (request, reply) => {
    let write;
    try {
      write = parsePinWrite(request.body);
    } catch (error) {
      return invalidTree(reply, error);
    }
    try {
      return { sessionIds: await dependencies.pins.setSessionIds(write.sessionIds) };
    } catch (error) {
      return folderWriteError(reply, error);
    }
  });

  return { invalidate };
}

function invalidTree(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof InvalidNavigationTreeError) return reply.code(400).send({ error: error.message });
  throw error;
}

function folderWriteError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof SessionFolderConflictError) {
    return reply.code(409).send({ error: error.message, ...error.current });
  }
  return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
}
