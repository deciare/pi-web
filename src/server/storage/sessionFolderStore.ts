import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { piWebDataDir } from "../../config.js";
import type { FolderOperation, FolderWrite, SessionFolder, SessionFolderState } from "../../shared/navigationTree.js";

interface FolderFile {
  version: 1;
  revision: number;
  folders: SessionFolder[];
  placements: Record<string, string[]>;
}

export function sessionFolderStorePath(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  return join(piWebDataDir(env, cwd), "session-folders.json");
}

export class SessionFolderConflictError extends Error {
  constructor(readonly current: SessionFolderState) {
    super("Session folder revision conflict");
  }
}

/**
 * Daemon-owned folder tree and session placements.
 *
 * One module owns both the read projection and every write, so a folder
 * operation and a placement are serialized into one atomic file replacement.
 * Deleting or reparenting a folder is implemented here rather than by the
 * caller: the recursive-reparent rule is a property of the tree, and a client
 * that had to re-derive it could leave orphaned content behind.
 */
export class SessionFolderStore {
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly filePath = sessionFolderStorePath()) {}

  get(): Promise<SessionFolderState> {
    return this.exclusive(() => this.read());
  }

  put(write: FolderWrite): Promise<SessionFolderState> {
    return this.exclusive(async () => {
      const data = await this.readFile();
      if (write.revision !== undefined && write.revision !== data.revision) {
        throw new SessionFolderConflictError(stateFromFile(data));
      }
      for (const operation of write.operations) applyOperation(data, operation);
      data.revision += 1;
      await this.writeFile(data);
      return stateFromFile(data);
    });
  }

  setPlacement(sessionId: string, folderIds: readonly string[]): Promise<SessionFolderState> {
    return this.exclusive(async () => {
      const data = await this.readFile();
      const known = new Set(data.folders.map((folder) => folder.id));
      const ids = [...new Set(folderIds)].filter((id) => known.has(id));
      data.placements = ids.length === 0
        ? omitPlacement(data.placements, sessionId)
        : { ...data.placements, [sessionId]: ids };
      data.revision += 1;
      await this.writeFile(data);
      return stateFromFile(data);
    });
  }

  /** Drop placements for sessions the daemon can no longer resolve. */
  prune(knownSessionIds: ReadonlySet<string>): Promise<SessionFolderState> {
    return this.exclusive(async () => {
      const data = await this.readFile();
      const kept = Object.entries(data.placements).filter(([sessionId]) => knownSessionIds.has(sessionId));
      if (kept.length === Object.keys(data.placements).length) return stateFromFile(data);
      data.placements = Object.fromEntries(kept);
      data.revision += 1;
      await this.writeFile(data);
      return stateFromFile(data);
    });
  }

  /** Archive and delete hook: a removed session keeps neither folder nor pin. */
  removeSessions(sessionIds: Iterable<string>): Promise<SessionFolderState> {
    return this.exclusive(async () => {
      const data = await this.readFile();
      const removed = new Set(sessionIds);
      const kept = Object.entries(data.placements).filter(([sessionId]) => !removed.has(sessionId));
      if (kept.length === Object.keys(data.placements).length) return stateFromFile(data);
      data.placements = Object.fromEntries(kept);
      data.revision += 1;
      await this.writeFile(data);
      return stateFromFile(data);
    });
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    // A failed write must reach its caller without poisoning later operations.
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async read(): Promise<SessionFolderState> {
    return stateFromFile(await this.readFile());
  }

  private async readFile(): Promise<FolderFile> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return emptyFile();
      throw error;
    }
    const value: unknown = JSON.parse(text);
    if (!isRecord(value) || value["version"] !== 1
      || typeof value["revision"] !== "number" || !Number.isSafeInteger(value["revision"]) || value["revision"] < 0
      || !Array.isArray(value["folders"]) || !isRecord(value["placements"])) {
      throw new Error("Invalid session folder state file");
    }
    const folders = value["folders"].map((folder: unknown) => parseStoredFolder(folder));
    if (new Set(folders.map((folder) => folder.id)).size !== folders.length) {
      throw new Error("Duplicate session folder ids in state file");
    }
    const ids = new Set(folders.map((folder) => folder.id));
    if (folders.some((folder) => folder.parentId !== null && !ids.has(folder.parentId))) {
      throw new Error("Session folder state has a missing parent");
    }
    const placements: Record<string, string[]> = {};
    for (const [sessionId, folderIds] of Object.entries(value["placements"])) {
      if (!Array.isArray(folderIds) || !folderIds.every((id): id is string => typeof id === "string")) {
        throw new Error("Invalid session folder placement in state file");
      }
      const known = folderIds.filter((id) => ids.has(id));
      if (known.length > 0) placements[sessionId] = known;
    }
    return { version: 1, revision: value["revision"], folders, placements };
  }

  private async writeFile(data: FolderFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
      await rename(temporary, this.filePath);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

function emptyFile(): FolderFile {
  return { version: 1, revision: 0, folders: [], placements: {} };
}

function stateFromFile(data: FolderFile): SessionFolderState {
  return {
    revision: data.revision,
    folders: data.folders.map((folder) => ({ ...folder })),
    placements: Object.fromEntries(Object.entries(data.placements).map(([sessionId, ids]) => [sessionId, [...ids]])),
  };
}

function parseStoredFolder(value: unknown): SessionFolder {
  if (!isRecord(value)) throw new Error("Invalid session folder entry in state file");
  const id = value["id"];
  const parentId = value["parentId"];
  const name = value["name"];
  if (typeof id !== "string" || id === ""
    || (parentId !== null && typeof parentId !== "string")
    || typeof name !== "string" || name === "") {
    throw new Error("Invalid session folder entry in state file");
  }
  // Older files may carry `order`/`sort`; display is alphabetical, so they are ignored and dropped on the next write.
  return { id, parentId, name };
}

function applyOperation(data: FolderFile, operation: FolderOperation): void {
  switch (operation.type) {
    case "create": {
      requireParent(data, operation.parentId);
      const folder: SessionFolder = { id: `f${randomUUID()}`, parentId: operation.parentId, name: operation.name };
      data.folders.push(folder);
      return;
    }
    case "rename": {
      const folder = requireFolder(data, operation.id);
      folder.name = operation.name;
      return;
    }
    case "move": {
      const folder = requireFolder(data, operation.id);
      requireParent(data, operation.parentId);
      if (operation.parentId !== null && isDescendant(data, operation.parentId, folder.id)) {
        throw new Error("A folder cannot be moved into its own descendant");
      }
      folder.parentId = operation.parentId;
      return;
    }
    case "delete": {
      const folder = requireFolder(data, operation.id);
      for (const child of data.folders) {
        if (child.parentId === folder.id) child.parentId = folder.parentId;
      }
      data.folders = data.folders.filter((candidate) => candidate.id !== folder.id);
      data.placements = Object.fromEntries(Object.entries(data.placements).flatMap(([sessionId, ids]) => {
        const replaced = ids.flatMap((id) => id !== folder.id ? [id] : folder.parentId === null ? [] : [folder.parentId]);
        return replaced.length === 0 ? [] : [[sessionId, [...new Set(replaced)]] as const];
      }));
      return;
    }
  }
}

function requireFolder(data: FolderFile, id: string): SessionFolder {
  const folder = data.folders.find((candidate) => candidate.id === id);
  if (folder === undefined) throw new Error("Session folder not found");
  return folder;
}

function requireParent(data: FolderFile, parentId: string | null): void {
  if (parentId !== null && !data.folders.some((folder) => folder.id === parentId)) throw new Error("Parent session folder not found");
}

/** Walk upward from the candidate parent; reaching the moved folder means a cycle. */
function isDescendant(data: FolderFile, candidateParentId: string, movedId: string): boolean {
  const byId = new Map(data.folders.map((folder) => [folder.id, folder]));
  let current: string | null = candidateParentId;
  const seen = new Set<string>();
  while (current !== null && !seen.has(current)) {
    if (current === movedId) return true;
    seen.add(current);
    current = byId.get(current)?.parentId ?? null;
  }
  return false;
}

function omitPlacement(placements: Record<string, string[]>, sessionId: string): Record<string, string[]> {
  return Object.fromEntries(Object.entries(placements).filter(([id]) => id !== sessionId));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
