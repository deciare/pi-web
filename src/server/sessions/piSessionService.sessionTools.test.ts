import { describe, expect, it, vi } from "vitest";
import type { PiSessionManager, SessionToolRecord } from "./piSessionService.js";
import { PiSessionService } from "./piSessionService.js";
import { CapturingSessionEventHub, fakeRuntime, runtimeCreator, sessionGateway, sessionRecord, sessionRef, testModelRuntime } from "./piSessionService.testSupport.js";

const TEST_AGENT_DIR = "/tmp/pi-web-test-agent";
const SESSION_ID = "tools-session";
const TOOLS_WANTED_CUSTOM_TYPE = "pi-web.tools.wanted";

const READ: SessionToolRecord = { name: "read", description: "Read a file", exposure: "direct", parameters: { type: "object", properties: { path: { type: "string" } } } };
const MEMORY_SEARCH: SessionToolRecord = { name: "memory_search", description: "Search memories", exposure: "direct", parameters: { type: "object", properties: {} } };
const GHOST: SessionToolRecord = { name: "ghost_tool", description: "Ghost tool", exposure: "direct", parameters: { type: "object", properties: {} } };
const FIND: SessionToolRecord = { name: "find", description: "Find files", exposure: "direct", parameters: { type: "object", properties: {} } };
const CODEMODE: SessionToolRecord = { name: "codemode", description: "Codemode scripts", exposure: "model-only", defaultActive: false, parameters: { type: "object", properties: {} } };
const HIDDEN: SessionToolRecord = { name: "hidden_tool", description: "Not declarable", exposure: "hidden" };

