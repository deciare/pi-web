import type { PiWebChatDisplayConfig, PiWebConfigValues } from "./apiTypes.js";

/** Resolved gateway-wide reasoning disclosure choices; every field has a value. */
export type ResolvedChatDisplayConfig = Required<PiWebChatDisplayConfig>;

/**
 * Both collapsed: an expanded activity group reads as a one-line-per-event index.
 * The live tail group follows the same default until the gateway chooses otherwise.
 */
export const DEFAULT_CHAT_DISPLAY_CONFIG: ResolvedChatDisplayConfig = {
  finishedThinking: "collapsed",
  streamingThinking: "collapsed",
};

/** Validate the declared namespace; absent fields inherit, unknown keys are rejected. */
export function requireChatDisplayConfig(value: unknown, source: string): PiWebChatDisplayConfig {
  if (!isRecord(value)) throw new Error(`PI WEB config chatDisplay must be an object: ${source}`);
  const unknown = Object.keys(value).find((key) => key !== "finishedThinking" && key !== "streamingThinking");
  if (unknown !== undefined) throw new Error(`PI WEB config chatDisplay has unknown key ${JSON.stringify(unknown)}: ${source}`);
  const { finishedThinking, streamingThinking } = value;
  return {
    ...(finishedThinking === undefined ? {} : { finishedThinking: requireFinishedThinking(finishedThinking, source) }),
    ...(streamingThinking === undefined ? {} : { streamingThinking: requireStreamingThinking(streamingThinking, source) }),
  };
}

/** Resolve declared fields over the defaults; an absent namespace changes nothing. */
export function resolveChatDisplayConfig(value: PiWebConfigValues["chatDisplay"] | undefined): ResolvedChatDisplayConfig {
  return {
    finishedThinking: value?.finishedThinking ?? DEFAULT_CHAT_DISPLAY_CONFIG.finishedThinking,
    streamingThinking: value?.streamingThinking ?? DEFAULT_CHAT_DISPLAY_CONFIG.streamingThinking,
  };
}

function requireFinishedThinking(value: unknown, source: string): "collapsed" | "expanded" {
  if (value !== "collapsed" && value !== "expanded") {
    throw new Error(`PI WEB config chatDisplay.finishedThinking must be collapsed or expanded: ${source}`);
  }
  return value;
}

function requireStreamingThinking(value: unknown, source: string): "collapsed" | "newest" | "all" {
  if (value !== "collapsed" && value !== "newest" && value !== "all") {
    throw new Error(`PI WEB config chatDisplay.streamingThinking must be collapsed, newest or all: ${source}`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
