import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { piWebDataDir } from "../../config.js";
import type { NavigationPreference, NavigationPreferenceWrite } from "../../shared/navigationPreferences.js";
import { NavigationPreferenceStore, navigationPreferenceStorePath } from "./navigationPreferenceStore.js";

/** Retained for the plugin lifecycle capability, which still names a scope. */
export interface SessionPinScope {
  projectId: string;
  workspaceId: string;
}

interface SessionPinFile {
  version: 2;
  sessionIds: string[];
}

export function sessionPinStorePath(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  return join(piWebDataDir(env, cwd), "session-pins.json");
}

/**
 * Daemon-owned, session-scoped pins in one flat list.
 *
 * A pinned session floats to the top of whatever folder it is in, so the pin
 * cannot keep its old project/workspace scope: moving a session would
 * otherwise either drop the pin or leave a token that no scope can see. File
 * existence is the durable migration-complete marker, including an empty
 * import; no legacy state is consulted afterward.
 */
export class SessionPinStore {
  private tail: Promise<void> = Promise.resolve();
  private initialized = false;

  constructor(
    private readonly filePath = sessionPinStorePath(),
    private readonly legacyFilePath = navigationPreferenceStorePath(),
    private readonly onChange?: () => void,
  ) {}

  /** Whole-list view used by the old scoped route and its callers. */
  get(_scope?: SessionPinScope): Promise<NavigationPreference> {
    void _scope;
    return this.exclusive(async () => ({ ids: await this.readIds(), revision: 0 }));
  }

  put(_scope: SessionPinScope, value: NavigationPreferenceWrite): Promise<NavigationPreference> {
    void _scope;
    return this.exclusive(async () => {
      const ids = parseIds(value.ids);
      await this.writeIds(ids);
      return { ids: [...ids], revision: 0 };
    });
  }

  setPinned(_scope: SessionPinScope, sessionId: string, pinned: boolean): Promise<NavigationPreference> {
    return this.exclusive(async () => {
      if (typeof sessionId !== "string" || sessionId.trim() === "") throw new Error("Session ID must be a non-empty string");
      if (typeof pinned !== "boolean") throw new Error("Pinned must be a boolean");
      const ids = await this.readIds();
      const present = ids.includes(sessionId);
      if (present === pinned) return { ids, revision: 0 };
      const next = pinned ? [...ids, sessionId] : ids.filter((id) => id !== sessionId);
      await this.writeIds(next);
      return { ids: next, revision: 0 };
    });
  }

  sessionIds(): Promise<string[]> {
    return this.exclusive(() => this.readIds());
  }

  setSessionIds(sessionIds: readonly string[]): Promise<string[]> {
    return this.exclusive(async () => {
      const ids = parseIds(sessionIds);
      await this.writeIds(ids);
      return ids;
    });
  }

  /** Archive protects pinned sessions from cleanup; a deleted session is dropped. */
  removeSessions(sessionIds: Iterable<string>): Promise<void> {
    return this.exclusive(async () => {
      const removed = new Set(sessionIds);
      const ids = await this.readIds();
      const next = ids.filter((id) => !removed.has(id));
      if (next.length !== ids.length) await this.writeIds(next);
    });
  }

  /** Cleanup protection: the union is now the file itself. */
  pinnedSessionIds(): Promise<string[]> {
    return this.exclusive(async () => [...(await this.readIds())].sort());
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      await this.initialize();
      return operation();
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async initialize(): Promise<void> {
    if (this.initialized) return;
    const text = await readOptionalText(this.filePath);
    if (text !== undefined) {
      const value: unknown = JSON.parse(text);
      if (isRecord(value) && value["version"] === 1) {
        // The previous daemon wrote scoped entries into this same file.
        await this.persist(parseIds([...new Set(legacyIdsFromV1(text))]), false);
      } else {
        parseFile(value);
      }
      this.initialized = true;
      return;
    }
    // First daemon in a pre-daemon installation: the web-owned file still holds scoped pins.
    const entries = await new NavigationPreferenceStore(this.legacyFilePath).sessionPinSnapshot();
    await this.persist(parseIds([...new Set(entries.flatMap((entry) => entry.ids))]), false);
    this.initialized = true;
  }

  private async readIds(): Promise<string[]> {
    const text = await readOptionalText(this.filePath);
    if (text === undefined) throw new Error("Session pin state file is missing after initialization");
    return parseFile(JSON.parse(text)).sessionIds;
  }

  private async writeIds(sessionIds: readonly string[]): Promise<void> {
    await this.persist(sessionIds, true);
  }

  private async persist(sessionIds: readonly string[], notify: boolean): Promise<void> {
    const file: SessionPinFile = { version: 2, sessionIds: [...sessionIds] };
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(file, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
      await rename(temporary, this.filePath);
    } finally {
      await rm(temporary, { force: true });
    }
    if (notify) this.onChange?.();
  }
}

function parseFile(value: unknown): SessionPinFile {
  if (!isRecord(value)) throw new Error("Invalid session pin state file");
  if (value["version"] !== 2 || !Array.isArray(value["sessionIds"])) throw new Error("Invalid session pin state file");
  return { version: 2, sessionIds: parseIds(value["sessionIds"]) };
}

/** The v1 shape was a NavigationPreferenceStore file with scoped entries. */
function legacyIdsFromV1(text: string): string[] {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || value["version"] !== 1 || !Array.isArray(value["entries"])) {
    throw new Error("Invalid session pin state file");
  }
  const ids: string[] = [];
  for (const entry of value["entries"]) {
    if (!isRecord(entry) || !Array.isArray(entry["ids"])) throw new Error("Invalid session pin state file");
    const scope = entry["scope"];
    if (!isRecord(scope) || scope["kind"] !== "session-pins") continue;
    for (const id of entry["ids"]) if (typeof id === "string" && id !== "") ids.push(id);
  }
  return ids;
}

function parseIds(value: readonly unknown[]): string[] {
  if (!value.every((id): id is string => typeof id === "string" && id.trim() !== "")) {
    throw new Error("Session pin ids must be non-empty strings");
  }
  if (new Set(value).size !== value.length) throw new Error("Session pin ids must be unique");
  return [...value];
}

async function readOptionalText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
