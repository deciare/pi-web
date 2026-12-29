import { LocalizationController, localization } from "../localization/browser";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import type { NavigationTreeSession, NavigationTreeSnapshot, SessionFolder } from "../../../shared/navigationTree";
import type { FolderOperation } from "../../../shared/navigationTree";
import type { SessionActivity, SessionInfo, SessionStatus } from "../api";
import type { StatusFlags } from "../../../shared/machineStatus";
import { shortSessionId } from "../sessionLabels";
import type { SessionLabelItem } from "../plugins/types";
import { renderSessionLabelItems } from "./sessionLabel";
import { isArchivableSessionInfo, isTransientNewSessionInfo } from "../sessionPersistence";
import { createActionMenuController } from "./actionMenu";
import { renderCopyIdAction } from "./copyIdAction";
import { DetailCopyController } from "./detailCopy";
import { interventionRequiredLabel, renderActionActivityIndicator } from "./activityBadge";
import type { KeyboardNavigableSection } from "./navigationFocus";
import { activateSelectableRow, focusSelectedOrFirstSelectableRow, handleSelectableRowKeyboard } from "./selectableRow";
import { uiTranscriptStyles } from "./ui/transcriptStyles";
import { listStyles } from "./shared";
import { sidebarListStyles } from "./sidebarListStyles";
import { uiSelectionStyles } from "./ui/dialogStyles";
import type { FolderNode, SessionNode } from "./folderTreeModel";
import { buildSessionTree, countNested, flattenFolders, flattenSessionNodes, isFolderDescendant, resolveSessionFolders, treeRowActivityKind, treeRowIsWorking, treeRowUnread } from "./folderTreeModel";
import "./ModalSurface";
import definitions from "./folderTree.messages";

export const folderTreeMessages = localization.registerMessages("core.folderTree", definitions);
const messages = folderTreeMessages;

/** Collapsed folders and subsession groups outlive this instance but not the browser tab. Both start open. */
const collapsedFolders = new Set<string>();
const collapsedSessions = new Set<string>();

function sessionLabel(session: { name?: string; firstMessage: string; id: string }): string {
  if (session.name !== undefined && session.name !== "") return session.name;
  return session.firstMessage !== "" ? session.firstMessage : shortSessionId(session.id);
}

function sessionMenuId(sessionId: string): string {
  return `tree-session-menu-${encodeURIComponent(sessionId)}`;
}

function folderMenuId(folderId: string): string {
  return `tree-folder-menu-${encodeURIComponent(folderId)}`;
}

/**
 * The one navigation list: folders, nested subsessions, pins and an archived
 * section, across every project. The tree is a projection of `tree` state from
 * the daemon; structural writes go back through the callbacks so the app shell
 * keeps one writer and one refresh point.
 */
@customElement("session-folder-tree")
export class SessionFolderTree extends LitElement implements KeyboardNavigableSection {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  @property({ attribute: false }) tree?: NavigationTreeSnapshot;
  @property({ type: String }) machineId = "local";
  @property({ attribute: false }) selectedSession?: SessionInfo;
  @property({ attribute: false }) currentProjectId?: string;
  @property({ attribute: false }) currentWorkspaceId?: string;
  @property({ type: Boolean }) loading = false;
  @property({ type: Number }) startingCount = 0;
  @property({ type: Boolean }) canStart = false;
  @property({ type: Boolean, reflect: true }) collapsible = false;
  @property({ type: Boolean, reflect: true }) collapsed = false;
  @property({ attribute: false }) statuses: Record<string, SessionStatus> = {};
  @property({ attribute: false }) activities: Record<string, SessionActivity> = {};
  @property({ attribute: false }) sessionFlags: Readonly<Record<string, StatusFlags>> | undefined;
  @property({ attribute: false }) sending: Record<string, true> = {};
  @property({ attribute: false }) unreadSessionIds: ReadonlySet<string> = new Set();
  @property({ attribute: false }) sessionLabelItems: (session: SessionInfo) => SessionLabelItem[] = () => [];
  @property({ attribute: false }) onWriteFolders?: (operations: readonly FolderOperation[]) => Promise<void>;
  @property({ attribute: false }) onSetPlacement?: (sessionId: string, folderIds: readonly string[]) => Promise<void>;
  @property({ attribute: false }) onSetPins?: (sessionIds: readonly string[]) => Promise<void>;

  @property({ attribute: false }) onSelect?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onStart?: (folderId?: string | null) => void;
  @property({ attribute: false }) onToggleCollapsed?: () => void;
  @property({ attribute: false }) onPin?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onUnpin?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onMovePin?: (session: NavigationTreeSession, direction: -1 | 1) => void | Promise<void>;
  @property({ attribute: false }) onArchive?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onArchiveWithDescendants?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onRestore?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onDelete?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onDeleteArchived?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onDetachParent?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onMarkRead?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onMarkUnread?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onReload?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onMoveProject?: (session: NavigationTreeSession) => void | Promise<void>;
  @property({ attribute: false }) onRename?: (session: NavigationTreeSession) => void;
  @property({ attribute: false }) onCleanup?: () => void;
  @property({ attribute: false }) onFocusPreviousSection?: () => void | Promise<void>;
  @property({ attribute: false }) onFocusNextSection?: () => void | Promise<void>;
  @property({ attribute: false }) onCancelKeyboardNavigation?: () => void | Promise<void>;

  private readonly detailCopy = new DetailCopyController(this);
  @state() private filter: "current" | "all" = "all";
  @state() private archivedExpanded = false;
  @state() private openMenuSessionId: string | undefined;
  @state() private openMenuFolderId: string | undefined;
  @state() private moveTarget: NavigationTreeSession | undefined;
  @state() private moveFolderTarget: SessionFolder | undefined;
  @state() private busy = false;
  @state() private error = "";
  @state() private drag: { kind: "session" | "folder"; id: string } | undefined;
  @state() private dropFolderId: string | null | undefined;
  @state() private expansionRevision = 0;

