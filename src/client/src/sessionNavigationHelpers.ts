import type { SessionInfo } from "./api";
import type { NavigationTreeSession, NavigationTreeSnapshot } from "../../shared/navigationTree";

/**
 * Navigation fallbacks that used to live with the unmounted `SessionList`.
 * They stay small and independent so the old list module has no production
 * importer and the bundler can drop it.
 */
export function sessionNavigationCandidates(
  sessions: SessionInfo[],
  options: { collapsed?: boolean | undefined } = {},
): SessionInfo[] {
  if (options.collapsed === true) return [];
  return sessions.filter((session) => session.archived !== true);
}

export function unreadSessionCount(sessions: readonly SessionInfo[], unreadSessionIds: ReadonlySet<string>): number {
  return sessions.filter((session) => session.archived !== true && unreadSessionIds.has(session.id)).length;
}

/**
 * The daemon catalog lists session files, so a session created but not yet
 * given its first message is invisible to it. Merge the browser's extra rows
 * (already scoped to their project/workspace) and their memory-only folder
 * placements into the catalog snapshot. Once a row becomes durable the daemon
 * lists it, and the merge stops adding it.
 */
export function mergeTransientNavigation(input: {
  base: NavigationTreeSnapshot;
  sessions: readonly NavigationTreeSession[];
  placements: Readonly<Record<string, readonly string[]>>;
}): NavigationTreeSnapshot {
  const known = new Set(input.base.sessions.map((session) => session.id));
  const extra = input.sessions.filter((session) => !known.has(session.id));
  const placementIds = Object.keys(input.placements);
  if (extra.length === 0 && placementIds.length === 0) return input.base;
  const placements: Record<string, string[]> = { ...input.base.placements };
  for (const [sessionId, folderIds] of Object.entries(input.placements)) placements[sessionId] = [...folderIds];
  return {
    ...input.base,
    placements,
    sessions: extra.length === 0 ? input.base.sessions : [...input.base.sessions, ...extra],
  };
}
