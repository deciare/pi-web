import { LocalizationController, localization } from "../localization/browser";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import definitions from "./selector.messages";
import { activityIndicatorStyles } from "../theme/base/activityIndicatorStyles";

const messages = localization.registerMessages("core.selector", definitions);

export interface SelectorOption {
  id: string;
  /** Emphasised, single-line value. */
  label: string;
  /** Muted inline detail: a path, or rendered plugin label items. */
  detail?: string | TemplateResult;
  /** Leading status mark, such as an activity/unread indicator; carries its own accessible label. */
  indicator?: TemplateResult;
}

/**
 * A select-shaped control that can render two-part rows, which a native
 * `<select>` cannot. The panel owns the route, so this component only reports
 * a choice; `selectedId` is always a projection of the current selection.
 */
@customElement("selector-control")
export class SelectorControl extends LitElement {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  @property({ attribute: false }) label = "";
  @property({ attribute: false }) accessibleName = "";
  @property({ attribute: false }) primary = "";
  @property({ attribute: false }) secondary: string | TemplateResult | undefined;
  @property({ attribute: false }) options: readonly SelectorOption[] = [];
  @property({ attribute: false }) selectedId: string | undefined;
  @property({ type: Boolean }) loading = false;
  @property({ attribute: false }) onChoose?: (id: string) => void;
  @property({ attribute: false }) onFocusPreviousSection?: () => void | Promise<void>;
  @property({ attribute: false }) onFocusNextSection?: () => void | Promise<void>;

  @state() private open = false;
  @state() private activeIndex = -1;

  private readonly onDocumentPointerDown = (event: Event): void => {
    if (!this.open) return;
    if (event.composedPath().includes(this)) return;
    this.close(false);
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.ownerDocument.addEventListener("pointerdown", this.onDocumentPointerDown, true);
  }

  override disconnectedCallback(): void {
    this.ownerDocument.removeEventListener("pointerdown", this.onDocumentPointerDown, true);
    super.disconnectedCallback();
  }

  // Loading is a busy presentation, not a lock: a user may switch again while
  // a previous destination resolves, and the route coordinator keeps the newest.
  private get disabled(): boolean {
    return this.options.length === 0;
  }

  private toggle(): void {
    if (this.disabled) return;
    if (this.open) this.close(true);
    else this.openMenu();
  }

  private openMenu(): void {
    if (this.disabled) return;
    this.open = true;
    this.activeIndex = Math.max(0, this.options.findIndex((option) => option.id === this.selectedId));
  }

  private close(refocus: boolean): void {
    if (!this.open) return;
    this.open = false;
    this.activeIndex = -1;
    if (refocus) void this.updateComplete.then(() => { this.trigger()?.focus(); });
  }

  private choose(index: number): void {
    const option = this.options[index];
    if (option === undefined) return;
    this.open = false;
    this.activeIndex = -1;
    this.onChoose?.(option.id);
    void this.updateComplete.then(() => { this.trigger()?.focus(); });
  }

  async focusSelectedOrFirst(): Promise<boolean> {
    await this.updateComplete;
    const trigger = this.trigger();
    trigger?.focus();
    return trigger !== undefined;
  }

  private trigger(): HTMLButtonElement | undefined {
    return this.renderRoot.querySelector<HTMLButtonElement>(".selector-trigger") ?? undefined;
  }

  private handleKeydown(event: KeyboardEvent): void {
    if (!this.open && event.key === "ArrowLeft" && this.onFocusPreviousSection !== undefined) {
      event.preventDefault();
      void this.onFocusPreviousSection();
      return;
    }
    if (!this.open && event.key === "ArrowRight" && this.onFocusNextSection !== undefined) {
      event.preventDefault();
      void this.onFocusNextSection();
      return;
    }
    if (event.key === "Escape") {
      if (!this.open) return;
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
      if (this.disabled) return;
      event.preventDefault();
      if (!this.open) {
        this.openMenu();
        return;
      }
    }
    if (!this.open) return;
    const last = this.options.length - 1;
    if (event.key === "ArrowDown") this.activeIndex = this.activeIndex >= last ? 0 : this.activeIndex + 1;
    else if (event.key === "ArrowUp") this.activeIndex = this.activeIndex <= 0 ? last : this.activeIndex - 1;
    else if (event.key === "Home") this.activeIndex = 0;
    else if (event.key === "End") this.activeIndex = last;
    else if (event.key === "Enter" || event.key === " ") this.choose(this.activeIndex);
  }

