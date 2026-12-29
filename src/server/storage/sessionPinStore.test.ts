import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerSessionPinRoutes } from "../navigationPreferenceRoutes.js";
import { NavigationPreferenceStore } from "./navigationPreferenceStore.js";
import { SessionPinStore } from "./sessionPinStore.js";

let directory: string;
let file: string;
let legacy: string;
const scope = { projectId: "p/one", workspaceId: "w/one" };

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "session-pins-"));
  file = join(directory, "session-pins.json");
  legacy = join(directory, "navigation-preferences.json");
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

describe("daemon session pins", () => {
  it("migrates v1 scoped entries into one flat v2 list, unions every scope, and never re-reads v1", async () => {
    await writeFile(file, JSON.stringify({
      version: 1,
      entries: [
        { scope: { kind: "session-pins", projectId: "p", workspaceId: "w" }, ids: ["two", "one"], revision: 3 },
        { scope: { kind: "session-pins", projectId: "offline", workspaceId: "stale" }, ids: ["one", "old"], revision: 1 },
        { scope: { kind: "projects" }, ids: ["not-a-pin"], revision: 1 },
      ],
    }), "utf8");
    const pins = new SessionPinStore(file, legacy);
    expect(await pins.sessionIds()).toEqual(["two", "one", "old"]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: 2, sessionIds: ["two", "one", "old"] });
    // A second construction reads the v2 file and ignores the deleted v1 shape.
    expect(await new SessionPinStore(file, legacy).sessionIds()).toEqual(["two", "one", "old"]);
  });

  it("imports the pre-daemon legacy file when no pin file exists, and persists even an empty import", async () => {
    const navigation = new NavigationPreferenceStore(legacy);
    await navigation.put({ kind: "projects" }, { ids: ["not-a-pin"] });
    await navigation.put({ kind: "session-pins", ...scope }, { ids: ["two", "one"] });
    const original = await readFile(legacy, "utf8");
    const pins = new SessionPinStore(file, legacy);
    expect(await pins.sessionIds()).toEqual(["two", "one"]);
    expect(await readFile(legacy, "utf8")).toBe(original);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: 2, sessionIds: ["two", "one"] });
    await navigation.put({ kind: "session-pins", ...scope }, { ids: ["late"] });
    expect(await new SessionPinStore(file, legacy).sessionIds()).toEqual(["two", "one"]);
  });

  it("persists an empty import so later legacy writes cannot be reimported", async () => {
    expect(await new SessionPinStore(file, legacy).pinnedSessionIds()).toEqual([]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: 2, sessionIds: [] });
    await new NavigationPreferenceStore(legacy).put({ kind: "session-pins", ...scope }, { ids: ["late"] });
    expect(await new SessionPinStore(file, legacy).sessionIds()).toEqual([]);
  });

  it("fails closed on corrupt authoritative state and allows retry after repair", async () => {
    await writeFile(file, "broken");
    const pins = new SessionPinStore(file, legacy);
    await expect(pins.sessionIds()).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe("broken");
    await rm(file);
    expect(await pins.sessionIds()).toEqual([]);
  });

  it("serializes atomic pin changes and drops pins for removed sessions", async () => {
    const pins = new SessionPinStore(file, legacy);
    await Promise.all([pins.setPinned(scope, "one", true), pins.setPinned(scope, "two", true)]);
    expect(await pins.sessionIds()).toEqual(["one", "two"]);
    expect(await pins.setPinned(scope, "one", true)).toEqual({ ids: ["one", "two"], revision: 0 });
    await expect(pins.setPinned(scope, "", true)).rejects.toThrow();
    expect(await pins.setPinned(scope, "one", false)).toEqual({ ids: ["two"], revision: 0 });
    await pins.removeSessions(["two"]);
    expect(await new SessionPinStore(file, legacy).sessionIds()).toEqual([]);
    expect(await pins.pinnedSessionIds()).toEqual([]);
    await pins.setSessionIds(["b", "a"]);
    expect(await pins.pinnedSessionIds()).toEqual(["a", "b"]);
    await expect(pins.setSessionIds(["a", "a"])).rejects.toThrow();
  });

  it("publishes a change notification only after committed writes, not import or a no-op", async () => {
    const changed = vi.fn<() => void>();
    const pins = new SessionPinStore(file, legacy, changed);
    await pins.sessionIds();
    expect(changed).not.toHaveBeenCalled();
    await pins.setPinned(scope, "one", true);
    expect(changed).toHaveBeenCalledTimes(1);
    await pins.setPinned(scope, "one", true);
    expect(changed).toHaveBeenCalledTimes(1);
    await pins.setPinned(scope, "one", false);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("keeps the legacy scoped route answering with the flat list, so an older caller cannot corrupt it", async () => {
    const app = Fastify();
    registerSessionPinRoutes(app, new SessionPinStore(file, legacy));
    try {
      const url = "/navigation/projects/p%2Fone/workspaces/w%2Fone/session-pins";
      expect((await app.inject({ method: "GET", url })).json()).toEqual({ ids: [], revision: 0 });
      expect((await app.inject({ method: "PUT", url, payload: { ids: ["one"] } })).json()).toEqual({ ids: ["one"], revision: 0 });
      expect((await app.inject({ method: "PUT", url, payload: { ids: ["one", "one"] } })).statusCode).toBe(400);
      expect((await app.inject({ method: "GET", url: "/navigation/projects" })).statusCode).toBe(404);
    } finally { await app.close(); }
  });
});
