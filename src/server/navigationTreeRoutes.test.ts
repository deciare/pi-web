import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavigationTreeSnapshot, SessionFolderState } from "../shared/navigationTree.js";
import { registerNavigationTreeRoutes, type NavigationTreeDependencies } from "./navigationTreeRoutes.js";
import { SessionFolderStore } from "./storage/sessionFolderStore.js";
import { SessionPinStore } from "./storage/sessionPinStore.js";

let directory: string;
let folders: SessionFolderStore;
let pins: SessionPinStore;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "navigation-tree-"));
  folders = new SessionFolderStore(join(directory, "session-folders.json"));
  pins = new SessionPinStore(join(directory, "session-pins.json"), join(directory, "navigation-preferences.json"));
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function entry(id: string, cwd: string, fields: Partial<ReturnType<typeof baseEntry>> = {}) {
  return { ...baseEntry(id, cwd), ...fields };
}

function baseEntry(id: string, cwd: string) {
  return {
    id,
    path: `${cwd}/.pi/sessions/${id}.jsonl`,
    cwd,
    created: new Date("2026-11-01T12:00:00Z"),
    modified: new Date("2026-11-09T12:00:00Z"),
    messageCount: 2,
    firstMessage: "hello",
  };
}

function app(dependencies: Partial<NavigationTreeDependencies> = {}) {
  const instance = Fastify();
  const onChanged = vi.fn<() => void>();
  const handle = registerNavigationTreeRoutes(instance, {
    folders,
    pins,
    sessions: { listAll: () => Promise.resolve([entry("s1", "/work/a"), entry("s2", "/work/b"), entry("s3", "/tmp/loose")]) },
    archives: { list: () => Promise.resolve([]) },
    attribution: {
      attribute: (cwds) => {
        const map = new Map<string, { projectId: string; workspaceId: string }>();
        for (const cwd of cwds) {
          if (cwd === "/work/a") map.set(cwd, { projectId: "p1", workspaceId: "w1" });
          if (cwd === "/work/b") map.set(cwd, { projectId: "p2", workspaceId: "w2" });
        }
        return Promise.resolve(map);
      },
    },
    logger: { warn: () => undefined },
    onChanged,
    cacheTtlMs: 0,
    ...dependencies,
  });
  return { instance, onChanged, handle };
}

