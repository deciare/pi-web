import type { SessionInfo } from "./api";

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
