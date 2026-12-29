import { LocalizationController, localization } from "../localization/browser";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, css, html, nothing, svg, type PropertyValues, type TemplateResult } from "lit";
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
import { activateSelectableRow, focusSelectedOrFirstSelectableRow, handleSelectableRowKeyboard, isFromInteractiveElement } from "./selectableRow";
import { uiTranscriptStyles } from "./ui/transcriptStyles";
import { listStyles } from "./shared";
import { sidebarListStyles } from "./sidebarListStyles";
import { uiSelectionStyles } from "./ui/dialogStyles";
import type { FolderNode, SessionNode, SessionTreeModel } from "./folderTreeModel";
import { buildSessionTree, countNested, flattenFolders, flattenSessionNodes, isFolderDescendant, resolveSessionFolders, sessionMatchesFilter, shortSessionAge, treeRowActivityKind, treeRowIsWorking, treeRowUnread } from "./folderTreeModel";
import "./ModalSurface";
import definitions from "./folderTree.messages";

export const folderTreeMessages = localization.registerMessages("core.folderTree", definitions);
const messages = folderTreeMessages;

type SessionRowDensity = "roomy" | "compact";

interface AttentionCounts {
  unread: number;
  needsAttention: number;
  busy: number;
}

const PREFERENCES_STORAGE_KEY = "pi-web-session-tree-preferences:v1";

/** Collapsed rows, density and group state survive a reload through localStorage. Both groups start open. */
const collapsedFolders = new Set<string>();
const collapsedSessions = new Set<string>();
let savedDensity: SessionRowDensity = "roomy";
let attentionCollapsedPreference = false;

function preferenceStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function storedIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function loadTreePreferences(): void {
  const storage = preferenceStorage();
  if (storage === undefined) return;
  let parsed: unknown;
  try {
    const raw = storage.getItem(PREFERENCES_STORAGE_KEY);
    if (raw === null) return;
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (parsed === null || typeof parsed !== "object") return;
  const record = parsed as Record<string, unknown>;
  for (const id of storedIds(record["collapsedFolders"])) collapsedFolders.add(id);
  for (const id of storedIds(record["collapsedSessions"])) collapsedSessions.add(id);
  if (record["density"] === "compact" || record["density"] === "roomy") savedDensity = record["density"];
  attentionCollapsedPreference = record["attentionCollapsed"] === true;
}

function saveTreePreferences(): void {
  const storage = preferenceStorage();
  if (storage === undefined) return;
  try {
    storage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify({
      collapsedFolders: [...collapsedFolders],
      collapsedSessions: [...collapsedSessions],
      density: savedDensity,
      attentionCollapsed: attentionCollapsedPreference,
    }));
  } catch {
    // Preferences are view state; storage being unavailable or full must not break the tree.
  }
}

loadTreePreferences();