describe("navigation tree route", () => {
  it("invalidating the snapshot cache makes a renamed session visible immediately", async () => {
    let name = "old name";
    const { instance, handle } = app({
      cacheTtlMs: 60_000,
      sessions: { listAll: () => Promise.resolve([{ ...entry("s1", "/work/a"), name }]) },
    });
    try {
      const first = (await instance.inject({ method: "GET", url: "/navigation/tree" })).json<NavigationTreeSnapshot>();
      expect(first.sessions[0]?.name).toBe("old name");
      name = "new name";
      const cached = (await instance.inject({ method: "GET", url: "/navigation/tree" })).json<NavigationTreeSnapshot>();
      expect(cached.sessions[0]?.name).toBe("old name");
      handle.invalidate();
      const fresh = (await instance.inject({ method: "GET", url: "/navigation/tree" })).json<NavigationTreeSnapshot>();
      expect(fresh.sessions[0]?.name).toBe("new name");
    } finally { await instance.close(); }
  });

  it("serves folders, placements, pins and every session with its owning scope", async () => {
    const { instance } = app();
    try {
      await folders.put({ operations: [{ type: "create", name: "Group", parentId: null }] });
      const { folders: created } = await instance.inject({ method: "GET", url: "/navigation/tree" }).then((response) => response.json<NavigationTreeSnapshot>());
      await folders.setPlacement("s1", [created[0]?.id ?? ""]);
      await pins.setSessionIds(["s2"]);

      const tree = (await instance.inject({ method: "GET", url: "/navigation/tree" })).json<NavigationTreeSnapshot>();
      expect(tree.placements).toEqual({ s1: [created[0]?.id] });
      expect(tree.sessionIds).toEqual(["s2"]);
      expect(tree.sessions.map((session) => session.id)).toEqual(["s1", "s2", "s3"]);
      expect(tree.sessions[0]).toMatchObject({ projectId: "p1", workspaceId: "w1", path: "/work/a/.pi/sessions/s1.jsonl" });
      expect(tree.sessions[2]).not.toHaveProperty("projectId");
    } finally { await instance.close(); }
  });

  it("prunes a placement whose session no longer resolves and tells other browsers", async () => {
    const { instance } = app();
    try {
      const { folders: created } = await instance.inject({ method: "GET", url: "/navigation/tree" }).then((response) => response.json<NavigationTreeSnapshot>());
      await folders.put({ operations: [{ type: "create", name: "Group", parentId: null }] });
      const state = await folders.get();
      await folders.setPlacement("deleted-outside", [state.folders[0]?.id ?? created[0]?.id ?? ""]);
      const tree = (await instance.inject({ method: "GET", url: "/navigation/tree" })).json<NavigationTreeSnapshot>();
      expect(tree.placements).toEqual({});
    } finally { await instance.close(); }
  });

  it("keeps a placement for a hosted session the catalog cannot list yet", async () => {
    let active: string[] = [];
    const { instance } = app({ activeSessionIds: () => active });
    try {
      const created = await instance.inject({ method: "PUT", url: "/navigation/folders", payload: { operations: [{ type: "create", name: "Group", parentId: null }] } });
      const folderId = created.json<SessionFolderState>().folders[0]?.id ?? "";
      await instance.inject({ method: "PUT", url: "/navigation/placements/pending", payload: { folderIds: [folderId] } });

      // No file yet: only the daemon's hosted set resolves the row.
      active = ["pending"];
      const hosted = (await instance.inject({ method: "GET", url: "/navigation/tree" })).json<NavigationTreeSnapshot>();
      expect(hosted.placements).toEqual({ pending: [folderId] });

      active = [];
      const gone = (await instance.inject({ method: "GET", url: "/navigation/tree" })).json<NavigationTreeSnapshot>();
      expect(gone.placements).toEqual({});
    } finally { await instance.close(); }
  });

  it("returns archived sessions with their archived flag so they remain reachable", async () => {
    const { instance } = app({
      archives: { list: () => Promise.resolve([{ sessionId: "old", cwd: "/work/a", archivedAt: "2026-11-08T00:00:00Z", originalPath: "/work/a/old.jsonl", messageCount: 1 }]) },
    });
    try {
      const tree = (await instance.inject({ method: "GET", url: "/navigation/tree" })).json<NavigationTreeSnapshot>();
      expect(tree.sessions.at(-1)).toMatchObject({ id: "old", archived: true, projectId: "p1" });
    } finally { await instance.close(); }
  });

  it("writes folders and placements, publishes a change, and reports revision conflicts", async () => {
    const { instance, onChanged } = app();
    try {
      const created = await instance.inject({ method: "PUT", url: "/navigation/folders", payload: { operations: [{ type: "create", name: "Group", parentId: null }] } });
      expect(created.statusCode).toBe(200);
      const state = created.json<SessionFolderState>();
      expect(onChanged).toHaveBeenCalledTimes(1);

      const stale = await instance.inject({ method: "PUT", url: "/navigation/folders", payload: { revision: state.revision - 1, operations: [{ type: "delete", id: state.folders[0]?.id ?? "" }] } });
      expect(stale.statusCode).toBe(409);
      expect(stale.json<SessionFolderState>()).toMatchObject({ revision: state.revision });

      const placed = await instance.inject({ method: "PUT", url: "/navigation/placements/s1", payload: { folderIds: [state.folders[0]?.id] } });
      expect(placed.statusCode).toBe(200);
      expect(placed.json<SessionFolderState>().placements).toEqual({ s1: [state.folders[0]?.id] });
      expect(onChanged).toHaveBeenCalledTimes(2);

      expect((await instance.inject({ method: "PUT", url: "/navigation/folders", payload: { operations: [{ type: "create", name: "", parentId: null }] } })).statusCode).toBe(400);
      expect((await instance.inject({ method: "PUT", url: "/navigation/placements/s1", payload: { folderIds: "nope" } })).statusCode).toBe(400);
    } finally { await instance.close(); }
  });

  it("replaces the flat pin list and rejects duplicates", async () => {
    const { instance } = app();
    try {
      expect((await instance.inject({ method: "GET", url: "/navigation/pins" })).json<{ sessionIds: string[] }>()).toEqual({ sessionIds: [] });
      expect((await instance.inject({ method: "PUT", url: "/navigation/pins", payload: { sessionIds: ["b", "a"] } })).json<{ sessionIds: string[] }>()).toEqual({ sessionIds: ["b", "a"] });
      expect((await instance.inject({ method: "PUT", url: "/navigation/pins", payload: { sessionIds: ["a", "a"] } })).statusCode).toBe(400);
      expect((await instance.inject({ method: "GET", url: "/navigation/pins" })).json<{ sessionIds: string[] }>()).toEqual({ sessionIds: ["b", "a"] });
    } finally { await instance.close(); }
  });
});
