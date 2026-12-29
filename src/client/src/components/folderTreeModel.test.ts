import { describe, expect, it } from "vitest";
import type { NavigationTreeSession, SessionFolder } from "../../../shared/navigationTree";
import { buildSessionTree, flattenFolders, flattenSessionNodes, isFolderDescendant, nestSessions, sortFolders } from "./folderTreeModel";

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

  it("marks a child whose parent is not in this folder", () => {
    const child = session("child", "2026-11-02T00:00:00Z", { parentSessionPath: "/sessions/elsewhere.jsonl" });
    const [node] = nestSessions([child], "f1");
    expect(node?.hasMissingParent).toBe(true);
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

  it("detects descendant folders and flattens depth-first", () => {
    const folders = [folder("a", null), folder("b", "a"), folder("c", "b")];
    expect(isFolderDescendant(folders, "c", "a")).toBe(true);
    expect(isFolderDescendant(folders, "a", "c")).toBe(false);
    expect(flattenFolders(folders).map(({ folder: item, depth }) => [item.id, depth])).toEqual([["a", 0], ["b", 1], ["c", 2]]);
  });
});
