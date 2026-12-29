import { describe, expect, it } from "vitest";
import type { Project, Workspace } from "./api";
import { buildMoveSessionTargets, sameWorkspacePath } from "./moveSessionTargets";

function project(id: string, name: string, path: string): Project {
  return { id, name, path, createdAt: "2026-11-01T00:00:00.000Z" };
}

function workspace(projectId: string, id: string, path: string, label: string, isMain = false): Workspace {
  return { id, projectId, path, label, isMain, effectiveConfig: {} };
}

const src = project("p-src", "src", "/data/home/src");
const airi = project("p-airi", "airi", "/data/home/airi");

describe("buildMoveSessionTargets", () => {
  it("collapses each project's own workspace into its entry and nests the rest beneath it", () => {
    const targets = buildMoveSessionTargets(
      [src, airi],
      {
        "p-src": [
          workspace("p-src", "w-main", "/data/home/src", "src", true),
          workspace("p-src", "w-topic", "/data/home/src/topic", "topic"),
        ],
        "p-airi": [workspace("p-airi", "w-airi", "/data/home/airi", "airi", true)],
      },
      "/data/home/src",
    );

    expect(targets.map((target) => [target.project.id, target.workspaceLabel, target.cwd, target.current])).toEqual([
      ["p-src", undefined, "/data/home/src", true],
      ["p-src", "topic", "/data/home/src/topic", false],
      ["p-airi", undefined, "/data/home/airi", false],
    ]);
    // The project entry carries the path the session's store directory derives from.
    expect(targets[0]?.workspaceId).toBe("w-main");
    expect(targets[1]?.workspaceId).toBe("w-topic");
  });

  it("offers a project's own path when its workspaces cannot be listed", () => {
    const targets = buildMoveSessionTargets([airi], {}, "/data/home/src");

    expect(targets).toEqual([{ project: airi, cwd: "/data/home/airi", current: false }]);
  });

  it("finds the project's own workspace by path even when the provider marks another main", () => {
    const targets = buildMoveSessionTargets(
      [src],
      {
        "p-src": [
          workspace("p-src", "w-worktree", "/data/home/src/worktree", "worktree", true),
          workspace("p-src", "w-agents", "/data/home/src/agents", "agents"),
          workspace("p-src", "w-root", "/data/home/src", "src"),
        ],
      },
      "/data/home/elsewhere",
    );

    expect(targets.map((target) => target.workspaceId)).toEqual(["w-root", "w-worktree", "w-agents"]);
  });

  it("treats a trailing separator as the same location", () => {
    const targets = buildMoveSessionTargets(
      [src, airi],
      { "p-src": [workspace("p-src", "w-main", "/data/home/src", "src", true)] },
      "/data/home/src/",
    );

    expect(targets[0]?.current).toBe(true);
    expect(targets[1]?.current).toBe(false);
  });
});

describe("sameWorkspacePath", () => {
  it("normalizes separators and trailing slashes but not names", () => {
    expect(sameWorkspacePath("/a/b/", "/a/b")).toBe(true);
    expect(sameWorkspacePath("/a/b", "\\a\\b")).toBe(true);
    expect(sameWorkspacePath("/a/b", "/a/bc")).toBe(false);
    expect(sameWorkspacePath("/", "")).toBe(true);
  });
});
