import { afterEach, describe, expect, it, vi } from "vitest";
import { parseMainView, readRoute, resolveAppRoute, routeMatchesWorkspaceIdentity, writeRoute, type AppRoute } from "./route";

const originalWindow = globalThis.window;

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
});

function installWindow(href: string): { pushed: string[]; replaced: string[] } {
  const url = new URL(href);
  const pushed: string[] = [];
  const replaced: string[] = [];
  const fakeWindow = {
    location: {
      href: url.href,
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
    },
    history: {
      pushState: vi.fn((_state: object, _title: string, next: URL | string) => {
        pushed.push(String(next));
      }),
      replaceState: vi.fn((_state: object, _title: string, next: URL | string) => {
        replaced.push(String(next));
      }),
    },
  };
  Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });
  return { pushed, replaced };
}

const currentPanels: Record<string, AppRoute["tool"]> = {
  "files:workspace.files": "files:workspace.files",
  "git:workspace.git": "git:workspace.git",
};

function resolveWorkspacePanel(value: string): AppRoute["tool"] {
  return currentPanels[value];
}

describe("route helpers", () => {
  it("reads only supported route fields from the current URL", () => {
    installWindow("http://localhost/app?machine=remote&project=p1&workspace=w1&session=s1&tool=git%3Aworkspace.git&view=workspace&core.workspace.files--file=src%2Fmain.ts&git.workspace.git--diff=README.md");

    expect(resolveAppRoute(readRoute(), resolveWorkspacePanel)).toEqual({
      machineId: "remote",
      projectId: "p1",
      workspaceId: "w1",
      sessionId: "s1",
      tool: "git:workspace.git",
      view: "workspace",
    });
  });

  it("round-trips a message anchor with its session", () => {
    installWindow("http://localhost/app?machine=remote&project=p1&workspace=w1&session=s1&message=e42");
    const parsed = readRoute();
    expect(parsed.messageEntryId).toBe("e42");
    expect(resolveAppRoute(parsed, resolveWorkspacePanel).messageEntryId).toBe("e42");

    const { replaced } = installWindow("http://localhost/app?project=p1&workspace=w1&session=s1");
    writeRoute({ machineId: "remote", projectId: "p1", workspaceId: "w1", sessionId: "s1", messageEntryId: "e42", tool: undefined, view: undefined }, { replace: true });
    const written = new URL(replaced[0] ?? "");
    expect(written.searchParams.get("message")).toBe("e42");
    expect(written.searchParams.get("session")).toBe("s1");

    // A message without a session names nothing to open.
    const orphan = installWindow("http://localhost/app?session=s1&message=e42");
    writeRoute({ machineId: undefined, projectId: undefined, workspaceId: undefined, sessionId: undefined, messageEntryId: "e42", tool: undefined, view: undefined }, { replace: true });
    expect(new URL(orphan.replaced[0] ?? "").searchParams.get("message")).toBeNull();

    // Navigating to another session drops the anchor.
    const next = installWindow("http://localhost/app?session=s1&message=e42");
    writeRoute({ machineId: undefined, projectId: undefined, workspaceId: undefined, sessionId: "s2", messageEntryId: undefined, tool: undefined, view: undefined }, { replace: true });
    expect(new URL(next.replaced[0] ?? "").searchParams.get("message")).toBeNull();
  });

  it("ignores short tool names while retaining qualified ids for retryable plugin loads", () => {
    installWindow("http://localhost/app?tool=terminal&view=settings");
    expect(resolveAppRoute(readRoute(), resolveWorkspacePanel)).toMatchObject({ tool: undefined, view: undefined });

    installWindow("http://localhost/app?tool=retryable%3Aworkspace.panel&view=retryable%3Aworkspace.panel");
    expect(resolveAppRoute(readRoute(), resolveWorkspacePanel)).toMatchObject({
      tool: "retryable:workspace.panel",
      view: undefined,
    });
  });

  it("retains raw legacy values for unavailable-route diagnostics without resolving them", () => {
    installWindow("http://localhost/app?tool=git&view=core%3Aworkspace.git");

    expect(readRoute()).toMatchObject({ tool: "git", view: "core:workspace.git" });
    expect(resolveAppRoute(readRoute(), resolveWorkspacePanel)).toMatchObject({
      tool: undefined,
      view: undefined,
    });
  });

  it.each(["navigation", "chat", "workspace"] as const)("preserves explicit %s independently of tool resolution", (view) => {
    for (const tool of [undefined, "git", "retryable:workspace.panel"]) {
      const params = new URLSearchParams({ view });
      if (tool !== undefined) params.set("tool", tool);
      installWindow(`http://localhost/app?${params}`);
      const parsed = readRoute();
      const resolver = vi.fn(resolveWorkspacePanel);
      const resolved = resolveAppRoute(parsed, resolver);
      expect(parsed.view).toBe(view);
      expect(resolved.view).toBe(view);
      expect(resolver.mock.calls).toEqual(tool === undefined ? [] : [[tool]]);

      const { pushed } = installWindow("http://localhost/app");
      writeRoute(resolved);
      expect(pushed).toHaveLength(1);
      const written = new URL(pushed[0] ?? "");
      expect(written.searchParams.get("view")).toBe(view);
      installWindow(written.href);
      expect(readRoute().view).toBe(view);
    }
  });

  it.each(["files", "git", "core:workspace.git", "git:workspace.git", "retryable:workspace.panel", "settings", "", "Workspace"])("rejects invalid view %j without changing the tool", (view) => {
    installWindow(`http://localhost/app?tool=files%3Aworkspace.files&view=${encodeURIComponent(view)}`);
    // Raw values survive parsing for warnings; only resolved state is structural.
    expect(readRoute().view).toBe(view === "" ? undefined : view);
    expect(resolveAppRoute(readRoute(), resolveWorkspacePanel)).toMatchObject({
      tool: "files:workspace.files",
      view: undefined,
    });
    expect(parseMainView(view)).toBeUndefined();
  });

  it.each([undefined, null, 1, {}, []])("rejects non-string view %j", (view) => {
    expect(parseMainView(view)).toBeUndefined();
  });

  it("matches contribution navigation to the exact machine, project, and workspace route", () => {
    expect(routeMatchesWorkspaceIdentity(
      { machineId: undefined, projectId: "p1", workspaceId: "w1" },
      { machineId: "local", projectId: "p1", workspaceId: "w1" },
    )).toBe(true);
    expect(routeMatchesWorkspaceIdentity(
      { machineId: "remote", projectId: "p1", workspaceId: "w1" },
      { machineId: "local", projectId: "p1", workspaceId: "w1" },
    )).toBe(false);
    expect(routeMatchesWorkspaceIdentity(
      { machineId: "remote", projectId: "p1", workspaceId: "other" },
      { machineId: "remote", projectId: "p1", workspaceId: "w1" },
    )).toBe(false);
  });

  it("writes compact URLs with push history and preserves path/hash", () => {
    const { pushed, replaced } = installWindow("http://localhost/app?old=1#section");
    const route: AppRoute = {
      machineId: "remote",
      projectId: "project/id",
      workspaceId: "workspace id",
      sessionId: "",
      tool: "core:workspace.files",
      view: "chat",
    };

    writeRoute(route);

    expect(pushed).toEqual(["http://localhost/app?old=1&machine=remote&project=project%2Fid&workspace=workspace+id&tool=core%3Aworkspace.files&view=chat#section"]);
    expect(replaced).toEqual([]);
  });

  it("does not write history when the route is unchanged", () => {
    const { pushed, replaced } = installWindow("http://localhost/app?project=p1&tool=git%3Aworkspace.git");

    writeRoute({ machineId: undefined, projectId: "p1", workspaceId: undefined, sessionId: undefined, tool: "git:workspace.git", view: undefined });

    expect(pushed).toEqual([]);
    expect(replaced).toEqual([]);
  });
});

