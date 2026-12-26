// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NavigationTreeSnapshot } from "../../../shared/navigationTree";
import type { Project, SessionInfo, SessionStatus, Workspace } from "../api";
import { navigationTreeApi } from "../api/navigationTree";
import { initialAppState, type AppState } from "../appState";
import type { MachineNavigationSnapshot } from "../controllers/machineNavigationMemory";
import { PiWebApp } from "./PiWebApp";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createApp(): PiWebApp {
  const storage = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  };
  vi.stubGlobal("window", { location: { search: "" }, localStorage: storage });
  return new PiWebApp();
}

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
  revision: 1,
  folders: [{ id: "f1", parentId: null, name: "Work" }],
  placements: {},
  sessionIds: [],
  sessions: [{ ...session("durable"), projectId: "p1", workspaceId: "w1" }],
};

type TransientEntries = Record<string, { session: SessionInfo; folderIds: readonly string[] }>;

type NavigateSession = (session: SessionInfo | undefined) => Promise<boolean>;

function isNavigateSession(value: unknown): value is NavigateSession {
  return typeof value === "function";
}

function isNavigationTreeInput(value: unknown): value is () => NavigationTreeSnapshot {
  return typeof value === "function";
}

function isMoveTransientSession(value: unknown): value is (previousId: string, session: SessionInfo) => void {
  return typeof value === "function";
}

function isTransientEntries(value: unknown): value is TransientEntries {
  return typeof value === "object" && value !== null;
}

function navigationTreeInput(app: PiWebApp): NavigationTreeSnapshot {
  const method: unknown = Reflect.get(app, "navigationTreeInput");
  if (!isNavigationTreeInput(method)) throw new Error("PiWebApp.navigationTreeInput was unavailable");
  return method.call(app);
}

function moveTransientSession(app: PiWebApp, previousId: string, next: SessionInfo): void {
  const method: unknown = Reflect.get(app, "moveTransientSession");
  if (!isMoveTransientSession(method)) throw new Error("PiWebApp.moveTransientSession was unavailable");
  method.call(app, previousId, next);
}

type SyncTransient = (previous: AppState, next: AppState) => void;

function isSyncTransient(value: unknown): value is SyncTransient {
  return typeof value === "function";
}

function syncTransient(app: PiWebApp, previous: AppState, next: AppState): void {
  const method: unknown = Reflect.get(app, "syncTransientSessions");
  if (!isSyncTransient(method)) throw new Error("PiWebApp.syncTransientSessions was unavailable");
  method.call(app, previous, next);
}

function persistedStatus(sessionId: string): SessionStatus {
  return {
    sessionId,
    persisted: true,
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    pendingMessageCount: 0,
    queuedMessages: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    messageCount: 1,
  };
}

function transientEntries(app: PiWebApp): TransientEntries {
  const value: unknown = Reflect.get(app, "transientSessions");
  if (!isTransientEntries(value)) throw new Error("PiWebApp.transientSessions was unavailable");
  return value;
}