function isDeclarable(record: SessionToolRecord): boolean {
  return record.exposure === undefined || record.exposure === "direct" || record.exposure === "model-only";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function appendedMessage(appended: readonly unknown[]): { timestamp: unknown; rest: unknown } {
  const message = appended[appended.length - 1];
  if (!isRecord(message)) throw new Error("expected an appended message");
  const { timestamp, ...rest } = message;
  return { timestamp, rest };
}

function createService(options: { active?: string[]; declared?: string[]; tools?: SessionToolRecord[]; busy?: boolean; defaultTools?: string[] } = {}) {
  let active = [...(options.active ?? ["read"])];
  const declaredNames = options.declared ?? active;
  const tools = options.tools ?? [READ, MEMORY_SEARCH, HIDDEN];
  const messages: unknown[] = declaredNames.length === 0
    ? []
    : [{ role: "system", content: "", timestamp: 0, toolsAdded: declaredNames.map((name) => ({ name })) }];
  const customEntries: unknown[] = [];
  const appended: unknown[] = [];
  const manager: PiSessionManager = {
    getCwd: () => "/workspace",
    getSessionId: () => SESSION_ID,
    getSessionFile: () => undefined,
    getBranch: () => customEntries,
    getLeafId: () => "leaf-1",
    branch: () => undefined,
    resetLeaf: () => undefined,
    appendMessage: (message: unknown) => {
      appended.push(message);
      messages.push(message);
      return `entry-${String(appended.length)}`;
    },
    appendCustomEntry: (customType: string, data?: unknown) => {
      customEntries.push({ type: "custom", id: `custom-${String(customEntries.length)}`, customType, data });
      return `custom-${String(customEntries.length)}`;
    },
  };
  const setActiveToolsByName = vi.fn((names: string[]) => {
    const available = new Set(tools.filter(isDeclarable).map((tool) => tool.name));
    active = [...new Set(names)].filter((name) => available.has(name));
  });
  const refreshContext = vi.fn();
  const fake = fakeRuntime(SESSION_ID, {
    sessionManager: manager,
    messages,
    getActiveToolNames: () => [...active],
    getAllTools: () => tools,
    getToolDefinition: (name: string) => tools.find((tool) => tool.name === name),
    setActiveToolsByName,
    refreshContext,
    ...(options.busy === true ? { isStreaming: true } : {}),
  });
  if (options.defaultTools !== undefined) {
    fake.session.settingsManager = { ...fake.session.settingsManager, getDefaultTools: () => options.defaultTools };
  }
  const events = new CapturingSessionEventHub();
  const service = new PiSessionService(events, {
    agentDir: TEST_AGENT_DIR,
    modelRuntime: testModelRuntime,
    createAgentRuntime: runtimeCreator(fake.runtime),
    sessionManager: sessionGateway([sessionRecord(SESSION_ID)]),
    heartbeatIntervalMs: 60_000,
  });
  return { service, events, setActiveToolsByName, refreshContext, appended, messages, tools, customEntries };
}

describe("PiSessionService session tools", () => {
  it("lists declarable registered tools with declared-but-unregistered names and excludes hidden ones", async () => {
    const { service } = createService({ active: ["read"], declared: ["read", "memory_search", "ghost_tool"] });
    const response = await service.sessionTools(sessionRef(SESSION_ID));
    expect(response).toEqual({
      sessionId: SESSION_ID,
      tools: [
        { name: "ghost_tool", description: "", active: false, available: false, wanted: false, defaultDisabled: false },
        { name: "memory_search", description: "Search memories", active: false, available: true, wanted: false, defaultDisabled: false },
        { name: "read", description: "Read a file", active: true, available: true, wanted: false, defaultDisabled: false },
      ],
    });
    await service.dispose();
  });

  it("enables a tool in memory and appends its declaration to the transcript", async () => {
    const { service, events, setActiveToolsByName, refreshContext, appended } = createService({ active: ["read"], declared: ["read"] });
    const response = await service.setSessionTools(sessionRef(SESSION_ID), { active: ["read", "memory_search"] });
    expect(setActiveToolsByName).toHaveBeenCalledWith(["read", "memory_search"]);
    expect(response.tools.find((tool) => tool.name === "memory_search")?.active).toBe(true);
    expect(appended).toHaveLength(1);
    const message = appendedMessage(appended);
    expect(typeof message.timestamp).toBe("number");
    expect(message.rest).toEqual({
      role: "system",
      content: "",
      toolsAdded: [{ name: "memory_search", description: "Search memories", parameters: MEMORY_SEARCH.parameters }],
    });
    expect(refreshContext).toHaveBeenCalledTimes(1);
    const statusUpdate = events.sessionEvents.filter((entry) => entry.event.type === "status.update").at(-1);
    expect(statusUpdate?.event).toMatchObject({ type: "status.update", status: { tools: { active: 2, total: 2 } } });
    await service.dispose();
  });

  it("disables a tool and records only the removal", async () => {
    const { service, appended } = createService({ active: ["read", "memory_search"], declared: ["read", "memory_search"] });
    await service.setSessionTools(sessionRef(SESSION_ID), { active: ["read"] });
    expect(appended).toHaveLength(1);
    const message = appendedMessage(appended);
    expect(typeof message.timestamp).toBe("number");
    expect(message.rest).toEqual({ role: "system", content: "", toolsRemoved: [{ name: "memory_search" }] });
    await service.dispose();
  });

  it("leaves a declared-but-unloaded tool's declaration alone when another tool is toggled", async () => {
    const { service, appended } = createService({ active: ["read", "memory_search"], declared: ["read", "memory_search", "ghost_tool"] });
    const response = await service.setSessionTools(sessionRef(SESSION_ID), { active: ["read"] });
    expect(appended).toHaveLength(1);
    const message = appendedMessage(appended);
    expect(message.rest).toEqual({ role: "system", content: "", toolsRemoved: [{ name: "memory_search" }] });
    expect(response.tools.find((tool) => tool.name === "ghost_tool")).toEqual({ name: "ghost_tool", description: "", active: false, available: false, wanted: false, defaultDisabled: false });
    await service.dispose();
  });

  it("writes nothing when the active set matches the transcript", async () => {
    const { service, refreshContext, appended } = createService({ active: ["read"], declared: ["read"] });
    await service.setSessionTools(sessionRef(SESSION_ID), { active: ["read"] });
    expect(appended).toEqual([]);
    expect(refreshContext).not.toHaveBeenCalled();
    await service.dispose();
  });

  it("keeps an assertion for an unloaded tool and enables it when the runtime registers it", async () => {
    const { service, customEntries, tools, appended, setActiveToolsByName, messages } = createService({ active: ["read"], declared: ["read", "ghost_tool"] });
    const asserted = await service.setSessionTools(sessionRef(SESSION_ID), { active: ["read"], wanted: ["ghost_tool"] });
    expect(asserted.tools.find((tool) => tool.name === "ghost_tool")).toEqual({ name: "ghost_tool", description: "", active: false, available: false, wanted: true, defaultDisabled: false });
    expect(customEntries).toHaveLength(1);
    expect(customEntries[0]).toMatchObject({
      type: "custom",
      customType: TOOLS_WANTED_CUSTOM_TYPE,
      data: { version: 1, names: ["ghost_tool"] },
    });

    // The loop removes the unloaded tool from the transcript on its next request.
    messages.push({ role: "system", content: "", timestamp: 0, toolsRemoved: [{ name: "ghost_tool" }] });
    // Then the provider registers again.
    tools.push(GHOST);
    const reconciled = await service.sessionTools(sessionRef(SESSION_ID));
    expect(setActiveToolsByName).toHaveBeenLastCalledWith(["read", "ghost_tool"]);
    expect(reconciled.tools.find((tool) => tool.name === "ghost_tool")).toEqual({ name: "ghost_tool", description: "Ghost tool", active: true, available: true, wanted: false, defaultDisabled: false });
    expect(customEntries.at(-1)).toMatchObject({ customType: TOOLS_WANTED_CUSTOM_TYPE, data: { version: 1, names: [] } });
    expect(appendedMessage(appended).rest).toEqual({
      role: "system",
      content: "",
      toolsAdded: [{ name: "ghost_tool", description: "Ghost tool", parameters: GHOST.parameters }],
    });
    await service.dispose();
  });

  it("clears an assertion when toggled off again", async () => {
    const { service, customEntries, appended } = createService({ active: ["read"], declared: ["read", "ghost_tool"] });
    await service.setSessionTools(sessionRef(SESSION_ID), { active: ["read"], wanted: ["ghost_tool"] });
    const cleared = await service.setSessionTools(sessionRef(SESSION_ID), { active: ["read"], wanted: [] });
    expect(cleared.tools.find((tool) => tool.name === "ghost_tool")?.wanted).toBe(false);
    expect(customEntries.at(-1)).toMatchObject({ customType: TOOLS_WANTED_CUSTOM_TYPE, data: { version: 1, names: [] } });
    // The declaration was never touched by the assertion or its removal.
    expect(appended).toEqual([]);
    await service.dispose();
  });

  it("rejects tools that are not available and sessions with active work", async () => {
    const { service, setActiveToolsByName } = createService();
    await expect(service.setSessionTools(sessionRef(SESSION_ID), { active: ["nope"] })).rejects.toThrow("Tool is not available in this session: nope");
    await expect(service.setSessionTools(sessionRef(SESSION_ID), { active: ["read"], wanted: ["nope"] })).rejects.toThrow("Tool is not available in this session: nope");
    expect(setActiveToolsByName).not.toHaveBeenCalled();
    await service.dispose();

    const busy = createService({ busy: true });
    await expect(busy.service.setSessionTools(sessionRef(SESSION_ID), { active: ["read"] })).rejects.toThrow("Stop current session activity before changing the session's tools");
    await busy.service.dispose();
  });

  it("reports the active and total counts on the session status", async () => {
    const { service } = createService({ active: ["read"], declared: ["read", "memory_search", "ghost_tool"] });
    const status = await service.status(sessionRef(SESSION_ID));
    expect(status.tools).toEqual({ active: 1, total: 3 });
    await service.dispose();
  });

  it("excludes default-disabled tools from the status summary and reports them as defaultDisabled", async () => {
    const { service } = createService({
      active: ["read", "memory_search"],
      declared: ["read", "memory_search"],
      tools: [READ, MEMORY_SEARCH, FIND, CODEMODE, HIDDEN],
    });
    const status = await service.status(sessionRef(SESSION_ID));
    // find is a base tool outside the default selection; codemode has defaultActive: false.
    expect(status.tools).toEqual({ active: 2, total: 2 });
    const response = await service.sessionTools(sessionRef(SESSION_ID));
    expect(response.tools.find((tool) => tool.name === "find")?.defaultDisabled).toBe(true);
    expect(response.tools.find((tool) => tool.name === "codemode")?.defaultDisabled).toBe(true);
    expect(response.tools.find((tool) => tool.name === "read")?.defaultDisabled).toBe(false);
    expect(response.tools.find((tool) => tool.name === "memory_search")?.defaultDisabled).toBe(false);
    await service.dispose();
  });

  it("includes a default-enabled extension tool left inactive in the summary", async () => {
    const { service } = createService({
      active: ["read"],
      declared: ["read", "memory_search"],
      tools: [READ, MEMORY_SEARCH, FIND, CODEMODE, HIDDEN],
    });
    const status = await service.status(sessionRef(SESSION_ID));
    expect(status.tools).toEqual({ active: 1, total: 2 });
    await service.dispose();
  });

  it("follows the resolved defaultTools selection for base tools", async () => {
    const configured = createService({
      active: ["read", "find"],
      declared: ["read", "find"],
      tools: [READ, FIND, MEMORY_SEARCH],
      defaultTools: ["read", "find"],
    });
    // find is named by defaultTools, so it is default-enabled; memory_search is a
    // default-enabled extension tool even though defaultTools does not name it.
    expect((await configured.service.status(sessionRef(SESSION_ID))).tools).toEqual({ active: 2, total: 3 });
    const findResponse = await configured.service.sessionTools(sessionRef(SESSION_ID));
    expect(findResponse.tools.find((tool) => tool.name === "find")?.defaultDisabled).toBe(false);
    await configured.service.dispose();
  });
});
