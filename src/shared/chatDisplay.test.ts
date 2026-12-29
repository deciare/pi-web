import { describe, expect, it } from "vitest";
import { DEFAULT_CHAT_DISPLAY_CONFIG, requireChatDisplayConfig, resolveChatDisplayConfig } from "./chatDisplay.js";

describe("chat display config", () => {
  it("defaults both reasoning choices to collapsed and message times to off", () => {
    expect(DEFAULT_CHAT_DISPLAY_CONFIG).toEqual({ finishedThinking: "collapsed", streamingThinking: "collapsed", messageTimes: "off" });
    expect(resolveChatDisplayConfig(undefined)).toEqual(DEFAULT_CHAT_DISPLAY_CONFIG);
    expect(resolveChatDisplayConfig({})).toEqual(DEFAULT_CHAT_DISPLAY_CONFIG);
  });

  it("keeps supplied fields and fills the rest from the defaults", () => {
    expect(resolveChatDisplayConfig({ streamingThinking: "newest" })).toEqual({ finishedThinking: "collapsed", streamingThinking: "newest", messageTimes: "off" });
    expect(resolveChatDisplayConfig({ finishedThinking: "expanded", streamingThinking: "all", messageTimes: "always" })).toEqual({ finishedThinking: "expanded", streamingThinking: "all", messageTimes: "always" });
  });

  it("accepts each declared choice and keeps only supplied fields", () => {
    expect(requireChatDisplayConfig({}, "fixture")).toEqual({});
    expect(requireChatDisplayConfig({ finishedThinking: "expanded" }, "fixture")).toEqual({ finishedThinking: "expanded" });
    expect(requireChatDisplayConfig({ streamingThinking: "newest" }, "fixture")).toEqual({ streamingThinking: "newest" });
    expect(requireChatDisplayConfig({ messageTimes: "onClick" }, "fixture")).toEqual({ messageTimes: "onClick" });
    expect(requireChatDisplayConfig({ messageTimes: "always" }, "fixture")).toEqual({ messageTimes: "always" });
  });

  it.each([
    ["not an object", "collapsed"],
    ["array", []],
    ["unknown field", { finishedThinking: "collapsed", quietMode: true }],
    ["unknown value", { finishedThinking: "sometimes" }],
    ["wrong type", { streamingThinking: 1 }],
    ["unknown message-times value", { messageTimes: "hover" }],
  ])("rejects %s", (_label, value) => {
    expect(() => requireChatDisplayConfig(value, "fixture")).toThrow("PI WEB config chatDisplay");
  });
});
