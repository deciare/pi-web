import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionFolderConflictError, SessionFolderStore } from "./sessionFolderStore.js";

let directory: string;
let file: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "session-folders-"));
  file = join(directory, "session-folders.json");
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

async function create(store: SessionFolderStore, name: string, parentId: string | null = null) {
  const state = await store.put({ operations: [{ type: "create", name, parentId }] });
  const folder = state.folders.find((candidate) => candidate.name === name && candidate.parentId === parentId);
  if (folder === undefined) throw new Error("created folder missing");
  return { state, folder };
}

describe("session folder store", () => {
  it("creates, renames and survives a restart", async () => {
    const store = new SessionFolderStore(file);
    const first = await create(store, "pi-web");
    const second = await create(store, "airi");
    expect(first.state.revision).toBe(1);
    const renamed = await store.put({ revision: second.state.revision, operations: [{ type: "rename", id: second.folder.id, name: "Airi" }] });
    expect(renamed.folders.find((folder) => folder.id === second.folder.id)?.name).toBe("Airi");
    expect(await new SessionFolderStore(file).get()).toEqual(renamed);
    expect(renamed.folders.map((folder) => folder.name)).toEqual(["pi-web", "Airi"]);
  });

  it("rejects a stale revision with the current tree", async () => {
    const store = new SessionFolderStore(file);
    await create(store, "one");
    const current = await store.get();
    await expect(store.put({ revision: current.revision - 1, operations: [{ type: "create", name: "two", parentId: null }] }))
      .rejects.toBeInstanceOf(SessionFolderConflictError);
    expect(await store.get()).toEqual(current);
  });

  it("deletes a nested folder by reparenting its folders and sessions to its parent", async () => {
    const store = new SessionFolderStore(file);
    const root = await create(store, "root");
    const child = await create(store, "child", root.folder.id);
    const grandchild = await create(store, "grandchild", child.folder.id);
    await store.setPlacement("session-a", [child.folder.id]);
    await store.setPlacement("session-b", [grandchild.folder.id]);

    const state = await store.put({ operations: [{ type: "delete", id: child.folder.id }] });
    expect(state.folders.map((folder) => folder.id).sort()).toEqual([root.folder.id, grandchild.folder.id].sort());
    expect(state.folders.find((folder) => folder.id === grandchild.folder.id)?.parentId).toBe(root.folder.id);
    expect(state.placements).toEqual({ "session-a": [root.folder.id], "session-b": [grandchild.folder.id] });
  });

  it("deletes a top-level folder by returning its sessions to Ungrouped", async () => {
    const store = new SessionFolderStore(file);
    const root = await create(store, "root");
    const child = await create(store, "child", root.folder.id);
    await store.setPlacement("session-a", [root.folder.id]);
    await store.setPlacement("session-b", [child.folder.id]);
    const state = await store.put({ operations: [{ type: "delete", id: root.folder.id }] });
    expect(state.folders.find((folder) => folder.id === child.folder.id)?.parentId).toBeNull();
    expect(state.placements).toEqual({ "session-b": [child.folder.id] });
  });

  it("refuses to move a folder into its own descendant", async () => {
    const store = new SessionFolderStore(file);
    const root = await create(store, "root");
    const child = await create(store, "child", root.folder.id);
    const grandchild = await create(store, "grandchild", child.folder.id);
    await expect(store.put({ operations: [{ type: "move", id: root.folder.id, parentId: grandchild.folder.id }] })).rejects.toThrow("descendant");
    await expect(store.put({ operations: [{ type: "move", id: root.folder.id, parentId: root.folder.id }] })).rejects.toThrow("descendant");
    expect((await store.get()).folders).toHaveLength(3);
  });

  it("drops unknown placement folders and prunes sessions that no longer resolve", async () => {
    const store = new SessionFolderStore(file);
    const folder = await create(store, "folder");
    await store.setPlacement("session-a", [folder.folder.id, "missing"]);
    await store.setPlacement("session-b", [folder.folder.id]);
    expect((await store.get()).placements).toEqual({ "session-a": [folder.folder.id], "session-b": [folder.folder.id] });
    await store.prune(new Set(["session-b"]));
    expect((await store.get()).placements).toEqual({ "session-b": [folder.folder.id] });
    await store.removeSessions(["session-b"]);
    expect((await store.get()).placements).toEqual({});
  });

  it("fails closed on a corrupt file instead of silently resetting the tree", async () => {
    await writeFile(file, JSON.stringify({ version: 1, revision: 0, folders: [{ id: "f1", parentId: "missing", name: "x", order: 0, sort: "manual" }], placements: {} }), "utf8");
    await expect(new SessionFolderStore(file).get()).rejects.toThrow("missing parent");
    expect(await readFile(file, "utf8")).toContain("missing");
  });
});
