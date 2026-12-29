import { LocalizationController, localization } from "../localization/browser";
import { projectWorkspaceMessages as projectMessages } from "../projectWorkspaceMessages";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, css, html, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { trustApi, type Workspace } from "../api";
import type { MachineStatusSnapshot } from "../../../shared/machineStatus";
import { hasStatusUnread, renderActivityIndicator, statusActivityKind, statusWorkKind } from "./activityBadge";
import { canDeleteWorkspace, workspaceRemovalActionLabel, type WorkspaceRemovalStatuses } from "../workspaceDeletion";
import type { WorkspaceLabelItem } from "../plugins/types";
import { renderWorkspaceLabelInlineItems } from "./workspaceLabel";
import type { KeyboardNavigableSection } from "./navigationFocus";
import { createActionMenuController } from "./actionMenu";
import { renderCopyIdAction } from "./copyIdAction";
import { DetailCopyController } from "./detailCopy";
import { renderTrustMenuControl, type TrustMenuState } from "./trustMenuControl";
import { listStyles } from "./shared";
import { sidebarListStyles } from "./sidebarListStyles";
import definitions from "./folderNavigation.messages";
import "./SelectorControl";
import type { SelectorControl } from "./SelectorControl";

const messages = localization.registerMessages("core.folderNavigation.workspace", definitions);

/**
 * The workspaces of the selected project, as a control. Selecting one
 * navigates to the most recent session in it, or to the project/workspace with
 * no session when it has none; the route remains the source of truth.
 *
 * The row menu the workspace list used to carry is gone with the list, so its
 * actions sit behind a `⋯` beside the control and act on the selected
 * workspace: reorder, trust, remove, copy id.
 */
@customElement("workspace-selector")
export class WorkspaceSelector extends LitElement implements KeyboardNavigableSection {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  private readonly detailCopy = new DetailCopyController(this);
  @property({ attribute: false }) workspaces: Workspace[] = [];
  @property({ attribute: false }) selected?: Workspace;
  @property({ type: Boolean }) loading = false;
  /** The same plugin label items the default workspace row shows as its subcaption. */
  @property({ attribute: false }) workspaceLabelItems: (workspace: Workspace) => WorkspaceLabelItem[] = () => [];
  /** The machine these workspaces belong to; every request and trust scope is per machine. */
  @property({ attribute: false }) machineId = "local";
  /** Status tree of the machine these workspaces belong to; absent means no indicators. */
  @property({ attribute: false }) statusSnapshot: MachineStatusSnapshot | undefined;
  @property({ attribute: false }) workspaceRemovalStatuses: WorkspaceRemovalStatuses = new Map();
  /** The plugin's "new worktree" action, which the workspace list heading used to carry. */
  @property({ attribute: false }) createAction?: { title: string; run: () => unknown };
  @property({ attribute: false }) onSelect?: (workspace: Workspace) => void | Promise<void>;
  @property({ attribute: false }) onMove?: (workspace: Workspace, direction: -1 | 1) => void;
  @property({ attribute: false }) onDelete?: (workspace: Workspace) => void | Promise<void>;
  @property({ attribute: false }) onViewRemovalOutput?: (workspace: Workspace) => void;
  @property({ attribute: false }) onFocusPreviousSection?: () => void | Promise<void>;
  @property({ attribute: false }) onFocusNextSection?: () => void | Promise<void>;
  @property({ attribute: false }) onCancelKeyboardNavigation?: () => void | Promise<void>;

  @state() private menuOpen = false;
  @state() private trust: TrustMenuState | undefined;

  private closeMenu(): void {
    this.menuOpen = false;
    this.trust = undefined;
  }

  readonly actionMenu = createActionMenuController(
    this,
    () => this.renderRoot.querySelector<HTMLElement>(".selector-actions .action-menu-toggle") ?? undefined,
    () => { this.closeMenu(); },
  );

  private menuId(): string {
    return `workspace-selector-menu-${encodeURIComponent(this.machineId)}`;
  }