describe("writeRoute message anchors", () => {
  it("keeps the anchor a rewrite does not name when the session stays", () => {
    const browser = installWindow("http://localhost/app?project=p&workspace=w&session=s1&message=e10&view=chat");
    writeRoute({ machineId: "local", projectId: "p", workspaceId: "w", sessionId: "s1", view: "chat", tool: undefined }, { replace: true });
    // The preserved anchor makes the rewrite a no-op rather than a rewrite that
    // drops it; any write at all would have published the URL without `message`.
    expect([...browser.pushed, ...browser.replaced]).toEqual([]);
  });

  it("drops the anchor when the write names another session", () => {
    const browser = installWindow("http://localhost/app?project=p&workspace=w&session=s1&message=e10&view=chat");
    writeRoute({ machineId: "local", projectId: "p", workspaceId: "w", sessionId: "s2", view: "chat", tool: undefined }, { replace: true });
    expect(browser.replaced.at(-1)).not.toContain("message=");
  });

  it("lets an explicit anchor replace the one in the URL", () => {
    const browser = installWindow("http://localhost/app?project=p&workspace=w&session=s1&message=e10&view=chat");
    writeRoute({ machineId: "local", projectId: "p", workspaceId: "w", sessionId: "s1", messageEntryId: "e20", view: "chat", tool: undefined }, { replace: true });
    expect(browser.replaced.at(-1)).toContain("message=e20");
  });
});
