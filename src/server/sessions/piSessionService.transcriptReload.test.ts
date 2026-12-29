import { describe, expect, it, vi } from "vitest";
import { PiSessionService, type PiSessionListEntry, type PiSessionManagerGateway } from "./piSessionService.js";
import { CapturingSessionEventHub, fakeRuntime, fakeSessionManager, sessionGateway, sessionRecord, testModelRuntime } from "./piSessionService.testSupport.js";

const TEST_AGENT_DIR = "/tmp/pi-web-test-agent";
const CWD = "/workspace";
const SESSION_ID = "session-1";
const REF = { id: SESSION_ID, cwd: CWD };

function runtimeAt(created: ReturnType<typeof fakeRuntime>[], index: number) {
  const runtime = created[index];
  if (runtime === undefined) throw new Error(`runtime ${String(index)} was not created`);
  return runtime;
}

/**
 * A gateway whose transcript file grows and shrinks independently of the
 * runtimes: `entries` is the file, and every runtime the service creates reports
 * the entry count the file had when it was opened.
 */
function transcriptGateway(entries: unknown[]): PiSessionManagerGateway {
  const records: PiSessionListEntry[] = [sessionRecord(SESSION_ID, CWD)];
  return {
    ...sessionGateway(records),
    readEntries: () => Promise.resolve([...entries]),
    readBranch: () => Promise.resolve([...entries]),
  };
}

async function startedService(options: { fileEntries: number; entriesAtFirstOpen: number }) {
  const entries: unknown[] = Array.from({ length: options.fileEntries }, (_, index) => ({ id: `entry-${String(index + 1)}`, type: "message" }));
  const hub = new CapturingSessionEventHub();
  const created: ReturnType<typeof fakeRuntime>[] = [];
  const createAgentRuntime = async () => {
    // The first runtime is opened at the entry count the caller staged; a later
    // one is opened after the change and sees the file as it now is.
    const known = created.length === 0 ? options.entriesAtFirstOpen : entries.length;
    const snapshot = Array.from({ length: known }, (_, index) => ({ id: `entry-${String(index + 1)}`, type: "message" }));
    const fake = fakeRuntime(SESSION_ID, {
      sessionManager: fakeSessionManager(CWD, { getEntries: () => snapshot }),
    });
    created.push(fake);
    return fake.runtime;
  };
  const service = new PiSessionService(hub, {
    agentDir: TEST_AGENT_DIR,
    modelRuntime: testModelRuntime,
    createAgentRuntime,
    sessionManager: transcriptGateway(entries),
    heartbeatIntervalMs: 60_000,
  });
  await service.start(CWD);
  return { service, entries, created };
}

describe("PiSessionService transcript reload", () => {
  it("reopens an idle runtime whose transcript grew externally, before the prompt is dispatched", async () => {
    const { service, entries, created } = await startedService({ fileEntries: 2, entriesAtFirstOpen: 2 });
    entries.push({ id: "entry-3", type: "message" }, { id: "entry-4", type: "message" });

    await service.prompt(REF, "hello", undefined, undefined);

    await vi.waitFor(() => expect(runtimeAt(created, 1).calls.prompt).toHaveLength(1));
    expect(runtimeAt(created, 0).calls.dispose).toBe(1);
    // The stale runtime never receives the prompt: that is the fork it would
    // have written.
    expect(runtimeAt(created, 0).calls.prompt).toHaveLength(0);
    expect(runtimeAt(created, 1).calls.prompt[0]?.text).toBe("hello");
  });

  it("does nothing when the file still matches the runtime", async () => {
    const { service, created } = await startedService({ fileEntries: 2, entriesAtFirstOpen: 2 });

    await service.prompt(REF, "hello", undefined, undefined);

    await vi.waitFor(() => expect(runtimeAt(created, 0).calls.prompt).toHaveLength(1));
    expect(created).toHaveLength(1);
    expect(runtimeAt(created, 0).calls.dispose).toBe(0);
  });
});