  /** The menu acts on the selection, so a different workspace closes it rather than retargeting it. */
  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("selected") || changed.has("machineId")) this.closeMenu();
  }

  private workspaceDetail(workspace: Workspace): TemplateResult | undefined {
    const items = this.workspaceLabelItems(workspace);
    return items.length === 0 ? undefined : html`${renderWorkspaceLabelInlineItems([...items])}`;
  }

  async focusSelectedOrFirst(): Promise<boolean> {
    await this.updateComplete;
    const control = this.renderRoot.querySelector<SelectorControl>("selector-control");
    if (control === null) return false;
    return await control.focusSelectedOrFirst();
  }

  private toggleMenu(): void {
    if (this.menuOpen) {
      this.closeMenu();
      return;
    }
    this.menuOpen = true;
    void this.loadTrust();
  }

  private isDeleting(workspace: Workspace): boolean {
    return this.workspaceRemovalStatuses.get(workspace.id) === "removing";
  }

  private workspaceIndicator(workspace: Workspace): TemplateResult | undefined {
    const flags = this.statusSnapshot?.workspaces[workspace.id];
    const kind = statusActivityKind(flags);
    const unreadLabel = hasStatusUnread(flags) ? projectMessages.t("workspaceUnread") : undefined;
    const workKind = statusWorkKind(flags);
    return renderActivityIndicator(kind, workKind === "terminal" ? projectMessages.t("workspaceTerminal") : projectMessages.t("workspaceActive"), unreadLabel, workKind);
  }

  private renderTrust(workspace: Workspace): TemplateResult {
    return html`<div class="workspace-menu-trust">
      ${renderTrustMenuControl({
        id: `${this.menuId()}-trusted`,
        state: this.trust,
        label: projectMessages.t("trusted"),
        busyLabel: projectMessages.t("trustedBusy"),
        onChange: (trusted) => { void this.setTrust(workspace, trusted); },
      })}
    </div>`;
  }

  private async loadTrust(): Promise<void> {
    const workspace = this.selected;
    if (workspace === undefined) return;
    const existing = this.trust;
    if (existing?.loading === true || existing?.saving === true) return;
    const target = workspace.id;
    const machineId = this.machineId;
    this.trust = { ...(existing?.trusted === undefined ? {} : { trusted: existing.trusted }), loading: true };
    try {
      const result = await trustApi.workspaceTrust(workspace.projectId, target, machineId);
      if (this.selected?.id !== target || this.machineId !== machineId) return;
      this.trust = { trusted: result.trusted };
    } catch (error) {
      if (this.selected?.id !== target || this.machineId !== machineId) return;
      this.trust = { error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async setTrust(workspace: Workspace, trusted: boolean): Promise<void> {
    const existing = this.trust;
    const target = workspace.id;
    const machineId = this.machineId;
    this.trust = { trusted, saving: true };
    try {
      const result = await trustApi.setWorkspaceTrust(workspace.projectId, target, trusted, machineId);
      if (this.selected?.id !== target || this.machineId !== machineId) return;
      this.trust = { trusted: result.trusted };
    } catch (error) {
      // Keep the prior checkbox value (revert the optimistic flip) and surface why.
      if (this.selected?.id !== target || this.machineId !== machineId) return;
      this.trust = { ...(existing?.trusted === undefined ? {} : { trusted: existing.trusted }), error: error instanceof Error ? error.message : String(error) };
    }
  }

  private removeWorkspace(workspace: Workspace): void {
    this.closeMenu();
    void this.onDelete?.(workspace);
  }

  private renderActions(workspace: Workspace, index: number): TemplateResult {
    const deleting = this.isDeleting(workspace);
    const actionLabel = workspaceRemovalActionLabel(workspace) ?? projectMessages.t("removeWorkspace");
    const canViewOutput = this.workspaceRemovalStatuses.has(workspace.id) && this.onViewRemovalOutput !== undefined;
    return html`
      ${this.createAction === undefined ? null : html`<button class="ui-button ui-menu-item" data-create @click=${() => { this.closeMenu(); void this.createAction?.run(); }}>${this.createAction.title}</button>`}
      ${this.onMove === undefined ? null : html`
        <button class="ui-button ui-menu-item" data-move ?disabled=${index === 0} @click=${() => { this.onMove?.(workspace, -1); }}>${projectMessages.t("moveUp")}</button>
        <button class="ui-button ui-menu-item" data-move ?disabled=${index === this.workspaces.length - 1} @click=${() => { this.onMove?.(workspace, 1); }}>${projectMessages.t("moveDown")}</button>
      `}
      ${this.renderTrust(workspace)}
      ${canViewOutput ? html`
        <button class="ui-button ui-menu-item" data-view-output @click=${() => { this.closeMenu(); this.onViewRemovalOutput?.(workspace); }}>${projectMessages.t("viewRemovalOutput")}</button>
      ` : null}
      ${canDeleteWorkspace(workspace) ? html`
        <button class="danger ui-button ui-menu-item" data-remove title=${deleting ? projectMessages.t("removalProgress") : actionLabel} ?disabled=${deleting} @click=${() => { this.removeWorkspace(workspace); }}>${deleting ? projectMessages.t("removing") : actionLabel}</button>
      ` : null}
      ${renderCopyIdAction("workspace", workspace.id, this.detailCopy)}
    `;
  }

  override render(): TemplateResult {
    const selected = this.selected;
    const index = selected === undefined ? -1 : this.workspaces.findIndex((workspace) => workspace.id === selected.id);
    return html`
      <selector-control
        ?has-actions=${selected !== undefined}
        .label=${messages.t("workspaces")}
        .accessibleName=${messages.t("selectWorkspace")}
        .primary=${this.selected?.label ?? ""}
        .secondary=${this.selected === undefined ? undefined : this.workspaceDetail(this.selected)}
        .options=${this.workspaces.map((workspace) => ({ id: workspace.id, label: workspace.label, detail: this.workspaceDetail(workspace), indicator: this.workspaceIndicator(workspace) }))}
        .selectedId=${this.selected?.id}
        .loading=${this.loading}
        .onChoose=${(id: string) => { const workspace = this.workspaces.find((candidate) => candidate.id === id); if (workspace !== undefined) void this.onSelect?.(workspace); }}
        .onFocusPreviousSection=${this.onFocusPreviousSection}
        .onFocusNextSection=${this.onFocusNextSection}
      >
        ${selected === undefined ? null : html`
          <div slot="actions" class="action-menu selector-actions">
            <button
              class="ui-button ui-button--icon action-menu-toggle ui-nav-row-action ui-popup-trigger"
              title=${projectMessages.t("workspaceActions")}
              aria-label=${projectMessages.t("detailsFor", { label: selected.label })}
              aria-expanded=${String(this.menuOpen)}
              aria-controls=${this.menuId()}
              @click=${(event: MouseEvent) => { event.stopPropagation(); this.toggleMenu(); }}
            >⋯</button>
            ${this.menuOpen ? html`
              <div popover="auto" class="action-menu-panel ui-menu ui-nav-row-menu ui-popup-panel" data-ui-context="workspace-actions" id=${this.menuId()} @click=${(event: MouseEvent) => { event.stopPropagation(); }}>
                ${this.renderActions(selected, index)}
              </div>
            ` : null}
          </div>
        `}
      </selector-control>
    `;
  }
  static override styles = [listStyles, sidebarListStyles, css`
    /* listStyles models a scrollable list and clips its host; this host holds a
       dropdown that must escape it. Unlayered, so it wins over the theme layer. */
    :host { display: block; overflow: visible; }
    /* The action button shares the trigger's height instead of its own 44px control size:
       both stretch to the tallest, and the button contributes only its glyph. */
    .selector-actions { flex: none; align-self: stretch; display: flex; }
    .selector-actions .action-menu-toggle { flex: 1 1 auto; height: auto; min-height: 0; padding-block: 0; }
    .action-menu-panel > * + * { box-shadow: inset 0 1px var(--pi-border-muted); }
  `];
}
