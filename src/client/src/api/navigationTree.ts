import { request } from "./http";
import { parseSessionInfo } from "./parsers";
import type { NavigationTreeSnapshot, SessionFolder, SessionFolderState } from "../../../shared/navigationTree";
import type { NavigationTreeSession } from "../../../shared/navigationTree";

const machinePrefix = (machineId: string) => `api/machines/${encodeURIComponent(machineId)}`;

/** Unresolved application-relative references, resolved once by `request`. */
export function navigationTreePath(machineId: string): string {
  return `${machinePrefix(machineId)}/navigation/tree`;
}

export function navigationFoldersPath(machineId: string): string {
  return `${machinePrefix(machineId)}/navigation/folders`;
}

export function navigationPlacementPath(sessionId: string, machineId: string): string {
  return `${machinePrefix(machineId)}/navigation/placements/${encodeURIComponent(sessionId)}`;
}

export function navigationPinsPath(machineId: string): string {
  return `${machinePrefix(machineId)}/navigation/pins`;
}

export const navigationTreeApi = {
  load: (machineId: string) => request(navigationTreePath(machineId), parseNavigationTreeSnapshot, { cache: "no-store" }),
  writeFolders: (write: { revision?: number; operations: readonly unknown[] }, machineId: string) =>
    request(navigationFoldersPath(machineId), parseFolderState, { method: "PUT", body: JSON.stringify(write) }),
  setPlacement: (sessionId: string, folderIds: readonly string[], machineId: string) =>
    request(navigationPlacementPath(sessionId, machineId), parseFolderState, { method: "PUT", body: JSON.stringify({ folderIds }) }),
  savePins: (sessionIds: readonly string[], machineId: string) =>
    request(navigationPinsPath(machineId), parsePinState, { method: "PUT", body: JSON.stringify({ sessionIds }) }),
};

export function parseNavigationTreeSnapshot(value: unknown): NavigationTreeSnapshot {
  const record = requireRecord(value);
  const state = parseFolderState(record);
  const sessions = record["sessions"];
  const sessionIds = record["sessionIds"];
  if (!Array.isArray(sessions) || !Array.isArray(sessionIds)) throw new Error("Invalid navigation tree response");
  return {
    ...state,
    sessionIds: parseStringList(sessionIds, "sessionIds"),
    sessions: sessions.map((session) => parseTreeSession(session)),
  };
}

export function parseFolderState(value: unknown): SessionFolderState {
  const record = requireRecord(value);
  const folders = record["folders"];
  const placements = record["placements"];
  if (typeof record["revision"] !== "number" || !Number.isSafeInteger(record["revision"]) || record["revision"] < 0) {
    throw new Error("Invalid navigation tree revision");
  }
  if (!Array.isArray(folders) || !isRecord(placements)) throw new Error("Invalid navigation tree state");
  const parsedFolders = folders.map((folder) => parseFolder(folder));
  const parsedPlacements: Record<string, string[]> = {};
  for (const [sessionId, ids] of Object.entries(placements)) parsedPlacements[sessionId] = parseStringList(ids, "folderIds");
  return { revision: record["revision"], folders: parsedFolders, placements: parsedPlacements };
}

function parseFolder(value: unknown): SessionFolder {
  const record = requireRecord(value);
  if (record["id"] === undefined || record["name"] === undefined || (record["parentId"] !== null && record["parentId"] === undefined)) {
    throw new Error("Invalid navigation folder");
  }
  return {
    id: requireString(record, "id"),
    parentId: record["parentId"] === null ? null : requireString(record, "parentId"),
    name: requireString(record, "name"),
  };
}

function parseTreeSession(value: unknown): NavigationTreeSession {
  const record = requireRecord(value);
  const session: NavigationTreeSession = parseSessionInfo(value);
  const projectId = optionalString(record, "projectId");
  const workspaceId = optionalString(record, "workspaceId");
  return {
    ...session,
    ...(projectId === undefined ? {} : { projectId }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
  };
}

function parsePinState(value: unknown): { sessionIds: string[] } {
  const record = requireRecord(value);
  return { sessionIds: parseStringList(record["sessionIds"], "sessionIds") };
}

function parseStringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === "string" && entry !== "")) {
    throw new Error(`Invalid ${field} list`);
  }
  if (new Set(value).size !== value.length) throw new Error(`Duplicate ids in ${field} list`);
  return [...value];
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value === "") throw new Error(`Invalid ${key}`);
  return value;
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Invalid navigation tree response");
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
