import { describe, expect, it } from "vitest";
import type { NavigationTreeSession, SessionFolder } from "../../../shared/navigationTree";
import { buildSessionTree, flattenFolders, flattenSessionNodes, isFolderDescendant, nestSessions, sessionMatchesQuery, shortSessionAge, sortFolders } from "./folderTreeModel";

const folder = (id: string, parentId: string | null, name = id): SessionFolder => ({ id, parentId, name });

const session = (id: string, modified: string, extra: Partial<NavigationTreeSession> = {}): NavigationTreeSession => ({
  id, path: `/sessions/${id}.jsonl`, cwd: "/work", created: modified, modified, messageCount: 1, firstMessage: id, ...extra,
});

function ids(nodes: ReturnType<typeof buildSessionTree>["folders"]): string[] {
  return nodes.flatMap((node) => [node.folder.id, ...ids(node.children.filter((child): child is typeof node => child.kind === "folder"))]);
}

describe("session folder tree model", () => {
  it("orders folders alphabetically at every level", () => {
    const folders = [folder("b", null, "beta"), folder("a", null, "alpha"), folder("z", "a", "zulu"), folder("y", "a", "yankee")];
    const model = buildSessionTree({ sessions: [], folders, placements: {}, pinnedSessionIds: [], filter: "all" });
    expect(ids(model.folders)).toEqual(["a", "y", "z", "b"]);
    expect(sortFolders([folder("one", null, "Zulu"), folder("two", null, "alpha")]).map((item) => item.id)).toEqual(["two", "one"]);
  });

  it("floats pinned sessions in pin order, then orders the rest by activity", () => {
    const sessions = [session("old", "2026-01-01T00:00:00Z"), session("new", "2026-11-01T00:00:00Z"), session("pinned", "2026-02-01T00:00:00Z")];
    const nodes = nestSessions(sessions, null, ["pinned"]);
    expect(nodes.map((node) => node.session.id)).toEqual(["pinned", "new", "old"]);
  });

  it("nests a subsession under its parent inside the parent's folder", () => {
    const parent = session("parent", "2026-11-01T00:00:00Z");
    const child = session("child", "2026-11-02T00:00:00Z", { parentSessionPath: parent.path, agentSubsession: true });
    const [node] = nestSessions([parent, child], "f1");
    expect(node?.session.id).toBe("parent");
    expect(node?.children.map((item) => item.session.id)).toEqual(["child"]);
    expect(node?.children[0]?.depth).toBe(1);
  });

  it("shows an unplaced child with its parent's folder instead of Ungrouped", () => {
    const parent = session("parent", "2026-11-01T00:00:00Z");
    const child = session("child", "2026-11-02T00:00:00Z", { parentSessionPath: parent.path, agentSubsession: true });
    const model = buildSessionTree({ sessions: [parent, child], folders: [folder("f1", null)], placements: { parent: ["f1"] }, pinnedSessionIds: [], filter: "all" });
    expect(model.ungrouped).toEqual([]);
    const nodes = flattenSessionNodes(model.folders);
    expect(nodes.map((node) => [node.session.id, node.depth, node.hasMissingParent, node.parentElsewhere])).toEqual([
      ["parent", 1, false, false],
      ["child", 2, false, false],
    ]);
    expect(model.folders[0]?.sessionCount).toBe(2);
  });

  it("follows an ancestor chain, so a grandchild reaches a placed grandparent", () => {
    const grandparent = session("grandparent", "2026-11-01T00:00:00Z");
    const parent = session("parent", "2026-11-02T00:00:00Z", { parentSessionPath: grandparent.path });
    const child = session("child", "2026-11-03T00:00:00Z", { parentSessionPath: parent.path });
    const model = buildSessionTree({ sessions: [grandparent, parent, child], folders: [folder("f1", null)], placements: { grandparent: ["f1"] }, pinnedSessionIds: [], filter: "all" });
    expect(flattenSessionNodes(model.folders).map((node) => [node.session.id, node.depth])).toEqual([
      ["grandparent", 1], ["parent", 2], ["child", 3],
    ]);
  });

  it("keeps an explicitly placed child in its own folder and marks the parent elsewhere", () => {
    const parent = session("parent", "2026-11-01T00:00:00Z");
    const child = session("child", "2026-11-02T00:00:00Z", { parentSessionPath: parent.path });
    const model = buildSessionTree({
      sessions: [parent, child],
      folders: [folder("f1", null), folder("f2", null)],
      placements: { parent: ["f1"], child: ["f2"] },
      pinnedSessionIds: [],
      filter: "all",
    });
    const byFolder = new Map(model.folders.map((node) => [node.folder.id, node]));
    expect(byFolder.get("f1")?.children.map((node) => node.kind === "session" ? node.session.id : node.folder.id)).toEqual(["parent"]);
    const elsewhere = byFolder.get("f2")?.children[0];
    expect(elsewhere?.kind === "session" ? [elsewhere.session.id, elsewhere.hasMissingParent, elsewhere.parentElsewhere] : undefined).toEqual(["child", false, true]);
    expect(model.ungrouped).toEqual([]);
  });

  it("leaves a child ungrouped when its parent is outside the active filter", () => {
    const parent = session("parent", "2026-11-01T00:00:00Z", { projectId: "p1", workspaceId: "w1" });
    const child = session("child", "2026-11-02T00:00:00Z", { parentSessionPath: parent.path, projectId: "p1", workspaceId: "w2" });
    const model = buildSessionTree({
      sessions: [parent, child], folders: [folder("f1", null)], placements: { parent: ["f1"] },
      pinnedSessionIds: [], filter: "current", currentProjectId: "p1", currentWorkspaceId: "w2",
    });
    expect(model.ungrouped.map((node) => [node.session.id, node.parentElsewhere])).toEqual([["child", false]]);
  });

  it("marks a child whose parent is not in this folder", () => {
    const child = session("child", "2026-11-02T00:00:00Z", { parentSessionPath: "/sessions/elsewhere.jsonl" });
    const [node] = nestSessions([child], "f1");
    expect(node?.hasMissingParent).toBe(true);
    expect(node?.parentElsewhere).toBe(false);
  });

  it("groups ungrouped sessions separately and keeps archived sessions out of the active count", () => {
    const placements = { placed: ["f1"] };
    const sessions = [session("placed", "2026-11-01T00:00:00Z"), session("loose", "2026-11-02T00:00:00Z"), { ...session("gone", "2026-11-03T00:00:00Z"), archived: true }];
    const model = buildSessionTree({ sessions, folders: [folder("f1", null)], placements, pinnedSessionIds: [], filter: "all" });
    expect(model.visibleSessionCount).toBe(2);
    expect(model.ungrouped.map((node) => node.session.id)).toEqual(["loose"]);
    expect(model.archived.map((node) => node.session.id)).toEqual(["gone"]);
    expect(model.folders[0]?.sessionCount).toBe(1);
  });

  it("filters to the selected project and workspace, and treats a missing placement as Ungrouped", () => {
    const sessions = [
      session("here", "2026-11-01T00:00:00Z", { projectId: "p1", workspaceId: "w1" }),
      session("other-workspace", "2026-11-02T00:00:00Z", { projectId: "p1", workspaceId: "w2" }),
      session("unscoped", "2026-11-03T00:00:00Z"),
    ];
    const model = buildSessionTree({ sessions, folders: [folder("f1", null)], placements: { here: ["f1"], "other-workspace": ["missing"] }, pinnedSessionIds: [], filter: "current", currentProjectId: "p1", currentWorkspaceId: "w1" });
    expect(model.folders[0]?.children.flatMap((node) => node.kind === "session" ? [node.session.id] : [])).toEqual(["here"]);
    expect(model.ungrouped).toEqual([]);
    const all = buildSessionTree({ sessions, folders: [folder("f1", null)], placements: { here: ["f1"], "other-workspace": ["missing"] }, pinnedSessionIds: [], filter: "all" });
    expect(all.ungrouped.map((node) => node.session.id)).toEqual(["unscoped", "other-workspace"]);
  });

  it("gives each session the depth of the folder that holds it", () => {
    const folders = [folder("outer", null), folder("inner", "outer")];
    const model = buildSessionTree({
      sessions: [session("in-outer", "2026-11-01T00:00:00Z"), session("in-inner", "2026-11-02T00:00:00Z")],
      folders,
      placements: { "in-outer": ["outer"], "in-inner": ["inner"] },
      pinnedSessionIds: [],
      filter: "all",
    });
    const depths = new Map(flattenSessionNodes(model.folders).map((node) => [node.session.id, node.depth]));
    expect(depths.get("in-outer")).toBe(1);
    expect(depths.get("in-inner")).toBe(2);
  });

  it("filters by session label while keeping ancestor branches, and keeps a matching folder's subtree", () => {
    const folders = [folder("a", null, "Alpha"), folder("b", "a", "Beta")];
    const sessions = [
      session("keep", "2026-11-03T00:00:00Z", { name: "Deploy checklist" }),
      session("drop", "2026-11-02T00:00:00Z", { name: "Unrelated" }),
      session("under-b", "2026-11-01T00:00:00Z", { name: "In beta" }),
    ];
    const placements = { keep: ["a"], drop: ["a"], "under-b": ["b"] };
    const byName = buildSessionTree({ sessions, folders, placements, pinnedSessionIds: [], filter: "all", query: "check" });
    expect(ids(byName.folders)).toEqual(["a"]);
    expect(flattenSessionNodes(byName.folders).map((node) => node.session.id)).toEqual(["keep"]);
    expect(byName.folders[0]?.sessionCount).toBe(1);
    expect(byName.visibleSessionCount).toBe(1);

    const byFolder = buildSessionTree({ sessions, folders, placements, pinnedSessionIds: [], filter: "all", query: "alpha" });
    expect(ids(byFolder.folders)).toEqual(["a", "b"]);
    expect(flattenSessionNodes(byFolder.folders).map((node) => node.session.id).sort()).toEqual(["drop", "keep", "under-b"]);

    const byNestedFolder = buildSessionTree({ sessions, folders, placements, pinnedSessionIds: [], filter: "all", query: "beta" });
    expect(ids(byNestedFolder.folders)).toEqual(["a", "b"]);
    expect(flattenSessionNodes(byNestedFolder.folders).map((node) => node.session.id)).toEqual(["under-b"]);
    expect(sessionMatchesQuery(session("x", "2026-11-01T00:00:00Z", { name: "Deploy" }), "DEP")).toBe(true);
  });

  it("formats compact last-active annotations", () => {
    const now = Date.parse("2026-12-24T12:00:00Z");
    expect(shortSessionAge("2026-12-24T11:59:40Z", now)).toBe("");
    expect(shortSessionAge("2026-12-24T11:55:00Z", now)).toBe("5m");
    expect(shortSessionAge("2026-12-24T10:00:00Z", now)).toBe("2h");
    expect(shortSessionAge("2026-12-21T12:00:00Z", now)).toBe("3d");
    expect(shortSessionAge("2026-12-10T12:00:00Z", now)).toBe("2w");
    expect(shortSessionAge("2026-10-24T12:00:00Z", now)).toBe("8w");
    expect(shortSessionAge("2024-12-24T12:00:00Z", now)).toBe("104w");
  });

  it("detects descendant folders and flattens depth-first", () => {
    const folders = [folder("a", null), folder("b", "a"), folder("c", "b")];
    expect(isFolderDescendant(folders, "c", "a")).toBe(true);
    expect(isFolderDescendant(folders, "a", "c")).toBe(false);
    expect(flattenFolders(folders).map(({ folder: item, depth }) => [item.id, depth])).toEqual([["a", 0], ["b", 1], ["c", 2]]);
  });
});
