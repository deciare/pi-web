import { describe, expect, it } from "vitest";
import { PiSessionService, type PiSessionListEntry, type PiSessionManager, type PiSessionManagerGateway } from "./piSessionService.js";
import { CapturingSessionEventHub, fakeRuntime, fakeSessionManager, runtimeCreator, sessionGateway, sessionRecord, testModelRuntime } from "./piSessionService.testSupport.js";
import type { SpawnTargetResolver } from "./spawnTargetResolver.js";

const TEST_AGENT_DIR = "/tmp/pi-web-test-agent";
const MOVED_CWD = "/target-workspace";
const SOURCE_CWD = "/workspace";

/**
 * A gateway whose records follow a move: the test states what the store reports
 * for each cwd, and the move rewrites its record the way the real store does.
 */
function movingGateway(options: { children?: readonly string[] } = {}) {
  const records: PiSessionListEntry[] = [sessionRecord("session-1", SOURCE_CWD)];
  const calls: {
    move: { sessionFile: string; targetCwd: string }[];
    reparent: { sessionFile: string; previousParentSession: string; parentSession: string }[];
  } = { move: [], reparent: [] };
  const base = sessionGateway(records);
  const gateway: PiSessionManagerGateway = {
    ...base,
    list: (cwd) => Promise.resolve(records.filter((record) => record.cwd === cwd)),
    childSessionFiles: () => Promise.resolve([...(options.children ?? [])]),
    reparentSession: (sessionFile, previousParentSession, parentSession) => {
      calls.reparent.push({ sessionFile, previousParentSession, parentSession });
      return Promise.resolve();
    },
    moveSessionFile: (sessionFile, targetCwd) => {
      calls.move.push({ sessionFile, targetCwd });
      const existing = records.find((record) => record.cwd === SOURCE_CWD);
      if (existing !== undefined) {
        records.splice(records.indexOf(existing), 1, { ...existing, cwd: targetCwd, path: `${targetCwd}/session-1.jsonl` });
      }
      return Promise.resolve(`${targetCwd}/session-1.jsonl`);
    },
  };
  return { gateway, calls };
}

function workspaceTargets(registered: readonly string[] = [MOVED_CWD]): SpawnTargetResolver {
  return {
    resolveSpawnTarget: () => Promise.resolve({ allowed: false, reason: "not-registered" }),
    registeredWorkspace: (cwd) => Promise.resolve(registered.includes(cwd) ? cwd : undefined),
  };
}

async function startedService(options: {
  children?: readonly string[];
  registered?: readonly string[];
  sessionManager?: PiSessionManager;
} = {}) {
  const hub = new CapturingSessionEventHub();
  const fake = fakeRuntime("session-1", options.sessionManager === undefined ? {} : { sessionManager: options.sessionManager });
  const { gateway, calls } = movingGateway(options.children === undefined ? {} : { children: options.children });
  const service = new PiSessionService(hub, {
    agentDir: TEST_AGENT_DIR,
    modelRuntime: testModelRuntime,
    createAgentRuntime: runtimeCreator(fake.runtime),
    sessionManager: gateway,
    messageTargets: workspaceTargets(options.registered),
    heartbeatIntervalMs: 60_000,
  });
  await service.start(SOURCE_CWD);
  return { service, fake, calls };
}

describe("PiSessionService.move", () => {
  it("closes the runtime, relocates the file, and returns the session as its new project lists it", async () => {
    const { service, fake, calls } = await startedService();

    const moved = await service.move({ id: "session-1", cwd: SOURCE_CWD }, MOVED_CWD);

    expect(moved).toMatchObject({ id: "session-1", cwd: MOVED_CWD, path: `${MOVED_CWD}/session-1.jsonl` });
    expect(calls.move).toEqual([{ sessionFile: "/sessions/session-1.jsonl", targetCwd: MOVED_CWD }]);
    // The runtime is closed before the file moves: it appends by path, so an
    // open runtime would recreate a headerless file at the old location.
    expect(fake.calls.dispose).toBe(1);
  });

  it("moves a session that was forked or cloned, leaving its parent link alone", async () => {
    const { service, calls } = await startedService({
      sessionManager: fakeSessionManager(SOURCE_CWD, { getHeader: () => ({ parentSession: "/sessions/parent.jsonl" }) }),
    });

    await expect(service.move({ id: "session-1", cwd: SOURCE_CWD }, MOVED_CWD)).resolves.toMatchObject({ cwd: MOVED_CWD });
    // The parent did not move, so the child's recorded parent path is still right.
    expect(calls.reparent).toEqual([]);
    expect(calls.move).toEqual([{ sessionFile: "/sessions/session-1.jsonl", targetCwd: MOVED_CWD }]);
  });

  it("refuses an agent-spawned subsession, whose parent's transcript records its file path", async () => {
    const { service, calls } = await startedService({
      sessionManager: fakeSessionManager(SOURCE_CWD, {
        getHeader: () => ({ parentSession: "/sessions/parent.jsonl" }),
        getBranch: () => [{ type: "custom", customType: "pi-web.subsession.spawned", data: { spawnedBySessionId: "parent", spawnedSessionId: "session-1" } }],
      }),
    });

    await expect(service.move({ id: "session-1", cwd: SOURCE_CWD }, MOVED_CWD))
      .rejects.toThrow("This session is a tracked subsession of another session; detach it first with Detach from parent in its row menu, then move it");
    expect(calls.move).toEqual([]);
  });

  it("re-points the children of a moved parent at its new path", async () => {
    const { service, calls } = await startedService({ children: ["/sessions/child.jsonl", "/sessions/child-2.jsonl"] });

    await service.move({ id: "session-1", cwd: SOURCE_CWD }, MOVED_CWD);

    expect(calls.reparent).toEqual([
      { sessionFile: "/sessions/child.jsonl", previousParentSession: "/sessions/session-1.jsonl", parentSession: `${MOVED_CWD}/session-1.jsonl` },
      { sessionFile: "/sessions/child-2.jsonl", previousParentSession: "/sessions/session-1.jsonl", parentSession: `${MOVED_CWD}/session-1.jsonl` },
    ]);
  });

  it("refuses a target that no registered project owns", async () => {
    const { service, calls } = await startedService({ registered: [] });

    await expect(service.move({ id: "session-1", cwd: SOURCE_CWD }, MOVED_CWD))
      .rejects.toThrow("Target must be a workspace of a registered project");
    expect(calls.move).toEqual([]);
  });

  it("refuses a move to the workspace the session already belongs to", async () => {
    const { service, calls } = await startedService({ registered: [SOURCE_CWD] });

    await expect(service.move({ id: "session-1", cwd: SOURCE_CWD }, SOURCE_CWD))
      .rejects.toThrow("Session already belongs to that project");
    expect(calls.move).toEqual([]);
  });
});
