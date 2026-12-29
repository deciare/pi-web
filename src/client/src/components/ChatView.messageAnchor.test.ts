// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "./ChatView";
import type { ChatLine } from "./shared";

const messages: ChatLine[] = [
  { entryId: "user-1", role: "user", parts: [{ type: "text", text: "first message" }] },
  { entryId: "reply-1", role: "assistant", parts: [{ type: "text", text: "second message" }] },
];

let scrollIntoView: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  scrollIntoView = vi.fn();
  // happy-dom does not implement scrolling.
  HTMLElement.prototype.scrollIntoView = scrollIntoView as unknown as typeof HTMLElement.prototype.scrollIntoView;
});
afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(): Promise<ChatView> {
  const view = new ChatView();
  view.sessionId = "anchor-test";
  view.behaviors = { ...view.behaviors, followTail: true, rememberPosition: true };
  view.messageTotal = messages.length;
  view.messages = messages;
  document.body.append(view);
  await view.updateComplete;
  return view;
}

function anchorEntryIds(view: ChatView): string[] {
  return [...view.renderRoot.querySelectorAll<HTMLElement>("[data-scroll-anchor-id]")]
    .map((element) => element.dataset["scrollAnchorId"])
    .filter((id): id is string => id !== undefined)
    .map((id) => {
      try {
        const parsed: unknown = JSON.parse(id.slice(2));
        return Array.isArray(parsed) && typeof parsed[0] === "string" ? parsed[0] : "";
      } catch {
        return "";
      }
    });
}

function anchorFor(view: ChatView, entryId: string): HTMLElement | undefined {
  return [...view.renderRoot.querySelectorAll<HTMLElement>("[data-scroll-anchor-id]")]
    .find((element) => {
      const id = element.dataset["scrollAnchorId"];
      if (id === undefined || !id.startsWith("m:")) return false;
      try {
        const parsed: unknown = JSON.parse(id.slice(2));
        return Array.isArray(parsed) && parsed[0] === entryId;
      } catch {
        return false;
      }
    });
}

describe("ChatView.revealMessageEntry", () => {
  it("scrolls to the durable entry's row and marks it briefly", async () => {
    const view = await mount();
    expect(anchorEntryIds(view)).toContain("reply-1");

    expect(view.revealMessageEntry("reply-1")).toBe(true);
    const anchor = anchorFor(view, "reply-1");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(anchor?.classList.contains("routed-message-anchor")).toBe(true);

    vi.advanceTimersByTime(1_999);
    expect(anchor?.classList.contains("routed-message-anchor")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(anchor?.classList.contains("routed-message-anchor")).toBe(false);
  });

  it("reports an entry the transcript does not hold", async () => {
    const view = await mount();
    expect(view.revealMessageEntry("missing-entry")).toBe(false);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
