// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { ChatView, chatMessageTimeLabel } from "./ChatView";
import { installPopoverFake } from "./anchoredPopup.testSupport";
import { DEFAULT_CHAT_DISPLAY_CONFIG, type ResolvedChatDisplayConfig } from "../../../shared/chatDisplay";
import type { AskUserRequest } from "../../../shared/apiTypes";
import type { ChatLine } from "./shared";

installPopoverFake();
afterEach(() => { document.body.replaceChildren(); localStorage.clear(); });

const sent = "2026-10-15T20:10:00Z";

function line(entryId: string, role: "user" | "assistant" = "user", timestamp = sent): ChatLine {
  return { entryId, role, parts: [{ type: "text", text: "A message." }], meta: { timestamp } };
}

async function mount(messages: ChatLine[], display: Partial<ResolvedChatDisplayConfig>): Promise<ChatView> {
  const view = new ChatView();
  view.sessionId = "message-times";
  view.chatDisplay = { ...DEFAULT_CHAT_DISPLAY_CONFIG, ...display };
  view.messages = messages;
  view.messageTotal = messages.length;
  document.body.append(view);
  await view.updateComplete;
  return view;
}

function click(target: Element): void {
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
}

function visibleTimes(view: ChatView): Element[] {
  return [...view.renderRoot.querySelectorAll(".chat-message-time")];
}

function body(view: ChatView): Element {
  const element = view.renderRoot.querySelector(".chat-message-body");
  if (!(element instanceof Element)) throw new Error("Expected a message body");
  return element;
}

describe("message times", () => {
  it("shows nothing extra when the gateway leaves times off", async () => {
    const view = await mount([line("a")], { messageTimes: "off" });
    expect(view.renderRoot.querySelector(".chat-message-time")).toBeNull();
    click(body(view));
    await view.updateComplete;
    expect(visibleTimes(view)).toEqual([]);
  });

  it("reveals the time when a message is clicked or tapped, and hides it on the next click", async () => {
    const view = await mount([line("a")], { messageTimes: "onClick" });
    click(body(view));
    await view.updateComplete;
    expect(visibleTimes(view)).toHaveLength(1);
    expect(visibleTimes(view)[0]?.textContent).toBe(chatMessageTimeLabel(line("a")) ?? "");
    expect(visibleTimes(view)[0]?.getAttribute("title")).toContain("2026");

    click(body(view));
    await view.updateComplete;
    expect(visibleTimes(view)).toEqual([]);
  });

  it("keeps one time line open at a time", async () => {
    const view = await mount([line("a"), line("b")], { messageTimes: "onClick" });
    const bodies = [...view.renderRoot.querySelectorAll(".chat-message-body")];
    if (bodies.length !== 2) throw new Error("Expected two message bodies");

    click(bodies[0] as Element);
    await view.updateComplete;
    expect(visibleTimes(view)).toHaveLength(1);

    click(bodies[1] as Element);
    await view.updateComplete;
    expect(visibleTimes(view)).toHaveLength(1);
    const revealed = view.renderRoot.querySelector('.chat-message[data-index="1"] .chat-message-time');
    expect(revealed).not.toBeNull();
  });

  it("ignores the message actions menu, whose controls live in its own shadow root", async () => {
    const view = await mount([line("a")], { messageTimes: "onClick" });
    const menu = view.renderRoot.querySelector("pi-message-actions-menu");
    if (!(menu instanceof HTMLElement)) throw new Error("Expected the actions menu");

    // Retargeting means the transcript only ever sees the host, never the button.
    click(menu);
    await view.updateComplete;
    expect(visibleTimes(view)).toEqual([]);

    const trigger = menu.shadowRoot?.querySelector("button");
    if (trigger !== null && trigger !== undefined) {
      click(trigger);
      await view.updateComplete;
      expect(visibleTimes(view)).toEqual([]);
    }
  });

  it("ignores question cards, whose controls live in their own shadow root", async () => {
    const ask: AskUserRequest = { askId: "ask-1", askedAt: sent, questions: [{ id: "pick", question: "Pick one", options: [{ value: "a", label: "A" }] }] };
    const view = await mount([{ entryId: "ask", role: "assistant", parts: [{ type: "askUserQuestion", ask }], meta: { timestamp: sent } }], { messageTimes: "onClick" });

    const card = view.renderRoot.querySelector("ask-user-card");
    if (!(card instanceof HTMLElement)) throw new Error("Expected a question card");

    // A click on an option retargets to the card on its way to the transcript.
    click(card);
    await view.updateComplete;
    expect(visibleTimes(view)).toEqual([]);

    const option = card.shadowRoot?.querySelector("button");
    if (option !== null && option !== undefined) {
      click(option);
      await view.updateComplete;
      expect(visibleTimes(view)).toEqual([]);
    }
  });

  it("prints the time under every message when the gateway asks for always", async () => {
    const messages = [line("a"), line("b")];
    const view = await mount(messages, { messageTimes: "always" });
    expect(visibleTimes(view)).toHaveLength(2);
    expect(visibleTimes(view)[0]?.textContent).toBe(chatMessageTimeLabel(messages[0] as ChatLine) ?? "");
    expect(visibleTimes(view)[0]?.getAttribute("title")).toContain("2026");
  });

  it("leaves always-visible times alone when a message is clicked", async () => {
    const view = await mount([line("a"), line("b")], { messageTimes: "always" });
    click(body(view));
    await view.updateComplete;
    expect(visibleTimes(view)).toHaveLength(2);
  });

  it("omits the time for a message with no usable timestamp", async () => {
    const view = await mount([{ entryId: "a", role: "user", parts: [{ type: "text", text: "x" }] }], { messageTimes: "always" });
    expect(view.renderRoot.querySelector(".chat-message-time")).toBeNull();
  });
});

describe("chatMessageTimeLabel", () => {
  it("drops the date for a message sent today", () => {
    const now = new Date("2026-10-15T22:00:00Z");
    const label = chatMessageTimeLabel(line("a", "user", "2026-10-15T20:10:00Z"), now);
    expect(label).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{2}/);
  });

  it("keeps the date for anything older, so the hour cannot be misread", () => {
    const now = new Date("2026-10-20T12:00:00Z");
    const label = chatMessageTimeLabel(line("a", "user", "2026-10-15T20:10:00Z"), now);
    expect(label).toMatch(/\d{1,2}\/\d{1,2}\/\d{2}/);
  });

  it("returns nothing rather than a NaN time", () => {
    expect(chatMessageTimeLabel({ entryId: "a", role: "user", parts: [], meta: { timestamp: "yesterday" } })).toBeUndefined();
    expect(chatMessageTimeLabel({ entryId: "a", role: "user", parts: [] })).toBeUndefined();
  });
});
