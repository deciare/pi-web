import { describe, expect, it } from "vitest";
import { DEFAULT_CHAT_DISPLAY_CONFIG, requireChatDisplayConfig, resolveChatDisplayConfig } from "./chatDisplay.js";

describe("chat display config", () => {
  it("defaults both choices to collapsed", () => {
    expect(DEFAULT_CHAT_DISPLAY_CONFIG).toEqual({ finishedThinking: "collapsed", streamingThinking: "collapsed" });
    expect(resolveChatDisplayConfig(undefined)).toEqual(DEFAULT_CHAT_DISPLAY_CONFIG);
    expect(resolveChatDisplayConfig({})).toEqual(DEFAULT_CHAT_DISPLAY_CONFIG);
  });

  it("keeps supplied fields and fills the rest from the defaults", () => {
    expect(resolveChatDisplayConfig({ streamingThinking: "newest" })).toEqual({ finishedThinking: "collapsed", streamingThinking: "newest" });
    expect(resolveChatDisplayConfig({ finishedThinking: "expanded", streamingThinking: "all" })).toEqual({ finishedThinking: "expanded", streamingThinking: "all" });
  });

  it("accepts each declared choice and keeps only supplied fields", () => {
    expect(requireChatDisplayConfig({}, "fixture")).toEqual({});
    expect(requireChatDisplayConfig({ finishedThinking: "expanded" }, "fixture")).toEqual({ finishedThinking: "expanded" });
    expect(requireChatDisplayConfig({ streamingThinking: "newest" }, "fixture")).toEqual({ streamingThinking: "newest" });
  });

  it.each([
    ["not an object", "collapsed"],
    ["array", []],
    ["unknown field", { finishedThinking: "collapsed", quietMode: true }],
    ["unknown value", { finishedThinking: "sometimes" }],
    ["wrong type", { streamingThinking: 1 }],
  ])("rejects %s", (_label, value) => {
    expect(() => requireChatDisplayConfig(value, "fixture")).toThrow("PI WEB config chatDisplay");
  });
});