describe("PiWebApp transient session rows", () => {
  it("merges a transient row with its own project scope and folder placement", () => {
    const app = createApp();
    Reflect.set(app, "navigationTree", base);
    Reflect.set(app, "transientSessions", {
      pending: { session: { ...session("pending"), persisted: false }, projectId: "p2", workspaceId: "w2", folderIds: ["f1"] },
    });
    const input = navigationTreeInput(app);
    expect(input.sessions.map((candidate) => candidate.id)).toEqual(["durable", "pending"]);
    expect(input.sessions[1]).toMatchObject({ id: "pending", projectId: "p2", workspaceId: "w2" });
    expect(input.placements).toEqual({ pending: ["f1"] });
  });

  it("overlays the live message count on a catalog row", () => {
    const app = createApp();
    const live = { ...session("durable"), messageCount: 7 };
    Reflect.set(app, "state", { ...initialAppState(), sessions: [live] });
    Reflect.set(app, "navigationTree", base);
    const input = navigationTreeInput(app);
    expect(input.sessions.find((candidate) => candidate.id === "durable")?.messageCount).toBe(7);
  });

  it("uses the selected session's live count when it is outside the workspace list", () => {
    const app = createApp();
    const selected = { ...session("durable"), messageCount: 9 };
    Reflect.set(app, "state", { ...initialAppState(), selectedSession: selected, sessions: [] });
    Reflect.set(app, "navigationTree", base);
    const input = navigationTreeInput(app);
    expect(input.sessions.find((candidate) => candidate.id === "durable")?.messageCount).toBe(9);
  });

  it("navigates to a transient row's own workspace, not the currently selected one", async () => {
    const app = createApp();
    const project: Project = { id: "p1", name: "Current", path: "/work/one", createdAt: "2026-11-01T00:00:00Z" };
    const workspace: Workspace = { id: "w1", projectId: "p1", path: "/work/one", label: "main", isMain: true, effectiveConfig: {} };
    Reflect.set(app, "state", { ...initialAppState(), projects: [project], selectedProject: project, workspaces: [workspace], selectedWorkspace: workspace });
    Reflect.set(app, "navigationTree", base);
    Reflect.set(app, "transientSessions", {
      pending: { session: { ...session("pending"), cwd: "/work/two", persisted: false }, projectId: "p2", workspaceId: "w2", folderIds: [] },
    });
    let destination: MachineNavigationSnapshot | undefined;
    Reflect.set(app, "commitAndRestoreNavigation", (snapshot: MachineNavigationSnapshot) => { destination = snapshot; return Promise.resolve(true); });
    Reflect.set(app, "replaceNavigationUrl", () => undefined);
    const navigate: unknown = Reflect.get(app, "navigateToSessionFromController");
    if (!isNavigateSession(navigate)) throw new Error("PiWebApp.navigateToSessionFromController was unavailable");

    await navigate.call(app, { ...session("pending"), cwd: "/work/two", persisted: false });

    expect(destination).toMatchObject({ projectId: "p2", workspaceId: "w2", sessionId: "pending" });
  });

  it("writes a transient placement when the session becomes durable", async () => {
    const app = createApp();
    const pending = session("new", { persisted: false });
    const before = { ...initialAppState(), sessions: [pending], selectedSession: pending };
    Reflect.set(app, "state", before);
    Reflect.set(app, "navigationTree", base);
    Reflect.set(app, "transientSessions", { new: { session: pending, projectId: "p1", workspaceId: "w1", folderIds: ["f1"] } });
    const setPlacement = vi.spyOn(navigationTreeApi, "setPlacement").mockResolvedValue({ revision: 2, folders: base.folders, placements: { new: ["f1"] } });
    vi.spyOn(navigationTreeApi, "load").mockResolvedValue({
      ...base,
      placements: { new: ["f1"] },
      sessions: [...base.sessions, { ...session("new"), projectId: "p1", workspaceId: "w1" }],
    });
    syncTransient(app, before, { ...before, sessionStatuses: { new: persistedStatus("new") } });
    await vi.waitFor(() => { expect(setPlacement).toHaveBeenCalledWith("new", ["f1"], expect.any(String)); });
    await vi.waitFor(() => { expect(transientEntries(app)).toEqual({}); });
  });

  it("keeps the memory placement when the reloaded tree does not hold it", async () => {
    const app = createApp();
    const pending = session("new", { persisted: false });
    const before = { ...initialAppState(), sessions: [pending], selectedSession: pending };
    Reflect.set(app, "state", before);
    Reflect.set(app, "navigationTree", base);
    Reflect.set(app, "transientSessions", { new: { session: pending, projectId: "p1", workspaceId: "w1", folderIds: ["f1"] } });
    const setPlacement = vi.spyOn(navigationTreeApi, "setPlacement").mockResolvedValue({ revision: 2, folders: base.folders, placements: {} });
    vi.spyOn(navigationTreeApi, "load").mockResolvedValue(base);
    syncTransient(app, before, { ...before, sessionStatuses: { new: persistedStatus("new") } });
    await vi.waitFor(() => { expect(setPlacement).toHaveBeenCalled(); });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(Object.keys(transientEntries(app))).toEqual(["new"]);
  });

  it("moves a transient row's scope and placement to the resolved id and writes it there", async () => {
    const app = createApp();
    Reflect.set(app, "navigationTree", base);
    Reflect.set(app, "transientSessions", {
      "creating:abc": { session: { ...session("creating:abc"), persisted: false }, projectId: "p2", workspaceId: "w2", folderIds: ["f1"] },
    });
    const setPlacement = vi.spyOn(navigationTreeApi, "setPlacement").mockResolvedValue({ revision: 2, folders: base.folders, placements: { resolved: ["f1"] } });
    vi.spyOn(navigationTreeApi, "load").mockResolvedValue({
      ...base,
      placements: { resolved: ["f1"] },
      sessions: [...base.sessions, { ...session("resolved"), projectId: "p2", workspaceId: "w2" }],
    });
    moveTransientSession(app, "creating:abc", { ...session("resolved"), persisted: false });
    expect(setPlacement).toHaveBeenCalledWith("resolved", ["f1"], expect.any(String));
    await vi.waitFor(() => { expect(transientEntries(app)).toEqual({}); });
  });
});
