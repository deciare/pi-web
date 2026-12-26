// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { ChatView } from "./ChatView";
import { DEFAULT_CHAT_DISPLAY_CONFIG, type ResolvedChatDisplayConfig } from "../../../shared/chatDisplay";
import type { ChatLine } from "./shared";

afterEach(() => { document.body.replaceChildren(); localStorage.clear(); });

const reply: ChatLine = { entryId: "reply", role: "assistant", parts: [{ type: "text", text: "Done." }] };
function reasoning(entryId: string, text: string): ChatLine {
  return { entryId, role: "assistant", parts: [{ type: "thinking", text }] };
}

async function mount(messages: ChatLine[], display: Partial<ResolvedChatDisplayConfig> = {}, live = false): Promise<ChatView> {
  const view = new ChatView();
  view.sessionId = "thinking-preferences";
  view.chatDisplay = { ...DEFAULT_CHAT_DISPLAY_CONFIG, ...display };
  view.isSendingPrompt = live;
  view.messages = messages;
  view.messageTotal = messages.length;
  document.body.append(view);
  await view.updateComplete;
  return view;
}

function thinkingBlocks(view: ChatView): HTMLDetailsElement[] {
  return [...view.renderRoot.querySelectorAll<HTMLDetailsElement>(".thinking")];
}

async function expandGroups(view: ChatView): Promise<void> {
  for (const group of view.renderRoot.querySelectorAll<HTMLDetailsElement>(".event-group")) {
    group.open = true;
    group.dispatchEvent(new Event("toggle"));
  }
  await view.updateComplete;
}

describe("reasoning disclosure preferences", () => {
  it("keeps finished-group reasoning collapsed by default", async () => {
    const view = await mount([reasoning("a", "Plan the work."), reply]);
    await expandGroups(view);
    expect(thinkingBlocks(view).map((block) => block.open)).toEqual([false]);
  });

  it("opens finished-group reasoning when the gateway prefers expanded detail", async () => {
    const view = await mount([reasoning("a", "Plan the work."), reply], { finishedThinking: "expanded", streamingThinking: "collapsed" });
    await expandGroups(view);
    expect(thinkingBlocks(view).map((block) => block.open)).toEqual([true]);
  });

  it.each([
    ["collapsed", [false]],
    ["all", [true]],
  ] as const)("applies the %s streaming choice to the live tail group", async (streamingThinking, expected) => {
    const view = await mount([reasoning("a", "Plan the work.")], { finishedThinking: "collapsed", streamingThinking }, true);
    expect(view.renderRoot.querySelector(".event-group")?.hasAttribute("open")).toBe(true);
    expect(thinkingBlocks(view).map((block) => block.open)).toEqual(expected);
  });

  it("expands only the newest reasoning block while streaming, and folds it when a newer one starts", async () => {
    const view = await mount([reasoning("a", "First plan.")], { finishedThinking: "collapsed", streamingThinking: "newest" }, true);
    expect(thinkingBlocks(view).map((block) => block.open)).toEqual([true]);

    view.messages = [...view.messages, reasoning("b", "Second plan.")];
    await view.updateComplete;
    expect(thinkingBlocks(view).map((block) => block.open)).toEqual([false, true]);
  });

  it("keeps a reasoning block the reader opened, after a newer one arrives", async () => {
    const view = await mount([reasoning("a", "First plan.")], { finishedThinking: "collapsed", streamingThinking: "newest" }, true);
    view.messages = [...view.messages, reasoning("b", "Second plan.")];
    await view.updateComplete;
    // `a` folded when `b` started; the reader opens it deliberately.
    const first = thinkingBlocks(view)[0];
    if (first === undefined) throw new Error("Expected a reasoning disclosure");
    expect(first.open).toBe(false);
    first.open = true;
    first.dispatchEvent(new Event("toggle"));
    await view.updateComplete;

    view.messages = [...view.messages, reasoning("c", "Third plan.")];
    await view.updateComplete;
    expect(thinkingBlocks(view).map((block) => block.open)).toEqual([true, false, true]);
  });

  it("applies the finished choice to a group that is no longer the live tail", async () => {
    const view = await mount([reasoning("a", "Plan the work.")], { finishedThinking: "expanded", streamingThinking: "newest" }, true);
    view.isSendingPrompt = false;
    await view.updateComplete;
    await expandGroups(view);
    expect(thinkingBlocks(view).map((block) => block.open)).toEqual([true]);
  });
});
