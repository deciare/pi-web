import { LocalizationController, localization } from "../localization/browser";
import { projectWorkspaceMessages as projectMessages } from "../projectWorkspaceMessages";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, css, html, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { trustApi, workspacesApi, type Project } from "../api";
import type { MachineStatusSnapshot } from "../../../shared/machineStatus";
import { hasStatusUnread, renderActivityIndicator, statusActivityKind, statusWorkKind } from "./activityBadge";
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

const messages = localization.registerMessages("core.folderNavigation.project", definitions);

interface RootTrustState extends TrustMenuState {
  workspaceId?: string;
}

/**
 * The selected session's project, as a control rather than a list. The route
 * owns the selection, so this widget renders a projection of it and reports a
 * choice; it never keeps an authoritative value of its own.
 *
 * Replacing the project list also removed the row menu that carried its
 * actions, so the same actions live behind a `⋯` beside the control: reorder,
 * trust the project's root folder, close it, copy its id.
 */
@customElement("project-selector")
export class ProjectSelector extends LitElement implements KeyboardNavigableSection {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  private readonly detailCopy = new DetailCopyController(this);
  @property({ attribute: false }) projects: Project[] = [];
  @property({ attribute: false }) selected?: Project;
  @property({ type: Boolean }) loading = false;
  /** The machine these projects belong to; every request and trust scope is per machine. */
  @property({ attribute: false }) machineId = "local";
  /** Status tree of the machine these projects belong to; absent means no indicators. */
  @property({ attribute: false }) statusSnapshot: MachineStatusSnapshot | undefined;
  @property({ attribute: false }) onSelect?: (project: Project) => void | Promise<void>;
  @property({ attribute: false }) onClose?: (project: Project) => void | Promise<void>;
  @property({ attribute: false }) onProjectSettings?: (project: Project) => void;
  @property({ attribute: false }) onMove?: (project: Project, direction: -1 | 1) => void;
  @property({ attribute: false }) onFocusNextSection?: () => void | Promise<void>;
  @property({ attribute: false }) onCancelKeyboardNavigation?: () => void | Promise<void>;

  @state() private menuOpen = false;
  @state() private rootTrust: RootTrustState | undefined;

  private closeMenu(): void {
    this.menuOpen = false;
    this.rootTrust = undefined;
  }

  readonly actionMenu = createActionMenuController(
    this,
    () => this.renderRoot.querySelector<HTMLElement>(".selector-actions .action-menu-toggle") ?? undefined,
    () => { this.closeMenu(); },
  );

  private menuId(): string {
    return `project-selector-menu-${encodeURIComponent(this.machineId)}`;
  }