  readonly actionMenu = createActionMenuController(this, () => {
    const scope = this.openMenuSessionId ?? this.openMenuFolderId;
    if (scope === undefined) return undefined;
    const row = [...this.renderRoot.querySelectorAll<HTMLElement>("[data-session-id], [data-folder-id]")]
      .find((item) => item.dataset["sessionId"] === scope || item.dataset["folderId"] === scope);
    return row?.querySelector<HTMLElement>(".action-menu-toggle") ?? undefined;
  }, () => {
    this.openMenuSessionId = undefined;
    this.openMenuFolderId = undefined;
  });

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("tree") && this.openMenuSessionId !== undefined && this.tree?.sessions.some((session) => session.id === this.openMenuSessionId) === false) this.openMenuSessionId = undefined;
    if (changed.has("tree") && this.openMenuFolderId !== undefined && this.tree?.folders.some((folder) => folder.id === this.openMenuFolderId) === false) this.openMenuFolderId = undefined;
    if (changed.has("collapsed") && this.collapsed) {
      this.openMenuSessionId = undefined;
      this.openMenuFolderId = undefined;
    }
  }

  protected override updated(): void {
    const selected = this.selectedSession;
    if (selected === undefined) {
      this.lastScrolledSessionId = undefined;
      return;
    }
    // Scroll only when the selection actually changes. A background tree
    // refresh can replace the selected session object while its id is the
    // same, and a working session elsewhere must not pull the list away from
    // the row the user is trying to reach.
    if (selected.id === this.lastScrolledSessionId) return;
    if (this.tree?.sessions.some((session) => session.id === selected.id) !== true) return;
    this.lastScrolledSessionId = selected.id;
    this.revealSelected();
  }

  private lastScrolledSessionId: string | undefined;

  /**
   * Render-order candidates for automatic selection after a session leaves the
   * list. Scoped to the current project/workspace so the replacement stays
   * inside the navigation the route owns, whatever the filter shows.
   */
  automaticSessionCandidates(_sessions: SessionInfo[]): SessionInfo[] {
    void _sessions;
    const tree = this.tree;
    if (tree === undefined) return [];
    const model = buildSessionTree({
      sessions: tree.sessions,
      folders: tree.folders,
      placements: tree.placements,
      pinnedSessionIds: tree.sessionIds,
      filter: "current",
      currentProjectId: this.currentProjectId,
      currentWorkspaceId: this.currentWorkspaceId,
    });
    return [
      ...flattenSessionNodes(model.folders),
      ...model.ungrouped,
    ].filter((node) => node.session.archived !== true).map((node) => node.session);
  }

  async focusSelectedOrFirst(): Promise<boolean> {
    await this.updateComplete;
    return focusSelectedOrFirstSelectableRow(this.renderRoot, { fallbackSelector: ".section-toggle" });
  }

  private model() {
    const tree = this.tree;
    if (tree === undefined) return undefined;
    return buildSessionTree({
      sessions: tree.sessions,
      folders: tree.folders,
      placements: tree.placements,
      pinnedSessionIds: tree.sessionIds,
      filter: this.filter,
      currentProjectId: this.currentProjectId,
      currentWorkspaceId: this.currentWorkspaceId,
    });
  }

  override render(): TemplateResult {
    const model = this.model();
    const total = this.tree?.sessions.filter((session) => session.archived !== true).length ?? 0;
    const unread = model?.visibleSessionCount === undefined ? 0 : this.unreadCount();
    return html`
      <section data-ui-context="sessions" data-collapsed=${String(this.collapsed)}>
        ${this.renderHeading(total, unread)}
        ${this.collapsed ? null : html`
          <div class="list-body ui-nav-list tree-body" aria-busy=${String(this.loading)}
            @dragover=${(event: DragEvent) => { this.dragOverRoot(event); }}
            @dragleave=${() => { if (this.dropFolderId === null) this.dropFolderId = undefined; }}
            @drop=${(event: DragEvent) => { void this.drop(event, null); }}
          >
            ${this.loading && model === undefined ? html`<div class="list-status" role="status">${messages.t("loading")}</div>` : null}
            ${this.startingCount > 0 ? this.renderStarting() : null}
            ${this.error === "" ? null : html`<div class="tree-error" role="alert">${this.error}</div>`}
            ${model === undefined ? null : html`
              ${repeat(model.folders, (node) => node.folder.id, (node) => this.renderFolder(node))}
              ${this.renderUngrouped(model.ungrouped)}
              ${this.renderArchived(model.archived)}
            `}
          </div>
        `}
        ${this.renderOpenSessionMenu()}
        ${this.renderMoveDialog()}
        ${this.renderMoveFolderDialog()}
      </section>
    `;
  }

  private renderHeading(total: number, unread: number): TemplateResult {
    const title = messages.t("sessions");
    const controls = html`
      <label class="tree-filter" title=${messages.t("filterToggleTitle")}>
        <input type="checkbox" .checked=${this.filter === "all"} aria-label=${messages.t("filterAll")} @click=${(event: MouseEvent) => { event.stopPropagation(); }} @change=${(event: Event) => { const input = event.target; if (input instanceof HTMLInputElement) this.setFilter(input.checked ? "all" : "current"); }} />
        <span>${messages.t("filterAll")}</span>
      </label>
      <button class="ui-button cleanup-entry" title=${messages.t("cleanupPreview")} @click=${(event: MouseEvent) => { event.stopPropagation(); this.onCleanup?.(); }}>${messages.t("cleanup")}</button>
      <button class="ui-button ui-button--icon tree-new-folder" title=${messages.t("newFolder")} aria-label=${messages.t("newFolder")} @click=${(event: MouseEvent) => { event.stopPropagation(); void this.createFolder(null); }}>⊞</button>
      <button class="ui-button ui-button--icon tree-start" title=${this.startingCount > 0 ? messages.t("startAnother") : messages.t("start")} aria-label=${this.startingCount > 0 ? messages.t("startAnother") : messages.t("start")} ?disabled=${!this.canStart} @click=${(event: MouseEvent) => { event.stopPropagation(); this.onStart?.(); }}>+</button>
    `;
    if (!this.collapsible) {
      return html`<h2 class="ui-toolbar"><span class="ui-toolbar-title plain-heading">${title}</span><span class="ui-toolbar-group">${unread === 0 ? null : html`<small class="section-unread-count">${messages.t("unread", { count: unread })}</small>`}${controls}</span></h2>`;
    }
    const selectedSummary = this.selectedSession === undefined ? "" : sessionLabel(this.selectedSession);
    return html`
      <h2 class="ui-toolbar">
        <button class="ui-button ui-toolbar-title section-toggle ui-nav-section-toggle" aria-expanded=${String(!this.collapsed)} @click=${() => { this.onToggleCollapsed?.(); }}><span class="section-title"><span class="section-name">${this.collapsed ? "▸" : "▾"} ${title}</span>${this.collapsed && selectedSummary !== "" ? html`<small class="section-selected">${selectedSummary}</small>` : null}</span></button>
        <span class="ui-toolbar-group">${unread === 0 ? null : html`<small class="section-unread-count">${messages.t("unread", { count: unread })}</small>`}${controls}</span>
      </h2>
    `;
  }

  private renderStarting(): TemplateResult {
    return html`<div class="tree-starting" role="status"><span class="activity-indicator sending" aria-hidden="true"></span>${messages.t("starting", { count: this.startingCount })}</div>`;
  }

  private renderFolder(node: FolderNode): TemplateResult {
    const expanded = !collapsedFolders.has(node.folder.id);
    const open = this.openMenuFolderId === node.folder.id;
    return html`
      <div
        class=${`folder-row action-row ui-nav-row ${this.dropFolderId === node.folder.id ? "drop-target" : ""}`}
        part="row folder-row"
        style=${`--depth:${String(node.depth)}`}
        data-folder-id=${node.folder.id}
        data-depth=${node.depth}
        data-expanded=${String(expanded)}
        draggable="true"
        tabindex="0"
        title=${node.folder.name}
        @dragstart=${(event: DragEvent) => { this.startDrag(event, { kind: "folder", id: node.folder.id }); }}
        @dragend=${() => { this.clearDrag(); }}
        @dragover=${(event: DragEvent) => { this.dragOver(event, node.folder.id); }}
        @dragleave=${() => { if (this.dropFolderId === node.folder.id) this.dropFolderId = undefined; }}
        @drop=${(event: DragEvent) => { void this.drop(event, node.folder.id); }}
        @click=${(event: MouseEvent) => { activateSelectableRow(event, () => { this.toggleFolder(node.folder.id); }); }}
        @keydown=${(event: KeyboardEvent) => { handleSelectableRowKeyboard(event, { activate: () => { this.toggleFolder(node.folder.id); } }); }}
        @focusin=${(event: FocusEvent) => { this.focusedRow = event.target instanceof HTMLElement ? event.target : undefined; }}
        @focusout=${() => { this.focusedRow = undefined; }}
      >
        ${this.renderGuides(node.depth)}
        <div class="action-main folder-main" part="main folder-main">
          <span class="disclosure ui-disclosure-indicator" part="disclosure" aria-hidden="true" aria-expanded=${String(expanded)}></span>
          <svg class="folder-icon" part="folder-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path></svg>
          <span class="folder-name ui-nav-row-label" part="label" dir="auto" title=${node.folder.name}>${node.folder.name}</span>
          <small class="folder-count" part="count">${messages.t("folderCount", { count: node.sessionCount })}</small>
        </div>
        <div class="action-menu">
          <button class="ui-button ui-button--icon action-menu-toggle" aria-expanded=${String(open)} aria-controls=${folderMenuId(node.folder.id)} title=${messages.t("folderMenu")} @click=${(event: MouseEvent) => { event.stopPropagation(); this.toggleFolderMenu(node.folder.id); }}>⋯</button>
          ${open ? html`
            <div popover="auto" class="action-menu-panel ui-menu ui-nav-row-menu ui-popup-panel" id=${folderMenuId(node.folder.id)} @click=${(event: MouseEvent) => { event.stopPropagation(); }}>
              <button class="ui-button ui-menu-item" ?disabled=${!this.canStart} @click=${() => { this.closeMenus(); this.onStart?.(node.folder.id); }}>${messages.t("newSessionInside")}</button>
              <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.createFolder(node.folder.id); }}>${messages.t("newSubfolder")}</button>
              <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.renameFolder(node.folder); }}>${messages.t("renameFolder")}</button>
              <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); this.moveFolderTarget = node.folder; }}>${messages.t("moveFolder")}</button>
              <button class="danger ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.deleteFolder(node.folder); }}>${messages.t("deleteFolder")}</button>
            </div>
          ` : null}
        </div>
      </div>
      ${expanded ? node.children.map((child) => child.kind === "folder" ? this.renderFolder(child) : this.renderSession(child)) : null}
    `;
  }

  private renderUngrouped(nodes: readonly SessionNode[]): TemplateResult {
    const open = this.openMenuFolderId === "ungrouped";
    const expanded = !collapsedFolders.has("ungrouped");
    return html`
      <div
        class=${`folder-row ungrouped-row action-row ui-nav-row ${this.dropFolderId === null ? "drop-target" : ""}`}
        part="row folder-row"
        style="--depth:0"
        data-folder-id="ungrouped"
        data-expanded=${String(expanded)}
        tabindex="0"
        @dragover=${(event: DragEvent) => { this.dragOver(event, null); }}
        @drop=${(event: DragEvent) => { void this.drop(event, null); }}
        @click=${(event: MouseEvent) => { activateSelectableRow(event, () => { this.toggleFolder("ungrouped"); }); }}
      >
        <div class="action-main folder-main" part="main folder-main">
          <span class="disclosure ui-disclosure-indicator" part="disclosure" aria-hidden="true" aria-expanded=${String(expanded)}></span>
          <svg class="folder-icon" part="folder-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path></svg>
          <span class="folder-name ui-nav-row-label" part="label">${messages.t("ungrouped")}</span>
          <small class="folder-count" part="count">${messages.t("folderCount", { count: countNested(nodes) })}</small>
        </div>
        <div class="action-menu">
          <button class="ui-button ui-button--icon action-menu-toggle" title=${messages.t("folderMenu")} @click=${(event: MouseEvent) => { event.stopPropagation(); this.toggleFolderMenu("ungrouped"); }}>⋯</button>
          ${open ? html`
            <div popover="auto" class="action-menu-panel ui-menu ui-nav-row-menu ui-popup-panel" @click=${(event: MouseEvent) => { event.stopPropagation(); }}>
              <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.createFolder(null); }}>${messages.t("newFolder")}</button>
            </div>
          ` : null}
        </div>
      </div>
      ${expanded ? nodes.map((node) => this.renderSession(node)) : null}
    `;
  }

  private renderArchived(nodes: readonly SessionNode[]): TemplateResult | undefined {
    if (nodes.length === 0) return undefined;
    return html`
      <div class="folder-row archived-row action-row ui-nav-row" part="row folder-row" style="--depth:0" data-folder-id="archived" tabindex="0"
        @click=${(event: MouseEvent) => { activateSelectableRow(event, () => { this.archivedExpanded = !this.archivedExpanded; }); }}
      >
        <div class="action-main folder-main" part="main folder-main">
          <span class="disclosure ui-disclosure-indicator" part="disclosure" aria-hidden="true" aria-expanded=${String(this.archivedExpanded)}></span>
          <svg class="folder-icon" part="folder-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path></svg>
          <span class="folder-name ui-nav-row-label" part="label">${messages.t("archived")}</span>
          <small class="folder-count" part="count">${messages.t("folderCount", { count: nodes.length })}</small>
        </div>
      </div>
      ${this.archivedExpanded ? nodes.map((node) => this.renderSession(node)) : null}
    `;
  }

  /** One vertical guide per ancestor level; contiguous rows form a tree rail. */
  private renderGuides(depth: number): TemplateResult[] {
    return Array.from({ length: depth }, (_, level) => html`<span class="tree-guide" style=${`--guide-level:${String(level)}`} aria-hidden="true"></span>`);
  }

  private renderSession(node: SessionNode): TemplateResult {
    const { session } = node;
    const depth = node.depth;
    const status = this.statuses[session.id];
    const activity = this.activities[session.id];
    const indicatorKind = treeRowActivityKind(session, status, activity, this.sending[session.id] === true, this.sessionFlags);
    const unread = treeRowUnread(session, this.unreadSessionIds);
    const working = treeRowIsWorking(session, status, activity, this.sessionFlags);
    const pinned = this.tree?.sessionIds.includes(session.id) === true;
    const labelItems = this.sessionLabelItems(session);
    const hasChildren = node.children.length > 0;
    const expanded = !collapsedSessions.has(session.id);
    const open = this.openMenuSessionId === session.id;
    return html`
      <div
        class=${`session-row action-row ui-nav-row ${this.selectedSession?.id === session.id ? "selected" : ""} ${session.archived === true ? "archived" : ""} ${unread ? "unread" : ""} ${pinned ? "pinned" : ""} ${this.dropFolderId === node.folderId ? "drop-target" : ""}`}
        style=${`--depth:${String(depth)}`}
        part="row session-row"
        data-session-id=${session.id}
        data-depth=${depth}
        data-current=${this.selectedSession?.id === session.id}
        data-activity=${indicatorKind ?? "idle"}
        data-busy=${String(working)}
        data-unread=${String(unread)}
        data-archived=${session.archived === true}
        aria-current=${this.selectedSession?.id === session.id ? "true" : nothing}
        draggable="true"
        tabindex="0"
        title=${session.path}
        @dragstart=${(event: DragEvent) => { this.startDrag(event, { kind: "session", id: session.id }); }}
        @dragend=${() => { this.clearDrag(); }}
        @dragover=${(event: DragEvent) => { this.dragOver(event, node.folderId); }}
        @dragleave=${() => { if (this.dropFolderId === node.folderId) this.dropFolderId = undefined; }}
        @drop=${(event: DragEvent) => { void this.drop(event, node.folderId); }}
        @click=${(event: MouseEvent) => { activateSelectableRow(event, () => { void this.onSelect?.(session); }); }}
        @keydown=${(event: KeyboardEvent) => { handleSelectableRowKeyboard(event, {
          activate: () => { void this.onSelect?.(session); },
          previousSection: this.onFocusPreviousSection === undefined ? undefined : () => { void this.onFocusPreviousSection?.(); },
          nextSection: this.onFocusNextSection === undefined ? undefined : () => { void this.onFocusNextSection?.(); },
          cancel: this.onCancelKeyboardNavigation === undefined ? undefined : () => { void this.onCancelKeyboardNavigation?.(); },
        }); }}
        @focusin=${(event: FocusEvent) => { this.focusedRow = event.target instanceof HTMLElement ? event.target : undefined; }}
        @focusout=${() => { this.focusedRow = undefined; }}
      >
        ${this.renderGuides(depth)}
        <div class="action-main ui-nav-row-main" part="main">
          <span class="action-name-line">
            ${hasChildren ? html`<button class="session-disclosure ui-disclosure-indicator" part="disclosure" aria-expanded=${String(expanded)} aria-label=${messages.t("subsessions", { count: node.children.length })} title=${messages.t("subsessions", { count: node.children.length })} @click=${(event: MouseEvent) => { event.stopPropagation(); this.toggleSession(session.id); }}></button>` : null}
            <span class="action-name ui-nav-row-label" dir="auto" title=${sessionLabel(session)} part="label">${node.hasMissingParent ? html`<span class="row-marker orphan-marker" part="marker" title=${messages.t("missingParentTitle")} aria-label=${messages.t("missingParent")}>↳</span>` : node.parentElsewhere ? html`<span class="row-marker orphan-marker" part="marker" title=${messages.t("parentElsewhereTitle")} aria-label=${messages.t("parentElsewhere")}>↳</span>` : node.sessionDepth > 0 ? html`<span class="row-marker" part="marker">↳</span>` : null}${pinned ? html`<span class="pin-mark" part="marker" title=${messages.t("pin")}>★</span>` : null}${sessionLabel(session)}</span>
          </span>
          <small class="session-secondary ui-nav-row-meta" part="meta">
            <span class="session-meta">${indicatorKind === "intervention-required" ? html`${interventionRequiredLabel()} · ` : null}${messages.t("sessionMeta", { state: this.sessionMetaState(session, status, activity), count: session.messageCount })}</span>
            ${hasChildren ? html`<span class="session-label-separator" aria-hidden="true">·</span><span class="session-subsessions">${messages.t("subsessionCount", { count: node.children.length })}</span>` : null}
            ${labelItems.length === 0 ? null : html`<span class="session-label-separator" aria-hidden="true">·</span><span class="session-labels">${renderSessionLabelItems(labelItems)}</span>`}
          </small>
          ${renderActionActivityIndicator(indicatorKind, indicatorKind === "sending" ? messages.t("sending") : messages.t("active"), unread ? messages.t("unreadActivity") : undefined)}
        </div>
        <div class="action-menu">
          <button class="ui-button ui-button--icon action-menu-toggle" aria-expanded=${String(open)} aria-controls=${sessionMenuId(session.id)} title=${messages.t("actions")} @click=${(event: MouseEvent) => { event.stopPropagation(); this.toggleSessionMenu(session.id); }}>⋯</button>
        </div>
      </div>
      ${hasChildren && expanded ? node.children.map((child) => this.renderSession(child)) : null}
    `;
  }

  private renderOpenSessionMenu(): TemplateResult | undefined {
    if (this.openMenuSessionId === undefined || this.tree === undefined) return undefined;
    const session = this.tree.sessions.find((candidate) => candidate.id === this.openMenuSessionId);
    if (session === undefined) return undefined;
    const status = this.statuses[session.id];
    const working = treeRowIsWorking(session, status, this.activities[session.id], this.sessionFlags);
    const pinned = this.tree.sessionIds.includes(session.id);
    const pinIndex = this.tree.sessionIds.indexOf(session.id);
    return html`
      <div popover="auto" class="action-menu-panel ui-menu ui-nav-row-menu ui-popup-panel" data-ui-context="session-actions" id=${sessionMenuId(session.id)}>
        ${session.archived !== true && session.parentSessionPath === undefined ? (pinned
          ? html`
              <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.onUnpin?.(session); }}>${messages.t("unpin")}</button>
              <button class="ui-button ui-menu-item" data-pin-move ?disabled=${pinIndex <= 0} @click=${() => { this.closeMenus(); void this.onMovePin?.(session, -1); }}>${messages.t("moveUp")}</button>
              <button class="ui-button ui-menu-item" data-pin-move ?disabled=${pinIndex < 0 || pinIndex >= this.tree.sessionIds.length - 1} @click=${() => { this.closeMenus(); void this.onMovePin?.(session, 1); }}>${messages.t("moveDown")}</button>
            `
          : html`<button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.onPin?.(session); }}>${messages.t("pin")}</button>`) : null}
        ${session.archived === true
          ? html`
              <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.onRestore?.(session); }}>${messages.t("restore")}</button>
              <button class="danger ui-button ui-menu-item" @click=${() => { this.closeMenus(); this.confirmDeleteArchived(session); }}>${messages.t("deleteArchived")}</button>
            `
          : isTransientNewSessionInfo(session, status)
            ? html`
                ${this.onRename === undefined ? null : html`<button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); this.onRename?.(session); }}>${messages.t("renameSession")}</button>`}
                <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); this.moveTarget = session; }}>${messages.t("moveToFolder")}</button>
                <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.onDelete?.(session); }}>${messages.t("deleteTransient")}</button>
              `
            : html`
                ${this.onRename === undefined ? null : html`<button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); this.onRename?.(session); }}>${messages.t("renameSession")}</button>`}
                <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.onMoveProject?.(session); }}>${messages.t("moveToProject")}</button>
                <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); this.moveTarget = session; }}>${messages.t("moveToFolder")}</button>
                ${session.parentSessionPath !== undefined && this.tree.placements[session.id] !== undefined
                  ? html`<button class="ui-button ui-menu-item" title=${messages.t("followParentTitle")} @click=${() => { this.closeMenus(); void this.setPlacement(session.id, []); }}>${messages.t("followParent")}</button>`
                  : null}
                ${treeRowUnread(session, this.unreadSessionIds)
                  ? html`<button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.onMarkRead?.(session); }}>${messages.t("markAsRead")}</button>`
                  : session.agentSubsession === true ? null : html`<button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.onMarkUnread?.(session); }}>${messages.t("markAsUnread")}</button>`}
                ${isArchivableSessionInfo(session, status) ? html`
                  <button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.onArchive?.(session); }}>${messages.t("archive")}</button>
                  ${this.descendantCount(session) > 0 ? html`<button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); this.confirmArchiveWithDescendants(session); }}>${messages.t("archiveDescendants", { count: this.descendantCount(session) })}</button>` : null}
                ` : null}
                ${session.parentSessionPath === undefined ? null : html`<button class="ui-button ui-menu-item" @click=${() => { this.closeMenus(); void this.onDetachParent?.(session); }}>${messages.t("detach")}</button>`}
                ${isArchivableSessionInfo(session, status) ? html`<button class="ui-button ui-menu-item" title=${working ? messages.t("stopBeforeReload") : messages.t("reloadTitle")} ?disabled=${working} @click=${() => { this.closeMenus(); void this.onReload?.(session); }}>${messages.t("reload")}</button>` : null}
              `}
        ${renderCopyIdAction("session", session.id, this.detailCopy)}
      </div>
    `;
  }

  private renderMoveFolderDialog(): TemplateResult | undefined {
    const target = this.moveFolderTarget;
    if (target === undefined || this.tree === undefined) return undefined;
    // A folder cannot become its own descendant; the daemon refuses it too.
    const destinations = flattenFolders(this.tree.folders).filter(({ folder }) => folder.id !== target.id && !isFolderDescendant(this.tree?.folders ?? [], folder.id, target.id));
    return html`
      <modal-surface .onClose=${() => { this.moveFolderTarget = undefined; }} .busy=${this.busy} .label=${messages.t("moveFolderTitle", { name: target.name })}>
        <header class="ui-dialog-header">
          <strong class="ui-dialog-title">${messages.t("moveFolderTitle", { name: target.name })}</strong>
          <button class="ui-button ui-button--icon" type="button" ?disabled=${this.busy} @click=${() => { this.moveFolderTarget = undefined; }} aria-label=${messages.t("close")}>×</button>
        </header>
        <div class="ui-dialog-body">
          <small class="hint">${messages.t("moveFolderLead")}</small>
          <div class="ui-selection-list">
            <button class="ui-button ui-selection-option" type="button" ?disabled=${this.busy || target.parentId === null} @click=${() => { void this.moveFolder(target, null); }}>
              <span>${messages.t("topLevel")}</span>
            </button>
            ${destinations.map(({ folder, depth }) => html`
              <button class="ui-button ui-selection-option ${depth > 0 ? "nested" : ""}" type="button" style=${`--folder-depth:${String(depth)}`} ?disabled=${this.busy || target.parentId === folder.id} @click=${() => { void this.moveFolder(target, folder.id); }}>
                <span dir="auto">${folder.name}</span>
              </button>
            `)}
          </div>
          ${this.error === "" ? null : html`<div class="form-error ui-form-error" role="alert">${this.error}</div>`}
        </div>
        <footer class="ui-dialog-footer">
          <button class="ui-button" type="button" ?disabled=${this.busy} @click=${() => { this.moveFolderTarget = undefined; }}>${messages.t("close")}</button>
        </footer>
      </modal-surface>
    `;
  }

  private async moveFolder(folder: SessionFolder, parentId: string | null): Promise<void> {
    const moved = await this.writeFolders([{ type: "move", id: folder.id, parentId }]);
    if (!moved) return;
    this.moveFolderTarget = undefined;
    if (parentId !== null) collapsedFolders.delete(parentId);
  }

  private renderMoveDialog(): TemplateResult | undefined {
    if (this.moveTarget === undefined || this.tree === undefined) return undefined;
    const target = this.moveTarget;
    const hasParent = target.parentSessionPath !== undefined;
    const currentFolder = resolveSessionFolders({
      sessions: this.tree.sessions,
      folders: this.tree.folders,
      placements: this.tree.placements,
      filter: this.filter,
      currentProjectId: this.currentProjectId,
      currentWorkspaceId: this.currentWorkspaceId,
    }).get(target.id) ?? null;
    const folders = flattenFolders(this.tree.folders);
    return html`
      <modal-surface .onClose=${() => { this.moveTarget = undefined; }} .busy=${this.busy} .label=${messages.t("moveToFolderTitle")}>
        <header class="ui-dialog-header">
          <strong class="ui-dialog-title">${messages.t("moveToFolderTitle")}</strong>
          <button class="ui-button ui-button--icon" type="button" ?disabled=${this.busy} @click=${() => { this.moveTarget = undefined; }} aria-label=${messages.t("close")}>×</button>
        </header>
        <div class="ui-dialog-body">
          <small class="hint">${hasParent ? messages.t("moveToFolderParentLead") : messages.t("moveToFolderLead")}</small>
          <div class="ui-selection-list">
            <button class="ui-button ui-selection-option" type="button" ?disabled=${this.busy || currentFolder === null} @click=${() => { void this.moveSession(target, null); }}>
              <span>${hasParent ? messages.t("followParent") : messages.t("ungroupedTarget")}</span>
            </button>
            ${folders.map(({ folder, depth }) => html`
              <button class="ui-button ui-selection-option ${depth > 0 ? "nested" : ""}" type="button" style=${`--folder-depth:${String(depth)}`} ?disabled=${this.busy || currentFolder === folder.id} @click=${() => { void this.moveSession(target, folder.id); }}>
                <span dir="auto">${folder.name}</span>
              </button>
            `)}
          </div>
          ${this.error === "" ? null : html`<div class="form-error ui-form-error" role="alert">${this.error}</div>`}
        </div>
        <footer class="ui-dialog-footer">
          <button class="ui-button" type="button" ?disabled=${this.busy} @click=${() => { this.moveTarget = undefined; }}>${messages.t("close")}</button>
        </footer>
      </modal-surface>
    `;
  }

  private focusedRow: HTMLElement | undefined;

  private setFilter(filter: "current" | "all"): void {
    this.filter = filter;
  }

  private toggleFolder(id: string): void {
    if (collapsedFolders.has(id)) collapsedFolders.delete(id);
    else collapsedFolders.add(id);
    this.expansionRevision += 1;
  }

  private toggleSession(id: string): void {
    if (collapsedSessions.has(id)) collapsedSessions.delete(id);
    else collapsedSessions.add(id);
    this.expansionRevision += 1;
  }

  private toggleSessionMenu(id: string): void {
    this.openMenuFolderId = undefined;
    this.openMenuSessionId = this.openMenuSessionId === id ? undefined : id;
  }

  private toggleFolderMenu(id: string): void {
    this.openMenuSessionId = undefined;
    this.openMenuFolderId = this.openMenuFolderId === id ? undefined : id;
  }

  private closeMenus(): void {
    this.openMenuSessionId = undefined;
    this.openMenuFolderId = undefined;
    void this.updateComplete.then(() => { this.focusedRow?.focus({ preventScroll: true }); });
  }

  private async run(operation: () => Promise<void> | undefined): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    this.error = "";
    try {
      await operation();
      return true;
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      this.busy = false;
    }
  }

  private async writeFolders(operations: readonly FolderOperation[]): Promise<boolean> {
    return this.run(async () => {
      if (this.onWriteFolders === undefined) throw new Error("Folder editing is unavailable");
      await this.onWriteFolders(operations);
    });
  }

  private async setPlacement(sessionId: string, folderIds: readonly string[]): Promise<boolean> {
    return this.run(async () => {
      if (this.onSetPlacement === undefined) throw new Error("Session placement is unavailable");
      await this.onSetPlacement(sessionId, folderIds);
    });
  }

  private async createFolder(parentId: string | null): Promise<void> {
    const name = window.prompt(messages.t("folderNamePrompt"));
    if (name === null || name.trim() === "") return;
    await this.writeFolders([{ type: "create", parentId, name: name.trim() }]);
    if (parentId !== null) {
      collapsedFolders.delete(parentId);
      this.expansionRevision += 1;
    }
  }

  private async renameFolder(folder: SessionFolder): Promise<void> {
    const name = window.prompt(messages.t("folderNamePrompt"), folder.name);
    if (name === null || name.trim() === "" || name.trim() === folder.name) return;
    await this.writeFolders([{ type: "rename", id: folder.id, name: name.trim() }]);
  }

  private async deleteFolder(folder: SessionFolder): Promise<void> {
    if (!window.confirm(messages.t("deleteFolderConfirm", { name: folder.name }))) return;
    await this.writeFolders([{ type: "delete", id: folder.id }]);
  }

  private async moveSession(session: NavigationTreeSession, folderId: string | null): Promise<void> {
    const moved = await this.setPlacement(session.id, folderId === null ? [] : [folderId]);
    if (moved) this.moveTarget = undefined;
  }

  private startDrag(event: DragEvent, drag: { kind: "session" | "folder"; id: string }): void {
    this.drag = drag;
    event.dataTransfer?.setData("text/plain", `${drag.kind}:${drag.id}`);
    if (event.dataTransfer !== null) event.dataTransfer.effectAllowed = "move";
  }

  private dragOver(event: DragEvent, folderId: string | null): void {
    if (this.drag === undefined) return;
    if (this.drag.kind === "folder" && folderId !== null && (this.drag.id === folderId || isFolderDescendant(this.tree?.folders ?? [], folderId, this.drag.id))) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "move";
    this.dropFolderId = folderId;
  }

  private dragOverRoot(event: DragEvent): void {
    if (this.drag === undefined || this.dropFolderId !== undefined) return;
    event.preventDefault();
    this.dropFolderId = null;
  }

  private clearDrag(): void {
    this.drag = undefined;
    this.dropFolderId = undefined;
  }

  private async drop(event: DragEvent, folderId: string | null): Promise<void> {
    if (this.drag === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const drag = this.drag;
    this.clearDrag();
    if (drag.kind === "folder") {
      if (folderId === drag.id) return;
      if (folderId !== null && isFolderDescendant(this.tree?.folders ?? [], folderId, drag.id)) return;
      await this.writeFolders([{ type: "move", id: drag.id, parentId: folderId }]);
      if (folderId !== null) collapsedFolders.delete(folderId);
      return;
    }
    const current = this.tree?.placements[drag.id]?.[0] ?? null;
    if (current === folderId) return;
    await this.setPlacement(drag.id, folderId === null ? [] : [folderId]);
  }

  private descendantCount(session: NavigationTreeSession): number {
    if (this.tree === undefined) return 0;
    const sessions = this.tree.sessions;
    const byPath = new Map(sessions.filter((candidate) => candidate.path !== "").map((candidate) => [candidate.path, candidate]));
    const countFor = (candidate: NavigationTreeSession, seen: Set<string>): number => {
      if (seen.has(candidate.id)) return 0;
      const nextSeen = new Set(seen).add(candidate.id);
      return sessions.filter((child) => child.archived !== true && child.parentSessionPath === candidate.path && child.id !== candidate.id)
        .reduce((total, child) => total + 1 + countFor(child, nextSeen), 0);
    };
    void byPath;
    return countFor(session, new Set());
  }

  private confirmArchiveWithDescendants(session: NavigationTreeSession): void {
    const count = this.descendantCount(session);
    if (count === 0 || window.confirm(messages.t("confirmArchive", { label: sessionLabel(session), count }))) void this.onArchiveWithDescendants?.(session);
  }

  private confirmDeleteArchived(session: NavigationTreeSession): void {
    if (window.confirm(messages.t("confirmDelete", { label: sessionLabel(session) }))) void this.onDeleteArchived?.(session);
  }

  private sessionMetaState(session: NavigationTreeSession, status: SessionStatus | undefined, activity: SessionActivity | undefined): string {
    if (isTransientNewSessionInfo(session, status)) {
      if (activity?.phase === "active") return "creating";
      if (activity?.phase === "error") return "error";
      return "new";
    }
    return session.archived === true ? "archived" : "other";
  }

  private unreadCount(): number {
    if (this.tree === undefined) return 0;
    return this.tree.sessions.filter((session) => session.archived !== true
      && treeRowUnread(session, this.unreadSessionIds)
      && (this.filter === "all" || this.sessionIsCurrent(session))).length;
  }

  private sessionIsCurrent(session: NavigationTreeSession): boolean {
    if (this.currentProjectId === undefined) return session.projectId === undefined;
    return session.projectId === this.currentProjectId && (this.currentWorkspaceId === undefined || session.workspaceId === this.currentWorkspaceId);
  }

  /** Expand every folder and subsession ancestor so the selected row is reachable. */
  private revealSelected(): void {
    const selected = this.selectedSession;
    if (selected === undefined || this.tree === undefined) return;
    let changed = false;
    // The rendered folder can be inherited from an ancestor, so take it from
    // the same projection the tree uses rather than from the placement map.
    const model = this.model();
    const node = model === undefined ? undefined : [
      ...flattenSessionNodes(model.folders),
      ...flattenSessionNodes(model.ungrouped),
      ...flattenSessionNodes(model.archived),
    ].find((candidate) => candidate.session.id === selected.id);
    let folderId = node === undefined
      ? this.tree.placements[selected.id]?.[0]
      : node.folderId ?? undefined;
    const seen = new Set<string>();
    while (folderId !== undefined && !seen.has(folderId)) {
      seen.add(folderId);
      if (collapsedFolders.has(folderId)) {
        collapsedFolders.delete(folderId);
        changed = true;
      }
      folderId = this.tree.folders.find((folder) => folder.id === folderId)?.parentId ?? undefined;
    }
    // A selected row nested under a subsession parent needs that parent open too.
    const byPath = new Map(this.tree.sessions.filter((session) => session.path !== "").map((session) => [session.path, session]));
    let parentPath = selected.parentSessionPath;
    const seenPaths = new Set<string>();
    while (parentPath !== undefined && !seenPaths.has(parentPath)) {
      seenPaths.add(parentPath);
      const parent = byPath.get(parentPath);
      if (parent === undefined) break;
      if (collapsedSessions.delete(parent.id)) changed = true;
      parentPath = parent.parentSessionPath;
    }
    if (selected.archived === true && !this.archivedExpanded) {
      this.archivedExpanded = true;
      changed = true;
    }
    if (changed) this.expansionRevision += 1;
    void this.updateComplete.then(() => { this.scrollSelectedIntoView(); });
  }

  private scrollSelectedIntoView(): void {
    this.renderRoot.querySelector<HTMLElement>(".session-row.selected")?.scrollIntoView({ block: "nearest" });
  }

  static override styles = [uiTranscriptStyles, listStyles, sidebarListStyles, uiSelectionStyles, css`
    /* listStyles owns :host, section and .list-body sizing; only overrides belong here. */
    /*
     * The theme's uiDialogStyles sets :host to a fixed full-screen dialog, so a
     * list component that renders dialogs must carry the content rules itself.
     * Copying them keeps the modal surface's chrome without turning the whole
     * tree into a fixed overlay.
     */
    :host { --ui-dialog-top: min(12dvh, 90px); --ui-dialog-bottom: max(16px, env(safe-area-inset-bottom)); }
    modal-surface {
      --modal-surface-place-items: start center;
      --modal-surface-backdrop-padding: var(--ui-dialog-top) 16px var(--ui-dialog-bottom);
      --modal-surface-width: min(var(--ui-dialog-width, 720px), calc(100vw - 32px));
      --modal-surface-max-height: min(var(--ui-dialog-max-height, 640px), calc(100dvh - var(--ui-dialog-top) - var(--ui-dialog-bottom)));
    }
    .ui-dialog-header { flex: 0 0 auto; display: flex; align-items: stretch; min-width: 0; min-height: 44px; border-bottom: 1px solid var(--pi-border-muted); }
    .ui-dialog-title { box-sizing: border-box; flex: 1 1 auto; min-width: 0; align-self: center; margin: 0; padding: 12px 16px; font-size: 14px; line-height: 20px; font-weight: 600; overflow-wrap: anywhere; }
    .ui-dialog-header > .ui-button { flex: 0 0 auto; border-inline-start: 1px solid var(--pi-border-muted); }
    .ui-dialog-body { box-sizing: border-box; flex: 1 1 auto; min-width: 0; min-height: 0; overflow: auto; padding: 16px; }
    .ui-dialog-footer { flex: 0 0 auto; display: flex; align-items: stretch; justify-content: flex-end; gap: 0; border-top: 1px solid var(--pi-border-muted); }
    .ui-dialog-footer > .ui-button + .ui-button { border-inline-start: 1px solid var(--pi-border-muted); }
    .selection-toolbar { display: none; }
    .tree-body { isolation: isolate; }
    /* Programmatic reveal (a selected/new row) is a scrollIntoView with default
       behavior, which uses this. Reduced-motion users get the instant jump. */
    @media (prefers-reduced-motion: no-preference) { .tree-body { scroll-behavior: smooth; } }

    /*
     * Theme levers. Structural knobs are custom properties so a house theme
     * can flatten the list, add folder icons or change density without
     * reaching into this shadow root; the theme's own .action-row rules still
     * own colour and hover. Parts are exposed for the rest.
     */
    :host {
      --session-tree-indent: 12px;
      --session-tree-folder-gutter: 8px;
      /* A depth-1 session label lines up with the depth-2 guide line. */
      --session-tree-session-gutter: 24px;
      --session-tree-row-padding-block: 10px;
      --session-tree-folder-padding-block: 8px;
      --session-tree-row-radius: 0;
      --session-tree-row-surface: transparent;
      --session-tree-folder-surface: transparent;
      --session-tree-folder-icon: none;
    }
    .action-row { position: relative; }
    /* Folder rows start at the base gutter; a session sits one indent step in
       and beyond its folder's disclosure, so the hierarchy is visible even
       when both rows share a background. */
    .folder-row .action-main { padding-inline-start: calc(var(--session-tree-folder-gutter, 8px) + var(--depth, 0) * var(--session-tree-indent, 12px)); }
    .session-row .action-main { padding-inline-start: calc(var(--session-tree-session-gutter, 24px) + (var(--depth, 1) - 1) * var(--session-tree-indent, 12px)); }
    /* The activity mark rides the parent rail, one node per active row. */
    .action-activity { inset-inline-start: calc(var(--session-tree-session-gutter, 24px) + (var(--depth, 1) - 1) * var(--session-tree-indent, 12px) - 17px); }
    .session-row .action-main { padding-block: var(--session-tree-row-padding-block); border-radius: var(--session-tree-row-radius); background: var(--session-tree-row-surface); }
    .folder-row .action-main { display: flex; align-items: center; gap: 4px; min-width: 0; padding-block: var(--session-tree-folder-padding-block); border-radius: var(--session-tree-row-radius); background: var(--session-tree-folder-surface); font-weight: 600; }
    .folder-row, .session-row { position: relative; }
    .tree-guide { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--pi-border-muted); inset-inline-start: calc(var(--session-tree-folder-gutter, 8px) + var(--guide-level, 0) * var(--session-tree-indent, 12px) + 4px); pointer-events: none; }
    .folder-row:focus-visible, .session-row:focus-visible { outline: 2px solid var(--pi-accent); outline-offset: -2px; }
    .folder-row.drop-target, .session-row.drop-target { box-shadow: inset 0 0 0 2px var(--pi-accent); border-radius: 4px; }
    .folder-icon { display: var(--session-tree-folder-icon, none); flex: 0 0 auto; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
    .folder-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .folder-count { flex: 0 0 auto; color: var(--pi-muted); font-size: 11px; font-weight: 400; }
    .disclosure { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; color: var(--pi-muted); }
    .ungrouped-row, .archived-row { border-top: 1px solid var(--pi-border); }
    .tree-filter { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; color: var(--pi-muted); font-size: 12px; white-space: nowrap; cursor: pointer; }
    .tree-filter span { font-weight: 400; text-transform: none; }
    .tree-filter input { margin: 0; accent-color: var(--pi-accent); }
    /* The checkbox is not a .ui-button, so the toolbar's automatic separator skips it. */
    .tree-filter + .cleanup-entry { border-inline-start: 1px solid var(--pi-border-muted); }
    @container navigation-panel (max-width: 320px) {
      .cleanup-entry { padding-inline: 5px; }
    }
    .action-menu { position: relative; display: flex; }
    .session-row.archived { opacity: .75; }
    .session-row.unread .action-name { color: var(--pi-text-bright); font-weight: 650; }
    .action-name { display: block; max-height: none; line-height: normal; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
    .action-name-line { min-width: 0; display: flex; align-items: flex-start; gap: 6px; }
    .action-name-line .action-name { flex: 1 1 auto; min-width: 0; }
    .session-secondary { display: flex; align-items: baseline; gap: 5px; min-width: 0; margin-top: 3px; }
    .session-meta, .session-label-separator, .session-subsessions { flex: 0 0 auto; }
    .session-subsessions { color: var(--pi-muted); }
    .session-labels { min-width: 0; display: inline-flex; align-items: baseline; gap: 5px; max-width: 100%; overflow: hidden; white-space: nowrap; }
    .session-label-item, .session-label-render { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    a.session-label-item { color: var(--pi-accent); text-decoration: none; }
    .row-marker { margin-inline-end: 5px; color: var(--pi-muted); }
    .pin-mark { margin-inline-end: 5px; color: var(--pi-accent); }
    .orphan-marker { opacity: .65; }
    /* The subsession disclosure is a session-row control, not a folder chevron. */
    .session-disclosure { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; margin-top: -1px; padding: 0; border: 0; border-radius: 3px; background: none; color: var(--pi-accent); line-height: 1; cursor: pointer; }
    .session-disclosure:hover { background: var(--pi-surface-hover, rgba(127, 127, 127, .16)); }
    .session-disclosure:focus-visible { outline: 2px solid var(--pi-accent); outline-offset: 1px; }
    .tree-starting, .tree-error { padding: 6px 10px; color: var(--pi-muted); font-size: 12px; }
    .tree-error { color: var(--pi-danger, #c0392b); }
    .list-status { padding: 8px 10px; color: var(--pi-muted); }
    .ui-selection-option { display: block; width: 100%; text-align: start; }
    /* Match the move-session dialog: nested rows are inset with a guide rule,
       rather than the label merely shifting inside a full-width row. */
    .ui-selection-option.nested {
      margin-inline-start: calc(var(--folder-depth, 1) * 18px);
      width: calc(100% - var(--folder-depth, 1) * 18px);
      border-inline-start: 2px solid var(--pi-border);
      padding-inline-start: 12px;
    }
    .hint { color: var(--pi-muted); }
    .form-error { color: var(--pi-danger, #c0392b); }
    .ui-dialog-body { max-height: 60vh; overflow: auto; }
  `];
}
