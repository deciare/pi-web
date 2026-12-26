import { describe, expect, it } from "vitest";
import type { NavigationTreeSession, NavigationTreeSnapshot } from "../../shared/navigationTree";
import type { SessionInfo } from "./api";
import { mergeTransientNavigation } from "./sessionNavigationHelpers";

function session(id: string, extra: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id,
    path: `/sessions/${id}.jsonl`,
    cwd: "/work/repo",
    created: "2026-11-01T00:00:00Z",
    modified: "2026-11-01T00:00:00Z",
    messageCount: 0,
    firstMessage: "",
    ...extra,
  };
}

const base: NavigationTreeSnapshot = {
  revision: 2,
  folders: [{ id: "f1", parentId: null, name: "Work" }],
  placements: {},
  sessionIds: [],
  sessions: [{ ...session("existing"), projectId: "p1", workspaceId: "w1" }],
};

describe("mergeTransientNavigation", () => {
  it("adds browser-held rows the daemon catalog cannot list yet, keeping their scope", () => {
    const fresh: NavigationTreeSession = { ...session("fresh", { persisted: false }), projectId: "p2", workspaceId: "w2" };
    const merged = mergeTransientNavigation({ base, sessions: [fresh], placements: { fresh: ["f1"] } });
    expect(merged.sessions.map((candidate) => candidate.id)).toEqual(["existing", "fresh"]);
    expect(merged.sessions[1]).toMatchObject({ id: "fresh", projectId: "p2", workspaceId: "w2" });
    expect(merged.placements).toEqual({ fresh: ["f1"] });
  });

  it("uses the browser row when the catalog already has the same id", () => {
    const merged = mergeTransientNavigation({
      base,
      sessions: [{ ...session("existing"), projectId: "wrong", workspaceId: "wrong" }],
      placements: {},
    });
    expect(merged).toBe(base);
  });

  it("returns the daemon snapshot unchanged when the browser holds nothing extra", () => {
    const merged = mergeTransientNavigation({ base, sessions: [], placements: {} });
    expect(merged).toBe(base);
  });

  it("does not mutate the daemon snapshot's placements", () => {
    const merged = mergeTransientNavigation({ base, sessions: [], placements: { fresh: ["f1"] } });
    expect(base.placements).toEqual({});
    expect(merged.placements).toEqual({ fresh: ["f1"] });
  });
});
