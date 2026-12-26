// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { html } from "lit";
import { SelectorControl, type SelectorOption } from "./SelectorControl";

afterEach(() => { document.body.replaceChildren(); });

const options = [
  { id: "p1", label: "pi-web", detail: "/data/home/src/pi-web" },
  { id: "p2", label: "airi", detail: "/data/home/airi" },
];

function mount(overrides: Partial<SelectorControl> = {}): SelectorControl {
  const control = Object.assign(new SelectorControl(), {
    label: "Project",
    accessibleName: "Select project",
    primary: "pi-web",
    secondary: "/data/home/src/pi-web",
    options,
    selectedId: "p1",
  }, overrides);
  document.body.append(control);
  return control;
}

function trigger(control: SelectorControl): HTMLButtonElement {
  const button = control.renderRoot.querySelector<HTMLButtonElement>(".selector-trigger");
  if (button === null) throw new Error("Missing trigger");
  return button;
}

describe("selector control", () => {
  it("shows a two-part value and a select-shaped closed control", async () => {
    const control = mount();
    await control.updateComplete;
    expect(control.renderRoot.querySelector(".selector-primary")?.textContent).toBe("pi-web");
    expect(control.renderRoot.querySelector(".selector-detail")?.textContent).toBe("/data/home/src/pi-web");
    expect(trigger(control).getAttribute("role")).toBe("combobox");
    expect(trigger(control).getAttribute("aria-expanded")).toBe("false");
  });

  it("opens a listbox with each option's label and detail, and reports a choice", async () => {
    const onChoose = vi.fn();
    const control = mount({ onChoose });
    await control.updateComplete;
    trigger(control).click();
    await control.updateComplete;
    const rendered = [...control.renderRoot.querySelectorAll<HTMLElement>("[role=option]")];
    expect(rendered.map((option) => option.querySelector(".selector-primary")?.textContent)).toEqual(["pi-web", "airi"]);
    expect(rendered.map((option) => option.querySelector(".selector-detail")?.textContent)).toEqual(["/data/home/src/pi-web", "/data/home/airi"]);
    expect(rendered[0]?.getAttribute("aria-selected")).toBe("true");
    rendered[1]?.click();
    expect(onChoose).toHaveBeenCalledWith("p2");
    await control.updateComplete;
    expect(control.renderRoot.querySelector("[role=listbox]")).toBeNull();
  });

  it("selects with the keyboard and closes on Escape", async () => {
    const onChoose = vi.fn();
    const control = mount({ onChoose });
    await control.updateComplete;
    trigger(control).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await control.updateComplete;
    expect(trigger(control).getAttribute("aria-expanded")).toBe("true");
    trigger(control).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    trigger(control).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onChoose).toHaveBeenCalledWith("p2");

    trigger(control).click();
    await control.updateComplete;
    trigger(control).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await control.updateComplete;
    expect(trigger(control).getAttribute("aria-expanded")).toBe("false");
  });

  it("stays usable while loading and only disables with no options", async () => {
    const onChoose = vi.fn();
    const control = mount({ loading: true, onChoose });
    await control.updateComplete;
    expect(trigger(control).disabled).toBe(false);
    trigger(control).click();
    await control.updateComplete;
    control.renderRoot.querySelector<HTMLElement>('[data-option-id="p1"]')?.click();
    expect(onChoose).toHaveBeenCalledWith("p1");

    const empty = mount({ options: [] });
    await empty.updateComplete;
    expect(trigger(empty).disabled).toBe(true);
  });

  it("renders a supplied indicator in the selected value and each option row", async () => {
    const optionsWithIndicator: SelectorOption[] = [
      { id: "p1", label: "pi-web", detail: "/data/home/src/pi-web", indicator: html`<span class="activity-indicator terminal" role="img" aria-label="Project terminal active"></span>` },
      { id: "p2", label: "airi", detail: "/data/home/airi" },
    ];
    const control = mount({ options: optionsWithIndicator });
    await control.updateComplete;
    expect(trigger(control).querySelector(".selector-indicator .activity-indicator.terminal")?.getAttribute("aria-label")).toBe("Project terminal active");
    trigger(control).click();
    await control.updateComplete;
    const rendered = [...control.renderRoot.querySelectorAll<HTMLElement>("[role=option]")];
    expect(rendered[0]?.querySelector(".selector-indicator .activity-indicator.terminal")?.getAttribute("aria-label")).toBe("Project terminal active");
    // The slot is reserved on rows without a mark so names stay aligned.
    expect(rendered[1]?.querySelector(".selector-indicator")).not.toBeNull();
    expect(rendered[1]?.querySelector(".activity-indicator")).toBeNull();
  });

  it("forwards section focus moves without opening the list", async () => {
    const next = vi.fn();
    const previous = vi.fn();
    const control = mount({ onFocusNextSection: next, onFocusPreviousSection: previous });
    await control.updateComplete;
    trigger(control).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    trigger(control).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(next).toHaveBeenCalledOnce();
    expect(previous).toHaveBeenCalledOnce();
    expect(trigger(control).getAttribute("aria-expanded")).toBe("false");
  });
});
