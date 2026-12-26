import type { Project, Workspace } from "./api";

/**
 * One row the move picker offers.
 *
 * A target is always a *workspace* path, because that is what the daemon
 * validates and what the session's store directory is derived from. The
 * project's own workspace is collapsed into the project's entry; every other
 * workspace (a git worktree, usually) is offered beneath it.
 */
export interface MoveSessionTarget {
  project: Project;
  /** Path the session will run in. */
  cwd: string;
  /**
   * Workspace id for the navigation that follows. Absent only when the
   * project's workspaces could not be listed, in which case the project's own
   * path is offered and the app resolves the workspace itself.
   */
  workspaceId?: string;
  /** Worktree label; absent for the project's own entry. */
  workspaceLabel?: string;
  /** True for the session's present location: shown, but not offered. */
  current: boolean;
}

/** Trailing separators and the separator style differ between writers; the path does not. */
function pathKey(path: string): string {
  const unified = path.replace(/\\/gu, "/");
  const trimmed = unified.replace(/\/+$/u, "");
  return trimmed === "" ? "/" : trimmed;
}

export function sameWorkspacePath(left: string, right: string): boolean {
  return pathKey(left) === pathKey(right);
}

/**
 * Build the picker's rows: for each project, its own workspace first and then
 * its other workspaces, in the order the projects are already displayed.
 *
 * A project with no listable workspaces still gets one row, built from the
 * project's own path. It is not a silent failure: the daemon refuses a path no
 * registered project claims, and the message it returns is the honest answer.
 */
export function buildMoveSessionTargets(
  projects: readonly Project[],
  workspacesByProjectId: Readonly<Record<string, readonly Workspace[]>>,
  sessionCwd: string,
): MoveSessionTarget[] {
  const targets: MoveSessionTarget[] = [];
  for (const project of projects) {
    const workspaces = workspacesByProjectId[project.id] ?? [];
    // The project's own workspace is the one that claims the project's path;
    // `isMain` is the fallback when a provider reports a different root.
    const main = workspaces.find((workspace) => sameWorkspacePath(workspace.path, project.path))
      ?? workspaces.find((workspace) => workspace.isMain)
      ?? workspaces[0];
    const mainCwd = main?.path ?? project.path;
    targets.push({
      project,
      cwd: mainCwd,
      ...(main === undefined ? {} : { workspaceId: main.id }),
      current: sameWorkspacePath(mainCwd, sessionCwd),
    });
    for (const workspace of workspaces) {
      if (workspace === main) continue;
      targets.push({
        project,
        cwd: workspace.path,
        workspaceId: workspace.id,
        workspaceLabel: workspace.label,
        current: sameWorkspacePath(workspace.path, sessionCwd),
      });
    }
  }
  return targets;
}