  override render(): TemplateResult {
    const selected = this.options.find((option) => option.id === this.selectedId);
    const primary = selected?.label ?? (this.primary || (this.loading ? messages.t("loading") : messages.t("none")));
    const secondary = selected?.detail ?? this.secondary;
    // Reserve the mark slot for every row once any row has one, so labels stay aligned.
    const hasIndicators = this.options.some((option) => option.indicator !== undefined);
    return html`
      <section class="selector" data-ui-context="selector" part="selector" aria-busy=${String(this.loading)}>
        <span class="selector-label">${this.label}</span>
        <div class="selector-frame">
          <div class="selector-trigger-wrap">
            <button
              type="button"
              class="selector-trigger"
              role="combobox"
              aria-haspopup="listbox"
              aria-expanded=${String(this.open)}
              aria-controls="selector-listbox"
              aria-activedescendant=${this.open && this.activeIndex >= 0 ? `selector-option-${String(this.activeIndex)}` : nothing}
              aria-label=${this.accessibleName}
              ?disabled=${this.disabled}
              @click=${() => { this.toggle(); }}
              @keydown=${(event: KeyboardEvent) => { this.handleKeydown(event); }}
            >
              <span class="selector-value">
                ${hasIndicators ? html`<span class="selector-indicator">${selected?.indicator ?? nothing}</span>` : null}
                <span class="selector-primary" part="value">${primary}</span>
                ${secondary === undefined || secondary === "" ? null : html`<span class="selector-separator" aria-hidden="true">·</span><small class="selector-detail" part="detail">${secondary}</small>`}
              </span>
              <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6"></path></svg>
            </button>
            ${this.open ? html`
              <div class="selector-menu" id="selector-listbox" role="listbox" aria-label=${this.accessibleName}>
                ${this.options.map((option, index) => html`
                  <div
                    class=${`selector-option ${index === this.activeIndex ? "active" : ""}`}
                    id=${`selector-option-${String(index)}`}
                    data-option-id=${option.id}
                    role="option"
                    aria-selected=${String(option.id === this.selectedId)}
                    @click=${() => { this.choose(index); }}
                    @pointermove=${() => { this.activeIndex = index; }}
                  >
                    ${hasIndicators ? html`<span class="selector-indicator">${option.indicator ?? nothing}</span>` : null}
                    <span class="selector-primary">${option.label}</span>
                    ${option.detail === undefined || option.detail === "" ? null : html`<span class="selector-separator" aria-hidden="true">·</span><small class="selector-detail">${option.detail}</small>`}
                  </div>
                `)}
              </div>
            ` : null}
          </div>
          <slot name="actions"></slot>
        </div>
      </section>
    `;
  }

  static override styles = [activityIndicatorStyles, css`
    :host { display: block; --selector-inline-padding: 10px; }
    .selector { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 8px; padding-block: 6px; padding-inline: var(--selector-inline-padding); border-bottom: 1px solid var(--pi-border-muted); }
    /* With a trailing action the control hands its end inset to that column, so the
       widget box meets the button column exactly as a list row's content does. */
    :host([has-actions]) .selector { padding-inline-end: 0; }
    .selector-label { color: var(--pi-muted); font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
    .selector-frame { display: flex; align-items: stretch; min-width: 0; }
    /* The listbox is absolutely positioned against this wrapper, so it stays under
       the widget however much room the action column takes. */
    .selector-trigger-wrap { position: relative; display: flex; flex: 1 1 auto; min-width: 0; }
    .selector-trigger { box-sizing: border-box; display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; width: 100%; padding: 4px 6px; border: 1px solid var(--pi-border); border-radius: 4px; background: var(--pi-bg); color: var(--pi-text); font: inherit; text-align: start; cursor: pointer; }
    .selector-trigger:disabled { cursor: default; opacity: .7; }
    .selector-trigger:focus-visible { outline: 2px solid var(--pi-accent); outline-offset: 1px; }
    .selector-value { flex: 1 1 auto; min-width: 0; display: flex; align-items: baseline; gap: 6px; overflow: hidden; }
    .selector-indicator { flex: 0 0 auto; align-self: center; display: inline-grid; place-items: center; width: 10px; height: 10px; }
    .selector-primary { min-width: 0; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .selector-separator { flex: 0 0 auto; color: var(--pi-dim, var(--pi-muted)); }
    .selector-detail { min-width: 0; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--pi-muted); font-size: 11px; font-weight: 400; }
    .chevron { flex: 0 0 auto; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; color: var(--pi-muted); }
    .selector-menu { position: absolute; z-index: 20; inset-inline: 0; top: calc(100% + 2px); max-height: min(320px, 50vh); overflow: auto; border: 1px solid var(--pi-border); border-radius: 6px; background: var(--pi-surface); box-shadow: 0 12px 28px var(--pi-shadow-strong, rgba(0, 0, 0, .45)); }
    .selector-option { display: flex; flex-direction: row; align-items: baseline; gap: 6px; padding: 8px 10px; cursor: pointer; min-width: 0; }
    .selector-option.active { background: var(--pi-surface-hover); }
    .selector-option[aria-selected="true"] { background: var(--pi-selection-bg); }
    @container navigation-panel (max-width: 420px) {
      .selector { grid-template-columns: minmax(0, 1fr); gap: 2px; }
      .selector-label { font-size: 10px; }
    }
  `];
}