  /** The menu acts on the selection, so a different project closes it rather than retargeting it. */
  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("selected") || changed.has("machineId")) {
      this.menuOpen = false;
      this.rootTrust = undefined;
    }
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
    void this.loadRootTrust();
  }

  private trustScope(project: Project): string {
    return JSON.stringify([this.machineId, project.id, project.path]);
  }

  private renderRootTrust(project: Project): TemplateResult {
    return html`<div class="project-menu-trust">
      ${renderTrustMenuControl({
        id: `${this.menuId()}-trusted`,
        state: this.rootTrust,
        label: projectMessages.t("trustRoot"),
        busyLabel: projectMessages.t("trustRootBusy"),
        describedBy: `${this.menuId()}-path`,
        onChange: (trusted) => { void this.setRootTrust(project, trusted); },
      })}
    </div>`;
  }

  private async loadRootTrust(): Promise<void> {
    const project = this.selected;
    if (project === undefined) return;
    const machineId = this.machineId;
    const scope = this.trustScope(project);
    const existing = this.rootTrust;
    if (existing?.loading === true || existing?.saving === true) return;
    this.rootTrust = { ...(existing?.workspaceId === undefined ? {} : { workspaceId: existing.workspaceId }), loading: true };
    try {
      const workspaces = await workspacesApi.workspaces(project.id, machineId);
      // A provider's main workspace need not be the root. Never trust a
      // different folder merely because it is selected or marked as main.
      const root = workspaces.find((workspace) => workspace.projectId === project.id && workspace.path === project.path);
      if (root === undefined) throw new Error(projectMessages.t("trustRootUnavailable"));
      const result = await trustApi.workspaceTrust(project.id, root.id, machineId);
      if (this.selected === undefined || this.trustScope(this.selected) !== scope) return;
      this.rootTrust = { workspaceId: root.id, trusted: result.trusted };
    } catch (error) {
      if (this.selected === undefined || this.trustScope(this.selected) !== scope) return;
      this.rootTrust = { error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async setRootTrust(project: Project, trusted: boolean): Promise<void> {
    const machineId = this.machineId;
    const scope = this.trustScope(project);
    const existing = this.rootTrust;
    if (existing?.workspaceId === undefined || existing.trusted === undefined || existing.loading === true || existing.saving === true) return;
    this.rootTrust = { workspaceId: existing.workspaceId, trusted, saving: true };
    try {
      const result = await trustApi.setWorkspaceTrust(project.id, existing.workspaceId, trusted, machineId);
      if (this.selected === undefined || this.trustScope(this.selected) !== scope) return;
      this.rootTrust = { workspaceId: existing.workspaceId, trusted: result.trusted };
    } catch (error) {
      if (this.selected === undefined || this.trustScope(this.selected) !== scope) return;
      this.rootTrust = { ...existing, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private close(project: Project): void {
    this.closeMenu();
    if (confirm(projectMessages.t("confirmClose", { name: project.name }))) void this.onClose?.(project);
  }

  private projectIndicator(project: Project): TemplateResult | undefined {
    const flags = this.statusSnapshot?.projects[project.id];
    const kind = statusActivityKind(flags);
    const unreadLabel = hasStatusUnread(flags) ? projectMessages.t("projectUnread") : undefined;
    const workKind = statusWorkKind(flags);
    return renderActivityIndicator(kind, workKind === "terminal" ? projectMessages.t("projectTerminal") : projectMessages.t("projectActive"), unreadLabel, workKind);
  }

  override render(): TemplateResult {
    const selected = this.selected;
    const index = selected === undefined ? -1 : this.projects.findIndex((project) => project.id === selected.id);
    return html`
      <selector-control
        ?has-actions=${selected !== undefined}
        .label=${messages.t("projects")}
        .accessibleName=${messages.t("selectProject")}
        .primary=${this.selected?.name ?? ""}
        .secondary=${this.selected?.path}
        .options=${this.projects.map((project) => ({ id: project.id, label: project.name, detail: project.path, indicator: this.projectIndicator(project) }))}
        .selectedId=${this.selected?.id}
        .loading=${this.loading}
        .onChoose=${(id: string) => { const project = this.projects.find((candidate) => candidate.id === id); if (project !== undefined) void this.onSelect?.(project); }}
        .onFocusNextSection=${this.onFocusNextSection}
      >
        ${selected === undefined ? null : html`
          <div slot="actions" class="action-menu selector-actions">
            <button
              class="ui-button ui-button--icon action-menu-toggle ui-nav-row-action ui-popup-trigger"
              title=${projectMessages.t("projectActions")}
              aria-label=${projectMessages.t("actionsFor", { name: selected.name })}
              aria-expanded=${String(this.menuOpen)}
              aria-controls=${this.menuId()}
              @click=${(event: MouseEvent) => { event.stopPropagation(); this.toggleMenu(); }}
            >⋯</button>
            ${this.menuOpen ? html`
              <div popover="auto" class="action-menu-panel ui-menu ui-nav-row-menu ui-popup-panel" data-ui-context="project-actions" id=${this.menuId()} @click=${(event: MouseEvent) => { event.stopPropagation(); }}>
                ${this.onMove === undefined ? null : html`
                  <button class="ui-button ui-menu-item" data-move ?disabled=${index === 0} @click=${() => { this.onMove?.(selected, -1); }}>${projectMessages.t("moveUp")}</button>
                  <button class="ui-button ui-menu-item" data-move ?disabled=${index === this.projects.length - 1} @click=${() => { this.onMove?.(selected, 1); }}>${projectMessages.t("moveDown")}</button>
                `}
                ${this.onProjectSettings === undefined ? null : html`<button class="ui-button ui-menu-item" data-project-settings @click=${() => { this.closeMenu(); this.onProjectSettings?.(selected); }}>${projectMessages.t("projectSettingsAction")}</button>`}
                ${this.renderRootTrust(selected)}
                <button class="ui-button ui-menu-item" title=${projectMessages.t("closeProject")} @click=${() => { this.close(selected); }}>${projectMessages.t("close")}</button>
                <div class="ui-menu-group" data-menu-group="details">
                  <dl class="workspace-menu-details ui-menu-details">
                    <div class="workspace-detail-row ui-menu-detail">
                      <dt>${projectMessages.t("path")}</dt>
                      <dd title=${selected.path}><bdi dir="ltr" id=${`${this.menuId()}-path`}>${selected.path}</bdi></dd>
                    </div>
                  </dl>
                  ${renderCopyIdAction("project", selected.id, this.detailCopy)}
                </div>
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