function renderTreeIcon(paths: TemplateResult): TemplateResult {
  return svg`<svg class="tree-icon" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

function renderBroomIcon(): TemplateResult {
  return renderTreeIcon(svg`<path d="M12 2.5v6"></path><path d="M8.5 8.5h7"></path><path d="M9 8.5 7 14l-3 7c2.5-.8 5-1 8-1s5.5.2 8 1l-3-7-2-5.5z"></path><path d="M12 11.5v8.5"></path><path d="M9.5 13l-1.5 6.5"></path><path d="M14.5 13l1.5 6.5"></path>`);
}

function renderDensityIcon(compact: boolean): TemplateResult {
  return compact
    ? renderTreeIcon(svg`<path d="M4 5h16"></path><path d="M4 9.7h16"></path><path d="M4 14.3h16"></path><path d="M4 19h16"></path>`)
    : renderTreeIcon(svg`<path d="M4 5h16"></path><path d="M4 8.6h9"></path><path d="M4 13.4h16"></path><path d="M4 17h9"></path>`);
}

function renderExpandAllIcon(): TemplateResult {
  return renderTreeIcon(svg`<path d="M7 11l5-5 5 5"></path><path d="M7 13l5 5 5-5"></path>`);
}

function renderCollapseAllIcon(): TemplateResult {
  return renderTreeIcon(svg`<path d="M7 6l5 5 5-5"></path><path d="M7 18l5-5 5 5"></path>`);
}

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
    new LocalizationController(this, localization, () => { this.lastActiveCache.clear(); });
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
  private readonly lastActiveCache = new Map<string, { modified: string; minute: number; label: string; title: string }>();
  @state() private filter: "current" | "all" = "all";
  @state() private query = "";
  @state() private density: SessionRowDensity = savedDensity;
  @state() private attentionExpanded = !attentionCollapsedPreference;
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
      query: this.query,
    });
  }

  override render(): TemplateResult {
    const model = this.model();
    const queryActive = this.query.trim() !== "";
    const attention = this.attentionSessions();
    const folderAttention = model === undefined ? new Map<string, AttentionCounts>() : this.folderAttentionCounts(model);
    const ungroupedAttention = model === undefined ? { unread: 0, needsAttention: 0, busy: 0 } : this.sessionListAttention(model.ungrouped);
    const attentionCounts: AttentionCounts = {
      unread: attention.filter((session) => this.sessionIsUnread(session)).length,
      needsAttention: attention.filter((session) => this.sessionNeedsAttention(session)).length,
      busy: attention.filter((session) => this.sessionIsBusy(session)).length,
    };
    return html`
      <section data-ui-context="sessions" data-collapsed=${String(this.collapsed)}>
        ${this.renderHeading()}
        ${this.collapsed ? null : html`
          ${this.renderTreeToolbar(model)}
          <div class="list-body ui-nav-list tree-body" aria-busy=${String(this.loading)}
            @dragover=${(event: DragEvent) => { this.dragOverRoot(event); }}
            @dragleave=${() => { if (this.dropFolderId === null) this.dropFolderId = undefined; }}
            @drop=${(event: DragEvent) => { void this.drop(event, null); }}
          >
            ${this.loading && model === undefined ? html`<div class="list-status" role="status">${messages.t("loading")}</div>` : null}
            ${this.startingCount > 0 ? this.renderStarting() : null}
            ${this.error === "" ? null : html`<div class="tree-error" role="alert">${this.error}</div>`}
            ${model === undefined ? null : html`
              ${attention.length === 0 ? null : this.renderAttention(attention, attentionCounts)}
              ${queryActive && model.visibleSessionCount === 0 && model.archived.length === 0
                ? html`<div class="list-status tree-empty" role="status">${messages.t("noMatches", { query: this.query.trim() })}</div>`
                : null}
              ${repeat(model.folders, (node) => node.folder.id, (node) => this.renderFolder(node, folderAttention))}
              ${this.renderUngrouped(model.ungrouped, ungroupedAttention)}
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

  private renderHeading(): TemplateResult {
    const title = messages.t("sessions");
    const controls = html`
      <label class="tree-filter" title=${messages.t("filterToggleTitle")}>
        <input type="checkbox" .checked=${this.filter === "all"} aria-label=${messages.t("filterAll")} @click=${(event: MouseEvent) => { event.stopPropagation(); }} @change=${(event: Event) => { const input = event.target; if (input instanceof HTMLInputElement) this.setFilter(input.checked ? "all" : "current"); }} />
        <span>${messages.t("filterAll")}</span>
      </label>
      <button class="ui-button ui-button--icon cleanup-entry" title=${messages.t("cleanupPreview")} aria-label=${messages.t("cleanup")} @click=${(event: MouseEvent) => { event.stopPropagation(); this.onCleanup?.(); }}>${renderBroomIcon()}</button>
      <button class="ui-button ui-button--icon tree-new-folder" title=${messages.t("newFolder")} aria-label=${messages.t("newFolder")} @click=${(event: MouseEvent) => { event.stopPropagation(); void this.createFolder(null); }}>⊞</button>
      <button class="ui-button ui-button--icon tree-start" title=${this.startingCount > 0 ? messages.t("startAnother") : messages.t("start")} aria-label=${this.startingCount > 0 ? messages.t("startAnother") : messages.t("start")} ?disabled=${!this.canStart} @click=${(event: MouseEvent) => { event.stopPropagation(); this.onStart?.(); }}>+</button>
    `;
    if (!this.collapsible) {
      return html`<h2 class="ui-toolbar tree-heading ${this.collapsed ? "solo" : ""}"><span class="ui-toolbar-title plain-heading">${title}</span><span class="ui-toolbar-group">${controls}</span></h2>`;
    }
    const selectedSummary = this.selectedSession === undefined ? "" : sessionLabel(this.selectedSession);
    return html`
      <h2 class="ui-toolbar tree-heading ${this.collapsed ? "solo" : ""}">
        <button class="ui-button ui-toolbar-title section-toggle ui-nav-section-toggle" aria-expanded=${String(!this.collapsed)} @click=${() => { this.onToggleCollapsed?.(); }}>
          <span class="section-title">
            <span class="section-heading"><span class="disclosure ui-disclosure-indicator" aria-hidden="true" aria-expanded=${String(!this.collapsed)}></span><span class="section-name">${title}</span></span>
            ${this.collapsed && selectedSummary !== "" ? html`<small class="section-selected">${selectedSummary}</small>` : null}
          </span>
        </button>
        <span class="ui-toolbar-group">${controls}</span>
      </h2>
    `;
  }

  private renderTreeToolbar(model: SessionTreeModel | undefined): TemplateResult {
    const selectedVisible = model !== undefined && this.selectedSession !== undefined && this.sessionInModel(model, this.selectedSession.id);
    const allCollapsed = model !== undefined && this.allFoldersCollapsed(model);
    const collapseTitle = allCollapsed
      ? (selectedVisible ? messages.t("expandToSelected") : messages.t("expandAll"))
      : messages.t("collapseAll");
    const compact = this.density === "compact";
    return html`
      <div class="ui-toolbar tree-search-row" role="search">
        <label class="tree-search-field">
          <svg class="tree-search-icon" aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"></circle><path d="m16.5 16.5 4.5 4.5"></path></svg>
          <input class="tree-search-input" type="search" placeholder=${messages.t("searchPlaceholder")} aria-label=${messages.t("searchLabel")} .value=${this.query}
            @input=${(event: Event) => { if (event.target instanceof HTMLInputElement) this.setQuery(event.target.value); }}
            @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape" && this.query !== "") { event.preventDefault(); event.stopPropagation(); this.setQuery(""); } }} />
        </label>
        <span class="ui-toolbar-group">
          <button class="ui-button ui-button--icon tree-density-toggle" aria-pressed=${String(compact)} aria-label=${messages.t("compactRows")} title=${compact ? messages.t("roomyRowsTitle") : messages.t("compactRowsTitle")} @click=${() => { this.toggleDensity(); }}>${renderDensityIcon(compact)}</button>
          <button class="ui-button ui-button--icon tree-collapse-toggle" aria-label=${collapseTitle} title=${collapseTitle} @click=${() => { this.toggleCollapseAll(); }}>${allCollapsed ? renderExpandAllIcon() : renderCollapseAllIcon()}</button>
        </span>
      </div>
    `;
  }

  private renderStarting(): TemplateResult {
    return html`<div class="tree-starting" role="status"><span class="activity-indicator sending" aria-hidden="true"></span>${messages.t("starting", { count: this.startingCount })}</div>`;
  }

  private renderAttention(sessions: readonly NavigationTreeSession[], counts: AttentionCounts): TemplateResult {
    const expanded = this.attentionExpanded;
    return html`
      <div class="folder-row attention-row action-row ui-nav-row" part="row attention-row" data-attention-group="true" data-expanded=${String(expanded)} tabindex="0"
        @click=${(event: MouseEvent) => { activateSelectableRow(event, () => { this.toggleAttention(); }); }}
        @keydown=${(event: KeyboardEvent) => { handleSelectableRowKeyboard(event, { activate: () => { this.toggleAttention(); } }); }}
      >
        <div class="action-main folder-main" part="main folder-main">
          <span class="disclosure ui-disclosure-indicator" part="disclosure" aria-hidden="true" aria-expanded=${String(expanded)}></span>
          <span class="folder-name ui-nav-row-label" part="label">${messages.t("needsAttention")}</span>
          ${this.renderAttentionBadges(counts)}
        </div>
        <div class="action-menu attention-menu-spacer" aria-hidden="true"></div>
      </div>
      ${expanded ? sessions.map((session) => this.renderAttentionSession(session)) : null}
    `;
  }

  private renderAttentionBadges(counts: AttentionCounts): TemplateResult | undefined {
    if (counts.unread === 0 && counts.needsAttention === 0 && counts.busy === 0) return undefined;
    return html`<span class="row-badges" part="badges">
      ${counts.unread === 0 ? null : html`<span class="attention-badge unread" part="unread-badge" role="img" aria-label=${messages.t("unreadBadge", { count: counts.unread })} title=${messages.t("unreadBadge", { count: counts.unread })}>${counts.unread}</span>`}
      ${counts.needsAttention === 0 ? null : html`<span class="attention-badge needs-attention" part="needs-attention-badge" role="img" aria-label=${messages.t("attentionBadge", { count: counts.needsAttention })} title=${messages.t("attentionBadge", { count: counts.needsAttention })}>${counts.needsAttention}</span>`}
      ${counts.busy === 0 ? null : html`<span class="attention-badge busy" part="busy-badge" role="img" aria-label=${messages.t("busyBadge", { count: counts.busy })} title=${messages.t("busyBadge", { count: counts.busy })}>${counts.busy}</span>`}
    </span>`;
  }

  private renderAttentionSession(session: NavigationTreeSession): TemplateResult {
    const status = this.statuses[session.id];
    const activity = this.activities[session.id];
    const indicatorKind = treeRowActivityKind(session, status, activity, this.sending[session.id] === true, this.sessionFlags);
    const unread = this.sessionIsUnread(session);
    const needsAttention = indicatorKind === "intervention-required";
    const busy = indicatorKind !== undefined && !needsAttention;
    const compact = this.density === "compact";
    const time = this.lastActive(session);
    const labelItems = this.sessionLabelItems(session);
    const pinned = this.tree?.sessionIds.includes(session.id) === true;
    const nameMarkers = pinned ? html`<span class="pin-mark" part="marker" title=${messages.t("pin")}>★</span>` : null;
    return html`
      <div
        class=${`attention-session-row action-row ui-nav-row ${compact ? "compact" : ""} ${unread ? "unread" : ""} ${pinned ? "pinned" : ""}`}
        part="row attention-session-row"
        data-attention-session-id=${session.id}
        data-depth="1"
        data-activity=${indicatorKind ?? "idle"}
        data-busy=${String(busy)}
        data-needs-attention=${String(needsAttention)}
        data-unread=${String(unread)}
        tabindex="0"
        title=${session.path}
        @click=${(event: MouseEvent) => { activateSelectableRow(event, () => { void this.selectFromAttention(session); }); }}
        @keydown=${(event: KeyboardEvent) => {
          if (this.focusFilterShortcut(event)) return;
          handleSelectableRowKeyboard(event, {
            activate: () => { void this.selectFromAttention(session); },
            previousSection: this.onFocusPreviousSection === undefined ? undefined : () => { void this.onFocusPreviousSection?.(); },
            nextSection: this.onFocusNextSection === undefined ? undefined : () => { void this.onFocusNextSection?.(); },
            cancel: this.onCancelKeyboardNavigation === undefined ? undefined : () => { void this.onCancelKeyboardNavigation?.(); },
          });
        }}
      >
        <div class="action-main ui-nav-row-main" part="main">
          ${compact ? html`
            <span class="session-compact-line">
              <span class="action-name ui-nav-row-label" dir="auto" title=${sessionLabel(session)} part="label">${nameMarkers}${sessionLabel(session)}</span>
              ${labelItems.length === 0 ? null : html`<span class="session-label-separator" aria-hidden="true">·</span><span class="session-labels">${renderSessionLabelItems(labelItems)}</span>`}
              <span class="session-time ui-nav-row-meta" part="time" title=${time.title}>${time.label}</span>
            </span>
          ` : html`
            <span class="action-name-line">
              <span class="action-name ui-nav-row-label" dir="auto" title=${sessionLabel(session)} part="label">${nameMarkers}${sessionLabel(session)}</span>
            </span>
            <small class="session-secondary ui-nav-row-meta" part="meta">
              <span class="session-meta">${indicatorKind === "intervention-required" ? html`${interventionRequiredLabel()} · ` : null}${messages.t("sessionMeta", { state: this.sessionMetaState(session, status, activity), count: session.messageCount })}</span>
              <span class="session-label-separator" aria-hidden="true">·</span><span class="session-time" part="time" title=${time.title}>${time.label}</span>
              ${labelItems.length === 0 ? null : html`<span class="session-label-separator" aria-hidden="true">·</span><span class="session-labels">${renderSessionLabelItems(labelItems)}</span>`}
            </small>
          `}
          ${renderActionActivityIndicator(indicatorKind, indicatorKind === "sending" ? messages.t("sending") : messages.t("active"), unread ? messages.t("unreadActivity") : undefined)}
        </div>
      </div>
    `;
  }

  /** Scope-filtered attention sessions; the text filter narrows the tree rows but not this inbox. */
  private attentionSessions(): NavigationTreeSession[] {
    if (this.tree === undefined) return [];
    const scope = { filter: this.filter, currentProjectId: this.currentProjectId, currentWorkspaceId: this.currentWorkspaceId };
    return this.tree.sessions
      .filter((session) => session.archived !== true && sessionMatchesFilter(session, scope)
        && (this.sessionIsUnread(session) || this.sessionNeedsAttention(session) || this.sessionIsBusy(session)))
      .sort((left, right) => Date.parse(right.modified) - Date.parse(left.modified));
  }

  private sessionIsUnread(session: NavigationTreeSession): boolean {
    return treeRowUnread(session, this.unreadSessionIds);
  }

  private sessionNeedsAttention(session: NavigationTreeSession): boolean {
    return treeRowActivityKind(session, this.statuses[session.id], this.activities[session.id], this.sending[session.id] === true, this.sessionFlags) === "intervention-required";
  }

  private sessionIsBusy(session: NavigationTreeSession): boolean {
    const kind = treeRowActivityKind(session, this.statuses[session.id], this.activities[session.id], this.sending[session.id] === true, this.sessionFlags);
    return kind === "session" || kind === "sending";
  }

  private folderAttentionCounts(model: SessionTreeModel): Map<string, AttentionCounts> {
    const counts = new Map<string, AttentionCounts>();
    const visitSession = (node: SessionNode): AttentionCounts => {
      const own: AttentionCounts = {
        unread: this.sessionIsUnread(node.session) ? 1 : 0,
        needsAttention: this.sessionNeedsAttention(node.session) ? 1 : 0,
        busy: this.sessionIsBusy(node.session) ? 1 : 0,
      };
      for (const child of node.children) {
        const nested = visitSession(child);
        own.unread += nested.unread;
        own.needsAttention += nested.needsAttention;
        own.busy += nested.busy;
      }
      return own;
    };
    const visitFolder = (node: FolderNode): AttentionCounts => {
      const own: AttentionCounts = { unread: 0, needsAttention: 0, busy: 0 };
      for (const child of node.children) {
        const nested = child.kind === "folder" ? visitFolder(child) : visitSession(child);
        own.unread += nested.unread;
        own.needsAttention += nested.needsAttention;
        own.busy += nested.busy;
      }
      counts.set(node.folder.id, own);
      return own;
    };
    model.folders.forEach(visitFolder);
    return counts;
  }

  private sessionListAttention(nodes: readonly SessionNode[]): AttentionCounts {
    const own: AttentionCounts = { unread: 0, needsAttention: 0, busy: 0 };
    const visit = (node: SessionNode): void => {
      if (this.sessionIsUnread(node.session)) own.unread += 1;
      if (this.sessionNeedsAttention(node.session)) own.needsAttention += 1;
      if (this.sessionIsBusy(node.session)) own.busy += 1;
      node.children.forEach(visit);
    };
    nodes.forEach(visit);
    return own;
  }

  private lastActive(session: NavigationTreeSession): { label: string; title: string } {
    const minute = Math.floor(Date.now() / 60_000);
    const cached = this.lastActiveCache.get(session.id);
    if (cached !== undefined && cached.modified === session.modified && cached.minute === minute) return cached;
    const age = shortSessionAge(session.modified);
    const parsed = new Date(session.modified);
    const title = Number.isNaN(parsed.getTime())
      ? ""
      : messages.t("lastActiveTitle", { time: localization.date(parsed, { dateStyle: "medium", timeStyle: "short" }) });
    const value = { modified: session.modified, minute, label: age === "" ? messages.t("now") : age, title };
    this.lastActiveCache.set(session.id, value);
    return value;
  }

  private focusFilterShortcut(event: KeyboardEvent): boolean {
    if (event.key !== "/" || isFromInteractiveElement(event)) return false;
    const input = this.renderRoot.querySelector<HTMLInputElement>(".tree-search-input");
    if (input === null) return false;
    event.preventDefault();
    event.stopPropagation();
    input.focus();
    return true;
  }

  /** Left/Right collapse and expand the focused folder; Up/Down/Home/End come from the shared row handler. */
  private handleFolderRowKeydown(event: KeyboardEvent, folderId: string, expanded: boolean): void {
    if (this.focusFilterShortcut(event)) return;
    if (!isFromInteractiveElement(event) && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "ArrowRight" && !expanded) {
        collapsedFolders.delete(folderId);
        this.expansionRevision += 1;
        saveTreePreferences();
      } else if (event.key === "ArrowLeft" && expanded) {
        collapsedFolders.add(folderId);
        this.expansionRevision += 1;
        saveTreePreferences();
      }
      return;
    }
    handleSelectableRowKeyboard(event, { activate: () => { this.toggleFolder(folderId); } });
  }

  private renderFolder(node: FolderNode, attentionCounts: ReadonlyMap<string, AttentionCounts>): TemplateResult {
    const attention = attentionCounts.get(node.folder.id) ?? { unread: 0, needsAttention: 0, busy: 0 };
    const queryActive = this.query.trim() !== "";
    const expanded = queryActive || !collapsedFolders.has(node.folder.id);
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
        @keydown=${(event: KeyboardEvent) => { this.handleFolderRowKeydown(event, node.folder.id, expanded); }}
        @focusin=${(event: FocusEvent) => { this.focusedRow = event.target instanceof HTMLElement ? event.target : undefined; }}
        @focusout=${() => { this.focusedRow = undefined; }}
      >
        ${this.renderGuides(node.depth)}
        <div class="action-main folder-main" part="main folder-main">
          <span class="disclosure ui-disclosure-indicator" part="disclosure" aria-hidden="true" aria-expanded=${String(expanded)}></span>
          <svg class="folder-icon" part="folder-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path></svg>
          <span class="folder-name ui-nav-row-label" part="label" dir="auto" title=${node.folder.name}>${node.folder.name}</span>
          <small class="folder-count" part="count">${messages.t("folderCount", { count: node.sessionCount })}</small>
          ${this.renderAttentionBadges(attention)}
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
      ${expanded ? node.children.map((child) => child.kind === "folder" ? this.renderFolder(child, attentionCounts) : this.renderSession(child)) : null}
    `;
  }

  private renderUngrouped(nodes: readonly SessionNode[], attention: AttentionCounts): TemplateResult {
    const open = this.openMenuFolderId === "ungrouped";
    const queryActive = this.query.trim() !== "";
    const expanded = queryActive || !collapsedFolders.has("ungrouped");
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
        @keydown=${(event: KeyboardEvent) => { this.handleFolderRowKeydown(event, "ungrouped", expanded); }}
      >
        <div class="action-main folder-main" part="main folder-main">
          <span class="disclosure ui-disclosure-indicator" part="disclosure" aria-hidden="true" aria-expanded=${String(expanded)}></span>
          <svg class="folder-icon" part="folder-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path></svg>
          <span class="folder-name ui-nav-row-label" part="label">${messages.t("ungrouped")}</span>
          <small class="folder-count" part="count">${messages.t("folderCount", { count: countNested(nodes) })}</small>
          ${this.renderAttentionBadges(attention)}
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
    const queryActive = this.query.trim() !== "";
    const expanded = queryActive || this.archivedExpanded;
    return html`
      <div class="folder-row archived-row action-row ui-nav-row" part="row folder-row" style="--depth:0" data-folder-id="archived" tabindex="0"
        @click=${(event: MouseEvent) => { activateSelectableRow(event, () => { this.archivedExpanded = !this.archivedExpanded; }); }}
      >
        <div class="action-main folder-main" part="main folder-main">
          <span class="disclosure ui-disclosure-indicator" part="disclosure" aria-hidden="true" aria-expanded=${String(expanded)}></span>
          <svg class="folder-icon" part="folder-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path></svg>
          <span class="folder-name ui-nav-row-label" part="label">${messages.t("archived")}</span>
          <small class="folder-count" part="count">${messages.t("folderCount", { count: nodes.length })}</small>
        </div>
      </div>
      ${expanded ? nodes.map((node) => this.renderSession(node)) : null}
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
    const expanded = this.query.trim() !== "" || !collapsedSessions.has(session.id);
    const open = this.openMenuSessionId === session.id;
    const compact = this.density === "compact";
    const time = this.lastActive(session);
    const nameMarkers = html`${node.hasMissingParent ? html`<span class="row-marker orphan-marker" part="marker" title=${messages.t("missingParentTitle")} aria-label=${messages.t("missingParent")}>↳</span>` : node.parentElsewhere ? html`<span class="row-marker orphan-marker" part="marker" title=${messages.t("parentElsewhereTitle")} aria-label=${messages.t("parentElsewhere")}>↳</span>` : node.sessionDepth > 0 ? html`<span class="row-marker" part="marker">↳</span>` : null}${pinned ? html`<span class="pin-mark" part="marker" title=${messages.t("pin")}>★</span>` : null}`;
    const disclosure = hasChildren
      ? html`<button class="session-disclosure ui-disclosure-indicator" part="disclosure" aria-expanded=${String(expanded)} aria-label=${messages.t("subsessions", { count: node.children.length })} title=${messages.t("subsessions", { count: node.children.length })} @click=${(event: MouseEvent) => { event.stopPropagation(); this.toggleSession(session.id); }}></button>`
      : null;
    return html`
      <div
        class=${`session-row action-row ui-nav-row ${compact ? "compact" : ""} ${this.selectedSession?.id === session.id ? "selected" : ""} ${session.archived === true ? "archived" : ""} ${unread ? "unread" : ""} ${pinned ? "pinned" : ""} ${this.dropFolderId === node.folderId ? "drop-target" : ""}`}
        style=${`--depth:${String(depth)}`}
        part="row session-row"
        data-session-id=${session.id}
        data-depth=${depth}
        data-density=${this.density}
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
        @keydown=${(event: KeyboardEvent) => {
          if (this.focusFilterShortcut(event)) return;
          handleSelectableRowKeyboard(event, {
            activate: () => { void this.onSelect?.(session); },
            previousSection: this.onFocusPreviousSection === undefined ? undefined : () => { void this.onFocusPreviousSection?.(); },
            nextSection: this.onFocusNextSection === undefined ? undefined : () => { void this.onFocusNextSection?.(); },
            cancel: this.onCancelKeyboardNavigation === undefined ? undefined : () => { void this.onCancelKeyboardNavigation?.(); },
          });
        }}
        @focusin=${(event: FocusEvent) => { this.focusedRow = event.target instanceof HTMLElement ? event.target : undefined; }}
        @focusout=${() => { this.focusedRow = undefined; }}
      >
        ${this.renderGuides(depth)}
        <div class="action-main ui-nav-row-main" part="main">
          ${compact ? html`
            <span class="session-compact-line">
              ${disclosure}
              <span class="action-name ui-nav-row-label" dir="auto" title=${sessionLabel(session)} part="label">${nameMarkers}${sessionLabel(session)}</span>
              ${labelItems.length === 0 ? null : html`<span class="session-label-separator" aria-hidden="true">·</span><span class="session-labels">${renderSessionLabelItems(labelItems)}</span>`}
              <span class="session-time ui-nav-row-meta" part="time" title=${time.title}>${time.label}</span>
            </span>
          ` : html`
            <span class="action-name-line">
              ${disclosure}
              <span class="action-name ui-nav-row-label" dir="auto" title=${sessionLabel(session)} part="label">${nameMarkers}${sessionLabel(session)}</span>
            </span>
            <small class="session-secondary ui-nav-row-meta" part="meta">
              <span class="session-meta">${indicatorKind === "intervention-required" ? html`${interventionRequiredLabel()} · ` : null}${messages.t("sessionMeta", { state: this.sessionMetaState(session, status, activity), count: session.messageCount })}</span>
              <span class="session-label-separator" aria-hidden="true">·</span><span class="session-time ui-nav-row-meta" part="time" title=${time.title}>${time.label}</span>
              ${hasChildren ? html`<span class="session-label-separator" aria-hidden="true">·</span><span class="session-subsessions">${messages.t("subsessionCount", { count: node.children.length })}</span>` : null}
              ${labelItems.length === 0 ? null : html`<span class="session-label-separator" aria-hidden="true">·</span><span class="session-labels">${renderSessionLabelItems(labelItems)}</span>`}
            </small>
          `}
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
    if (parentId !== null && collapsedFolders.delete(parentId)) saveTreePreferences();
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

  private setQuery(query: string): void {
    if (this.query === query) return;
    this.query = query;
  }

  private toggleDensity(): void {
    const next: SessionRowDensity = this.density === "compact" ? "roomy" : "compact";
    this.density = next;
    savedDensity = next;
    saveTreePreferences();
  }

  private toggleAttention(): void {
    this.attentionExpanded = !this.attentionExpanded;
    attentionCollapsedPreference = !this.attentionExpanded;
    saveTreePreferences();
  }

  private sessionInModel(model: SessionTreeModel, sessionId: string): boolean {
    return [...flattenSessionNodes(model.folders), ...flattenSessionNodes(model.ungrouped), ...flattenSessionNodes(model.archived)]
      .some((node) => node.session.id === sessionId);
  }

  private allFoldersCollapsed(model: SessionTreeModel): boolean {
    const ids: string[] = [];
    const visit = (node: FolderNode): void => {
      if (node.sessionCount > 0) ids.push(node.folder.id);
      for (const child of node.children) if (child.kind === "folder") visit(child);
    };
    model.folders.forEach(visit);
    const ungroupedHasSessions = countNested(model.ungrouped) > 0;
    if (ids.length === 0 && !ungroupedHasSessions) return false;
    return ids.every((id) => collapsedFolders.has(id)) && (!ungroupedHasSessions || collapsedFolders.has("ungrouped"));
  }

  private toggleCollapseAll(): void {
    const model = this.model();
    if (model === undefined) return;
    if (this.allFoldersCollapsed(model)) {
      const selected = this.selectedSession;
      if (selected !== undefined && this.sessionInModel(model, selected.id)) {
        this.revealSession(selected);
      } else {
        collapsedFolders.clear();
        collapsedSessions.clear();
        this.expansionRevision += 1;
        saveTreePreferences();
      }
      return;
    }
    const visit = (node: FolderNode): void => {
      if (node.sessionCount > 0) collapsedFolders.add(node.folder.id);
      for (const child of node.children) if (child.kind === "folder") visit(child);
    };
    model.folders.forEach(visit);
    if (countNested(model.ungrouped) > 0) collapsedFolders.add("ungrouped");
    this.expansionRevision += 1;
    saveTreePreferences();
  }

  private async selectFromAttention(session: NavigationTreeSession): Promise<void> {
    const model = this.model();
    // The attention row is a view: if the name filter hides the real row, clear it so the reveal can reach it.
    if (this.query.trim() !== "" && model !== undefined && !this.sessionInModel(model, session.id)) this.query = "";
    await this.onSelect?.(session);
    await this.updateComplete;
    this.revealSession(session);
  }

  private toggleFolder(id: string): void {
    if (collapsedFolders.has(id)) collapsedFolders.delete(id);
    else collapsedFolders.add(id);
    this.expansionRevision += 1;
    saveTreePreferences();
  }

  private toggleSession(id: string): void {
    if (collapsedSessions.has(id)) collapsedSessions.delete(id);
    else collapsedSessions.add(id);
    this.expansionRevision += 1;
    saveTreePreferences();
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
      saveTreePreferences();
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
      if (folderId !== null && collapsedFolders.delete(folderId)) saveTreePreferences();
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

  /** Expand every folder and subsession ancestor so the selected row is reachable. */
  private revealSelected(): void {
    const selected = this.selectedSession;
    if (selected === undefined) return;
    this.revealSession(selected);
  }

  private revealSession(session: NavigationTreeSession): void {
    if (this.tree === undefined) return;
    let changed = false;
    // The rendered folder can be inherited from an ancestor, so take it from
    // the same projection the tree uses rather than from the placement map.
    const model = this.model();
    const node = model === undefined ? undefined : [
      ...flattenSessionNodes(model.folders),
      ...flattenSessionNodes(model.ungrouped),
      ...flattenSessionNodes(model.archived),
    ].find((candidate) => candidate.session.id === session.id);
    let folderId = node === undefined
      ? this.tree.placements[session.id]?.[0]
      : node.folderId ?? undefined;
    const seen = new Set<string>();
    while (folderId !== undefined && !seen.has(folderId)) {
      seen.add(folderId);
      if (collapsedFolders.delete(folderId)) changed = true;
      folderId = this.tree.folders.find((folder) => folder.id === folderId)?.parentId ?? undefined;
    }
    // A selected row nested under a subsession parent needs that parent open too.
    const byPath = new Map(this.tree.sessions.filter((sessionItem) => sessionItem.path !== "").map((sessionItem) => [sessionItem.path, sessionItem]));
    let parentPath = session.parentSessionPath;
    const seenPaths = new Set<string>();
    while (parentPath !== undefined && !seenPaths.has(parentPath)) {
      seenPaths.add(parentPath);
      const parent = byPath.get(parentPath);
      if (parent === undefined) break;
      if (collapsedSessions.delete(parent.id)) changed = true;
      parentPath = parent.parentSessionPath;
    }
    if (session.archived === true && !this.archivedExpanded) {
      this.archivedExpanded = true;
      changed = true;
    }
    if (changed) {
      this.expansionRevision += 1;
      saveTreePreferences();
    }
    void this.updateComplete.then(() => { this.scrollSessionIntoView(session.id); });
  }

  private scrollSessionIntoView(sessionId: string): void {
    const rows = [...this.renderRoot.querySelectorAll<HTMLElement>(".session-row")];
    rows.find((row) => row.dataset["sessionId"] === sessionId)?.scrollIntoView({ block: "nearest" });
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
      --session-tree-row-compact-padding-block: 4px;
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
    .tree-heading { border-bottom: 0; }
    .tree-heading.solo { border-bottom: 1px solid var(--pi-border); }
    .tree-search-row { border-bottom: 1px solid var(--pi-border); align-items: stretch; }
    /* The toolbar group's own border draws outside its content box, one pixel
       left of the border-box button borders in the heading row. Let the first
       button own the separator so both rows' dividers share a left edge. */
    .tree-search-row > .ui-toolbar-group { border-inline-start: 0; }
    .tree-search-row .tree-density-toggle { border-inline-start: 1px solid var(--pi-border-muted); }
    .tree-search-field { flex: 1 1 auto; display: flex; align-items: center; gap: 5px; min-width: 0; padding-inline: 8px; color: var(--pi-muted); }
    .tree-search-icon { flex: 0 0 auto; }
    .tree-search-input { flex: 1 1 auto; min-width: 0; height: 31px; border: 0; padding: 0; background: transparent; color: var(--pi-text); font: inherit; font-size: 12px; outline: none; }
    .tree-search-input::placeholder { color: var(--pi-muted); }
    .tree-search-input:focus-visible { box-shadow: inset 0 -1px 0 var(--pi-accent); }
    .tree-search-field:focus-within { color: var(--pi-text); }
    .tree-icon { display: block; }
    .section-toggle .section-heading { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .section-toggle .section-heading .disclosure { flex: 0 0 auto; overflow: visible; }
    .tree-filter { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; color: var(--pi-muted); font-size: 12px; white-space: nowrap; cursor: pointer; }
    .tree-filter span { font-weight: 400; text-transform: none; }
    .tree-filter input { margin: 0; accent-color: var(--pi-accent); }
    /* The checkbox is not a .ui-button, so the toolbar's automatic separator skips it. */
    .tree-filter + .cleanup-entry { border-inline-start: 1px solid var(--pi-border-muted); }
    @container navigation-panel (max-width: 320px) {
      .tree-filter { padding-inline: 4px; }
      .tree-filter span { font-size: 11px; }
    }
    .row-badges { margin-inline-start: auto; display: inline-flex; align-items: center; gap: 3px; flex: 0 0 auto; }
    .attention-badge { box-sizing: border-box; min-width: 16px; padding: 0 4px; border-radius: 999px; font-size: 10px; font-weight: 600; line-height: 15px; text-align: center; }
    .attention-badge.unread { background: color-mix(in srgb, var(--pi-accent) 22%, transparent); color: var(--pi-accent); }
    .attention-badge.needs-attention { background: color-mix(in srgb, var(--pi-warning) 22%, transparent); color: var(--pi-warning); }
    .attention-badge.busy { background: color-mix(in srgb, var(--pi-success, var(--pi-accent)) 22%, transparent); color: var(--pi-success, var(--pi-accent)); }
    /* Keeps the attention group's badges in the same column as folder row badges, which end before the menu toggle. */
    .attention-menu-spacer { width: var(--ui-control-size, 44px); min-width: var(--ui-control-size, 44px); }
    .attention-session-row .action-main { padding-inline-start: var(--session-tree-session-gutter, 24px); padding-block: var(--session-tree-row-padding-block, 10px); }
    .attention-session-row.compact .action-main { display: flex; align-items: center; padding-block: var(--session-tree-row-compact-padding-block, 4px); }
    .attention-session-row .action-activity { inset-inline-start: calc(var(--session-tree-session-gutter, 24px) - 17px); }
    /* The row menu button defaults to a 44px touch target; in compact rows it
       would set the row height and push its glyph below the single line. */
    .session-row.compact .action-main { display: flex; align-items: center; padding-block: var(--session-tree-row-compact-padding-block, 4px); }
    .session-row.compact .action-menu-toggle { min-height: 0; padding-block: 0; }
    .session-compact-line { flex: 1 1 auto; display: flex; align-items: baseline; gap: 5px; min-width: 0; }
    .session-compact-line .action-name { flex: 1 1 auto; min-width: 0; }
    .session-time { flex: 0 0 auto; margin-inline-start: auto; color: var(--pi-muted); font-size: 11px; font-weight: 400; white-space: nowrap; }
    .session-secondary .session-time { margin-inline-start: 0; }
    .action-menu { position: relative; display: flex; }
    .session-row.archived { opacity: .75; }
    .session-row.unread .action-name, .attention-session-row.unread .action-name { color: var(--pi-text-bright); font-weight: 650; }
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
