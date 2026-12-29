import type { SessionInfo } from "./apiTypes.js";

/**
 * Folder grouping is pi-web-side metadata keyed by session id. The transcript
 * format does not change, so moving a session between projects or workspaces
 * keeps its folder, and a session deleted outside pi-web leaves only a
 * placement that the daemon prunes on load.
 */
export interface SessionFolder {
  id: string;
  parentId: string | null;
  name: string;
}

export interface SessionFolderState {
  revision: number;
  folders: SessionFolder[];
  /** One entry per session that is not in Ungrouped. A list so later multi-membership needs no migration. */
  placements: Record<string, string[]>;
}

export type FolderOperation =
  | { type: "create"; parentId: string | null; name: string }
  | { type: "rename"; id: string; name: string }
  | { type: "move"; id: string; parentId: string | null }
  | { type: "delete"; id: string };

export interface FolderWrite {
  /** Compare-and-swap guard; omitted means an unconditional write. */
  revision?: number;
  operations: FolderOperation[];
}

/** A session catalog row: the listed session plus the scope the tree navigates to. */
export interface NavigationTreeSession extends SessionInfo {
  projectId?: string;
  workspaceId?: string;
}

export interface NavigationTreeSnapshot extends SessionFolderState {
  /** Pinned session ids in display order. */
  sessionIds: string[];
  /** Every session known to the daemon, including archived ones. */
  sessions: NavigationTreeSession[];
}

export interface NavigationPlacementWrite {
  folderIds: string[];
}

export const NAVIGATION_TREE_ROUTES = {
  tree: "/navigation/tree",
  folders: "/navigation/folders",
  placement: "/navigation/placements/:sessionId",
  pins: "/navigation/pins",
} as const;

const FOLDER_NAME_MAX_LENGTH = 200;
const FOLDER_OPERATION_LIMIT = 500;

export class InvalidNavigationTreeError extends Error {}

export function parseFolderWrite(value: unknown): FolderWrite {
  if (!isRecord(value) || !Array.isArray(value["operations"])) {
    throw new InvalidNavigationTreeError("Folder write must contain an operations array");
  }
  const operations: unknown[] = value["operations"];
  if (operations.length === 0 || operations.length > FOLDER_OPERATION_LIMIT) {
    throw new InvalidNavigationTreeError(`Folder write must contain between 1 and ${String(FOLDER_OPERATION_LIMIT)} operations`);
  }
  const revision = value["revision"];
  if (revision !== undefined && (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)) {
    throw new InvalidNavigationTreeError("Folder revision must be a non-negative safe integer");
  }
  return {
    operations: operations.map(parseFolderOperation),
    ...(revision === undefined ? {} : { revision }),
  };
}

export function parsePlacementWrite(value: unknown): NavigationPlacementWrite {
  if (!isRecord(value) || !Array.isArray(value["folderIds"])) {
    throw new InvalidNavigationTreeError("Placement write must contain a folderIds array");
  }
  const folderIds: unknown[] = value["folderIds"];
  if (!folderIds.every(isFolderId)) throw new InvalidNavigationTreeError("Placement folder ids must be non-empty strings");
  if (new Set(folderIds).size !== folderIds.length) throw new InvalidNavigationTreeError("Placement folder ids must be unique");
  return { folderIds: [...folderIds] };
}

export function parsePinWrite(value: unknown): { sessionIds: string[] } {
  if (!isRecord(value) || !Array.isArray(value["sessionIds"])) {
    throw new InvalidNavigationTreeError("Pin write must contain a sessionIds array");
  }
  const sessionIds: unknown[] = value["sessionIds"];
  if (!sessionIds.every(isFolderId)) throw new InvalidNavigationTreeError("Pinned session ids must be non-empty strings");
  if (new Set(sessionIds).size !== sessionIds.length) throw new InvalidNavigationTreeError("Pinned session ids must be unique");
  return { sessionIds: [...sessionIds] };
}

function parseFolderOperation(value: unknown): FolderOperation {
  if (!isRecord(value)) throw new InvalidNavigationTreeError("Folder operation must be an object");
  switch (value["type"]) {
    case "create":
      return { type: "create", parentId: parseParentId(value["parentId"]), name: parseFolderName(value["name"]) };
    case "rename":
      return { type: "rename", id: parseId(value["id"]), name: parseFolderName(value["name"]) };
    case "move":
      return { type: "move", id: parseId(value["id"]), parentId: parseParentId(value["parentId"]) };
    case "delete":
      return { type: "delete", id: parseId(value["id"]) };
    default:
      throw new InvalidNavigationTreeError("Unsupported folder operation");
  }
}

function parseFolderName(value: unknown): string {
  if (typeof value !== "string") throw new InvalidNavigationTreeError("Folder name must be a string");
  const name = value.trim();
  if (name === "" || name.length > FOLDER_NAME_MAX_LENGTH) {
    throw new InvalidNavigationTreeError(`Folder name must be between 1 and ${String(FOLDER_NAME_MAX_LENGTH)} characters`);
  }
  return name;
}

function parseParentId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return parseId(value);
}

function parseId(value: unknown): string {
  if (!isFolderId(value)) throw new InvalidNavigationTreeError("Folder id must be a non-empty string");
  return value.trim();
}

function isFolderId(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
