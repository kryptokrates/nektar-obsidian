import { ItemView, Notice, WorkspaceLeaf } from "obsidian";
import type { NektarClient } from "./client";
import { buildLockedCardElement, LockedCardDeps } from "./lockedWidget";
import { formatAccessLevel, formatFinalityShort, shortHash } from "./parsers";
import { ProofInspectorModal } from "./proofModal";
import type {
  FragmentExploreNode,
  FragmentExploreReport,
  FragmentListResult,
  LockedVaultItem,
  MemoryRPCCard,
  MemoryRPCFeedResult,
  MemoryRPCHistoryResult,
  MemoryRPCVersionNode,
  NoteProofOverlay,
  RulebookSchemaSummary,
  SpaceBranchInfo,
  SpaceCommitInfo,
  SpaceDiffChange,
  VaultRPCSecretItem,
  VaultRPCListResult,
} from "./types";

export const NEKTAR_VIEW_TYPE = "nektar-inspector-view";

type TabId = "proofs" | "fragments" | "vault" | "branches" | "rules";

export interface SidebarHost {
  client: NektarClient;
  lockedDeps: LockedCardDeps;
  getActiveSpace: () => string | null;
  getActiveOverlay: () => NoteProofOverlay | null;
  getVaultBasePath: () => string;
  refreshActiveNote: () => Promise<void>;
  connectCurrentVault: () => Promise<void>;
}

export class NektarInspectorView extends ItemView {
  private host: SidebarHost;
  private activeTab: TabId = "proofs";
  private bodyEl!: HTMLElement;
  private tabButtons = new Map<TabId, HTMLButtonElement>();
  private diffBranch: string | null = null;
  private diffCache: SpaceDiffChange[] | null = null;
  private exploreTarget: { space: string; seq: number } | null = null;
  private exploreHistory: Array<{ space: string; seq: number }> = [];
  private lastSpace: string | null = null;
  private renderGen = 0;
  private memorySpaceFilter = ""; // "" = All Spaces
  private memoryZoneFilter = ""; // "" = Context + Public
  private memorySearch = "";
  private memoryAdding = false;
  private editingCardId: string | null = null;
  private historyCardId: string | null = null;
  private historyNodes: MemoryRPCVersionNode[] = [];
  private historySelectedVer = 0;
  private historyError = "";
  private vaultSpaceFilter = "";
  private vaultAdding = false;
  private revealedSecretId: string | null = null;
  private revealedSecretVal = "";
  private revealTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(leaf: WorkspaceLeaf, host: SidebarHost) {
    super(leaf);
    this.host = host;
  }

  getViewType(): string {
    return NEKTAR_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Nektar";
  }

  getIcon(): string {
    return "shield-check";
  }

  async onOpen(): Promise<void> {
    const root = this.containerEl.children[1] as HTMLElement;
    root.empty();
    root.addClass("nektar-sidebar");

    const header = root.createDiv({ cls: "nektar-sb-header" });
    header.createEl("span", { cls: "nektar-sb-brand", text: "Nektar" });
    const btnRefresh = header.createEl("button", { cls: "nektar-mini-btn", text: "Refresh" });
    btnRefresh.addEventListener("click", () => {
      void this.host.refreshActiveNote().then(() => this.render());
    });

    const tabs = root.createDiv({ cls: "nektar-sb-tabs" });
    const defs: Array<{ id: TabId; label: string }> = [
      { id: "proofs", label: "Proofs" },
      { id: "fragments", label: "Memory" },
      { id: "vault", label: "Vault" },
      { id: "branches", label: "Branches" },
      { id: "rules", label: "Rules" },
    ];
    for (const d of defs) {
      const btn = tabs.createEl("button", { cls: "nektar-sb-tab", text: d.label });
      btn.addEventListener("click", () => {
        if (d.id !== "vault") this.clearVaultReveal();
        this.activeTab = d.id;
        void this.render();
      });
      this.tabButtons.set(d.id, btn);
    }

    this.bodyEl = root.createDiv({ cls: "nektar-sb-body" });
    await this.render();
  }

  async render(): Promise<void> {
    if (!this.bodyEl) return;
    const gen = ++this.renderGen;
    for (const [id, btn] of this.tabButtons.entries()) {
      btn.toggleClass("is-active", id === this.activeTab);
    }
    this.bodyEl.empty();

    const space = this.host.getActiveSpace();
    if (space !== this.lastSpace) {
      this.lastSpace = space;
      this.exploreTarget = null;
      this.exploreHistory = [];
    }
    const requiresLocalVaultSpace = this.activeTab === "proofs" || this.activeTab === "branches";
    if (!space && requiresLocalVaultSpace) {
      const box = this.bodyEl.createDiv({ cls: "nektar-empty-card" });
      box.createEl("p", {
        text: "No matching Nektar Space found yet (fragments stay source of truth). Ingest this folder or switch to Memory / Vault to browse all Spaces.",
      });
      const btn = box.createEl("button", { cls: "nektar-btn nektar-btn-accent", text: "Ingest Vault into Nektar" });
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        await this.host.connectCurrentVault();
        await this.render();
      });
      return;
    }

    switch (this.activeTab) {
      case "proofs":
        this.renderProofsTab(space!);
        break;
      case "fragments":
        await this.renderFragmentsTab(space || "personal", gen);
        break;
      case "vault":
        await this.renderVaultTab(space || "");
        break;
      case "branches":
        await this.renderBranchesTab(space!);
        break;
      case "rules":
        await this.renderRulesTab();
        break;
    }
  }

  private renderProofsTab(space: string): void {
    const ov = this.host.getActiveOverlay();
    const topBar = this.bodyEl.createDiv({ cls: "nektar-sb-actions" });
    topBar.createSpan({ cls: "nektar-sb-space", text: `Space: ${space}` });

    const btnAnchor = topBar.createEl("button", { cls: "nektar-mini-btn", text: "Anchor BSV" });
    btnAnchor.addEventListener("click", async () => {
      btnAnchor.disabled = true;
      try {
        const res = await this.host.client.anchorSpace(space);
        new Notice(res.txid ? `Anchored on BSV: ${shortHash(res.txid, 16)}` : "Anchor batch triggered.");
        await this.host.refreshActiveNote();
        await this.render();
      } catch (err) {
        new Notice(`Anchor failed: ${(err as Error).message}`);
      } finally {
        btnAnchor.disabled = false;
      }
    });

    if (!ov) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "Open a Markdown note to see its cryptographic proofs." });
      return;
    }

    const stats = this.bodyEl.createDiv({ cls: "nektar-stat-grid" });
    this.addStat(stats, String(ov.summary.verifiedSections), "Verified");
    this.addStat(stats, String(ov.summary.lockedCount), "Locked");
    this.addStat(stats, String(ov.summary.verifiedReceipts), "Proofs");

    if (ov.receipts.length > 0) {
      this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: "Inline Proofs (nektarr1.*)" });
      for (const r of ov.receipts) {
        const row = this.bodyEl.createDiv({ cls: "nektar-sb-row is-clickable" });
        const top = row.createDiv({ cls: "nektar-sb-row-top" });
        top.createSpan({
          cls: `nektar-pill ${!r.ok || r.verdict === "DENIED" ? "is-err" : "is-ok"}`,
          text: r.ok ? `✓ ${r.verdict}` : "⚠ INVALID",
        });
        top.createSpan({ cls: "nektar-sb-meta", text: `Line ${r.line} · ${formatFinalityShort(r.finality)}` });
        row.createEl("code", { cls: "nektar-sb-code", text: shortHash(r.token, 32) });
        row.addEventListener("click", () => {
          new ProofInspectorModal(this.app, this.host.client, {
            title: r.ok ? `Proof · ${r.verdict}` : "Invalid Nektar Proof",
            receipt: r,
            truthNote: ov.truthNote,
          }).open();
        });
      }
    }

    this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: "Note Sections" });
    if (ov.sections.length === 0) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "No public Markdown sections in this note." });
    }
    for (const s of ov.sections) {
      const row = this.bodyEl.createDiv({ cls: "nektar-sb-row is-clickable" });
      const top = row.createDiv({ cls: "nektar-sb-row-top" });
      top.createSpan({ cls: "nektar-sb-row-title", text: s.heading || s.slug });
      top.createSpan({
        cls: `nektar-pill ${s.status === "verified" ? "is-ok" : s.status === "modified" ? "is-warn" : "is-muted"}`,
        text: s.status === "verified" ? `✓ ${formatFinalityShort(s.finality)}` : s.status,
      });
      if (s.anchorTxid || s.leaf) {
        row.createEl("code", {
          cls: "nektar-sb-code",
          text: s.anchorTxid ? `tx:${shortHash(s.anchorTxid, 18)}` : `leaf:${shortHash(s.leaf, 18)}`,
        });
      }
      row.addEventListener("click", () => {
        new ProofInspectorModal(this.app, this.host.client, {
          title: `Proof · ${s.heading || s.slug}`,
          section: s,
          truthNote: ov.truthNote,
        }).open();
      });
    }
  }

  private navigateToFragment(space: string, seq: number, pushHistory = true): void {
    if (!space || !Number.isFinite(seq) || seq <= 0) return;
    if (this.exploreTarget && this.exploreTarget.space === space && this.exploreTarget.seq === seq) {
      return;
    }
    if (pushHistory && this.exploreTarget) {
      this.exploreHistory.push(this.exploreTarget);
    }
    this.activeTab = "fragments";
    this.exploreTarget = { space, seq };
    void this.render();
  }

  private clearVaultReveal(): void {
    if (this.revealTimer) {
      clearTimeout(this.revealTimer);
      this.revealTimer = null;
    }
    this.revealedSecretId = null;
    this.revealedSecretVal = "";
  }

  private zonePillClass(zoneLabel: string): string {
    if (zoneLabel === "Vault") return "is-zone-locked";
    if (zoneLabel === "Context") return "is-zone-working";
    return "is-ok";
  }

  private async renderFragmentsTab(defaultSpace: string, gen: number): Promise<void> {
    if (this.exploreTarget) {
      await this.renderFragmentExploreView(this.exploreTarget, gen);
      return;
    }

    let feed: MemoryRPCFeedResult | null = null;
    try {
      feed = await this.host.client.callRPC<MemoryRPCFeedResult>({
        op: "memory.feed",
        spaces: this.memorySpaceFilter ? [this.memorySpaceFilter] : [],
        zones: this.memoryZoneFilter ? [this.memoryZoneFilter] : ["context", "public"],
        search: this.memorySearch,
        limit: 80,
      });
    } catch {
      feed = null;
    }
    if (gen !== this.renderGen) return;

    if (!feed) {
      await this.renderLegacyFragmentsFallback(defaultSpace, gen);
      return;
    }

    const topBar = this.bodyEl.createDiv({ cls: "nektar-sb-actions" });
    topBar.createSpan({
      cls: "nektar-sb-meta",
      text: `${feed.items.length} shown · Context ${feed.contextTotal || 0} · Public ${feed.publicTotal || 0}`,
    });
    const btnAdd = topBar.createEl("button", { cls: "nektar-mini-btn", text: this.memoryAdding ? "Close" : "+ Memory" });
    btnAdd.addEventListener("click", () => {
      this.memoryAdding = !this.memoryAdding;
      void this.render();
    });

    // All-Spaces pill switcher (zero URL parameters)
    const spaceBar = this.bodyEl.createDiv({ cls: "nektar-sb-actions" });
    spaceBar.style.flexWrap = "wrap";
    spaceBar.style.gap = "4px";
    const mkSpaceBtn = (label: string, val: string) => {
      const b = spaceBar.createEl("button", {
        cls: `nektar-mini-btn${this.memorySpaceFilter === val ? " is-active" : ""}`,
        text: label,
      });
      b.addEventListener("click", () => {
        this.memorySpaceFilter = val;
        this.editingCardId = null;
        void this.render();
      });
    };
    mkSpaceBtn("All Spaces", "");
    for (const sp of feed.spaces || []) {
      const star = sp.name === defaultSpace ? " ★" : "";
      mkSpaceBtn(`${sp.name}${star} (${sp.totalCount})`, sp.name);
    }

    // Zone & search bar
    const filterRow = this.bodyEl.createDiv({ cls: "nektar-sb-actions" });
    filterRow.style.gap = "4px";
    for (const [zVal, zLbl] of [["", "All"], ["context", "Context"], ["public", "Public"]] as const) {
      const zb = filterRow.createEl("button", {
        cls: `nektar-mini-btn${this.memoryZoneFilter === zVal ? " is-active" : ""}`,
        text: zLbl,
      });
      zb.addEventListener("click", () => {
        this.memoryZoneFilter = zVal;
        void this.render();
      });
    }
    const searchIn = this.bodyEl.createEl("input", {
      cls: "nektar-sb-input",
      attr: { type: "text", placeholder: "Search Context & Public across Spaces…" },
    });
    searchIn.style.width = "100%";
    searchIn.style.marginBottom = "8px";
    searchIn.value = this.memorySearch;
    searchIn.addEventListener("change", () => {
      this.memorySearch = searchIn.value.trim();
      void this.render();
    });

    if (this.memoryAdding) {
      this.renderQuickAddMemoryCard(this.memorySpaceFilter || defaultSpace || "personal");
    }

    if (!feed.items.length) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "No Context or Public Memory Fragments match." });
      return;
    }

    for (const card of feed.items) {
      this.renderEditableMemoryCard(card);
    }
  }

  private renderQuickAddMemoryCard(targetSpace: string): void {
    const box = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
    const spIn = box.createEl("input", {
      cls: "nektar-sb-input",
      attr: { type: "text", placeholder: "Space (e.g. personal)" },
    });
    spIn.style.width = "100%";
    spIn.style.marginBottom = "4px";
    spIn.value = targetSpace;
    const zoneSel = box.createEl("select", { cls: "nektar-sb-input" });
    zoneSel.style.width = "100%";
    zoneSel.style.marginBottom = "4px";
    zoneSel.createEl("option", { text: "Context (private AI memory)", value: "context" });
    zoneSel.createEl("option", { text: "Public (safe to share)", value: "public" });
    const ta = box.createEl("textarea", {
      cls: "nektar-sb-input",
      attr: { rows: "3", placeholder: "Save a decision, preference, or note…" },
    });
    ta.style.width = "100%";
    const acts = box.createDiv({ cls: "nektar-sb-actions" });
    const btnSave = acts.createEl("button", { cls: "nektar-mini-btn", text: "Save" });
    btnSave.addEventListener("click", async () => {
      const txt = ta.value.trim();
      if (!txt) return;
      btnSave.disabled = true;
      try {
        await this.host.client.callRPC({
          op: "memory.add",
          space: spIn.value.trim() || "personal",
          zone: zoneSel.value,
          text: txt,
        });
        this.memoryAdding = false;
        new Notice("Saved Memory Fragment.");
        await this.render();
      } catch (err) {
        new Notice(`Save failed: ${(err as Error).message}`);
        btnSave.disabled = false;
      }
    });
  }

  private renderEditableMemoryCard(c: MemoryRPCCard): void {
    const zoneLabel = formatAccessLevel(c.zone);
    const row = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
    const top = row.createDiv({ cls: "nektar-sb-row-top" });
    top.createEl("strong", { text: `${c.space}#${c.seq}` });
    const badges = top.createDiv({ cls: "nektar-pm-badges" });
    badges.createSpan({ cls: `nektar-pill ${this.zonePillClass(zoneLabel)}`, text: zoneLabel });
    const whoText = c.authorLabel || c.author || (c.isHumanTruth ? "You" : "AI Agent");
    badges.createSpan({
      cls: `nektar-pill ${c.isHumanTruth ? "is-ok" : "is-muted"}`,
      text: whoText,
    });
    if (c.isHumanTruth) badges.createSpan({ cls: "nektar-pill is-warn", text: "Human" });
    const verBtn = badges.createEl("button", {
      cls: "nektar-mini-btn nektar-ver-btn",
      text: `v${c.version || 1}${c.hasHistory ? " ▾" : ""}`,
    });
    verBtn.title = "Inspect read-only version history & who said each version";
    verBtn.addEventListener("click", () => {
      void this.toggleCardHistory(c);
    });

    if (this.editingCardId === c.id) {
      const ta = row.createEl("textarea", { cls: "nektar-sb-input", attr: { rows: "4" } });
      ta.style.width = "100%";
      ta.style.marginTop = "6px";
      ta.value = c.text;
      const acts = row.createDiv({ cls: "nektar-sb-actions" });
      const btnCancel = acts.createEl("button", { cls: "nektar-mini-btn", text: "Cancel" });
      btnCancel.addEventListener("click", () => {
        this.editingCardId = null;
        void this.render();
      });
      const btnSave = acts.createEl("button", { cls: "nektar-mini-btn", text: "Save Human Edit" });
      btnSave.addEventListener("click", async () => {
        const nextText = ta.value.trim();
        if (!nextText) return;
        btnSave.disabled = true;
        try {
          await this.host.client.callRPC({
            op: "memory.edit",
            space: c.space,
            seq: c.seq,
            text: nextText,
          });
          this.editingCardId = null;
          new Notice(`Saved ${c.space}#${c.seq} (pinned as Human Truth).`);
          await this.render();
        } catch (err) {
          new Notice(`Edit failed: ${(err as Error).message}`);
          btnSave.disabled = false;
        }
      });
      return;
    }

    row.createDiv({ cls: "nektar-exp-snippet", text: c.text.slice(0, 220) });

    const acts = row.createDiv({ cls: "nektar-sb-actions" });
    acts.style.marginTop = "6px";
    acts.style.gap = "4px";
    const btnEdit = acts.createEl("button", { cls: "nektar-mini-btn", text: "Edit" });
    btnEdit.addEventListener("click", () => {
      this.editingCardId = c.id;
      void this.render();
    });

    const isPublic = c.zone === "public";
    const btnZone = acts.createEl("button", {
      cls: "nektar-mini-btn",
      text: isPublic ? "→ Context" : c.canMakePublic === false ? "Public 🔒" : "→ Public",
    });
    btnZone.addEventListener("click", async () => {
      if (!isPublic && c.canMakePublic === false) {
        new Notice(c.publicBlockReason || "Blocked: contains secret or [!LOCK] span.");
        return;
      }
      btnZone.disabled = true;
      try {
        await this.host.client.callRPC({
          op: "memory.set_zone",
          space: c.space,
          seq: c.seq,
          zone: isPublic ? "context" : "public",
        });
        await this.render();
      } catch (err) {
        new Notice(`Access Level switch blocked: ${(err as Error).message}`);
        btnZone.disabled = false;
      }
    });

    const btnDel = acts.createEl("button", { cls: "nektar-mini-btn", text: "Delete" });
    btnDel.addEventListener("click", async () => {
      btnDel.disabled = true;
      try {
        await this.host.client.callRPC({ op: "memory.delete", space: c.space, seq: c.seq });
        new Notice(`Deleted ${c.space}#${c.seq} from active Memory.`);
        await this.render();
      } catch (err) {
        new Notice(`Delete failed: ${(err as Error).message}`);
        btnDel.disabled = false;
      }
    });

    const btnHist = acts.createEl("button", {
      cls: "nektar-mini-btn",
      text: this.historyCardId === c.id ? "Hide History" : c.hasHistory ? `History (${c.version})` : "History",
    });
    btnHist.addEventListener("click", () => {
      void this.toggleCardHistory(c);
    });

    const btnLin = acts.createEl("button", { cls: "nektar-mini-btn", text: "Lineage →" });
    btnLin.addEventListener("click", () => {
      this.navigateToFragment(c.space, c.seq, false);
    });

    if (this.historyCardId === c.id) {
      this.renderReadOnlyHistoryBox(row, c);
    }
  }

  private async toggleCardHistory(c: MemoryRPCCard): Promise<void> {
    if (this.historyCardId === c.id) {
      this.historyCardId = null;
      this.historyNodes = [];
      this.historySelectedVer = 0;
      this.historyError = "";
      void this.render();
      return;
    }
    this.historyCardId = c.id;
    this.historyNodes = [];
    this.historySelectedVer = 0;
    this.historyError = "";
    try {
      const res = await this.host.client.callRPC<MemoryRPCHistoryResult>({
        op: "memory.history",
        space: c.space,
        seq: c.seq,
      });
      const list = Array.isArray(res.versions) ? res.versions : Array.isArray(res.history) ? res.history : [];
      this.historyNodes = list;
      this.historySelectedVer = list.length > 0 ? Number(list[list.length - 1].version || list.length) : 0;
    } catch (err) {
      this.historyError = (err as Error).message || "Failed to load history";
    }
    void this.render();
  }

  private renderReadOnlyHistoryBox(row: HTMLElement, c: MemoryRPCCard): void {
    const box = row.createDiv({ cls: "nektar-history-box" });
    const head = box.createDiv({ cls: "nektar-sb-row-top" });
    head.createEl("strong", { text: `Read-only History · ${c.space}#${c.seq}` });
    head.createSpan({ cls: "nektar-sb-meta", text: `${this.historyNodes.length} version(s)` });
    if (this.historyError) {
      box.createDiv({ cls: "nektar-muted-msg", text: `Error: ${this.historyError}` });
      return;
    }
    if (this.historyNodes.length === 0) {
      box.createDiv({ cls: "nektar-muted-msg", text: "No revision history recorded." });
      return;
    }
    const tabs = box.createDiv({ cls: "nektar-history-tabs" });
    for (const vn of this.historyNodes) {
      const authorShort = vn.authorLabel || vn.author || "Local";
      const isSelected = vn.version === this.historySelectedVer;
      const tab = tabs.createEl("button", {
        cls: `nektar-mini-btn nektar-hist-tab${isSelected ? " is-active" : ""}`,
        text: `v${vn.version} · ${authorShort}${vn.isActive ? " *" : ""}`,
      });
      tab.addEventListener("click", () => {
        this.historySelectedVer = vn.version;
        void this.render();
      });
    }
    const active =
      this.historyNodes.find((vn) => vn.version === this.historySelectedVer) ||
      this.historyNodes[this.historyNodes.length - 1];
    if (!active) return;

    const meta = box.createDiv({ cls: "nektar-sb-meta" });
    const who = active.authorLabel || active.author || "Local";
    const status = active.isActive ? "current" : "past version (read-only)";
    const when = active.createdAt ? new Date(active.createdAt * 1000).toLocaleString() : "";
    meta.setText(
      `v${active.version} · Who said it: ${who} · ${active.zoneLabel || active.zone} · #${active.seq} · ${status}${when ? ` · ${when}` : ""}`
    );

    const pre = box.createEl("pre", { cls: "nektar-code-block nektar-hist-text" });
    pre.textContent = active.text || "";

    if (active.diffSummary || active.hdp) {
      box.createDiv({
        cls: "nektar-sb-meta",
        text: `${active.diffSummary || ""}${active.hdp ? ` · HDP ${shortHash(active.hdp, 12)}` : ""}`,
      });
    }
    if (Array.isArray(active.diffLines) && active.diffLines.length > 0) {
      const diffBox = box.createDiv({ cls: "nektar-diff-lines" });
      for (const ln of active.diffLines) {
        const cls = ln.startsWith("+ ") ? "is-add" : ln.startsWith("- ") ? "is-del" : "";
        diffBox.createDiv({ cls: `nektar-diff-line ${cls}`, text: ln });
      }
    }
  }

  private async renderLegacyFragmentsFallback(space: string, gen: number): Promise<void> {
    const topBar = this.bodyEl.createDiv({ cls: "nektar-sb-actions" });
    topBar.createSpan({ cls: "nektar-sb-space", text: `Space: ${space}` });

    let data: FragmentListResult;
    try {
      data = await this.host.client.listFragments(space);
    } catch (err) {
      if (gen !== this.renderGen) return;
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: `Error: ${(err as Error).message}` });
      return;
    }
    if (gen !== this.renderGen) return;

    const countParts = [`${data.fragments.length} shown`];
    if (data.sealedCount > 0) countParts.push(`${data.sealedCount} sealed`);
    topBar.createSpan({ cls: "nektar-sb-meta", text: countParts.join(" · ") });

    for (const f of data.fragments) {
      const zoneLabel = formatAccessLevel(f.accessZone);
      if (zoneLabel === "Vault") continue;
      const row = this.bodyEl.createDiv({ cls: "nektar-sb-row is-clickable" });
      const top = row.createDiv({ cls: "nektar-sb-row-top" });
      top.createEl("strong", { text: `#${f.seq}` });
      top.createSpan({ cls: `nektar-pill ${this.zonePillClass(zoneLabel)}`, text: zoneLabel });
      if (f.visible && f.previewText) {
        row.createDiv({ cls: "nektar-exp-snippet", text: f.previewText.slice(0, 140) });
      }
      row.addEventListener("click", () => {
        this.navigateToFragment(f.space || space, f.seq, false);
      });
    }
  }

  private async renderFragmentExploreView(target: { space: string; seq: number }, gen: number): Promise<void> {
    const nav = this.bodyEl.createDiv({ cls: "nektar-exp-nav" });
    const btnList = nav.createEl("button", { cls: "nektar-mini-btn", text: "← List" });
    btnList.addEventListener("click", () => {
      this.exploreTarget = null;
      this.exploreHistory = [];
      void this.render();
    });
    if (this.exploreHistory.length > 0) {
      const btnBack = nav.createEl("button", { cls: "nektar-mini-btn", text: "← Back" });
      btnBack.addEventListener("click", () => {
        const prev = this.exploreHistory.pop() || null;
        this.exploreTarget = prev;
        void this.render();
      });
    }
    nav.createSpan({ cls: "nektar-sb-space", text: `${target.space}#${target.seq}` });

    let rep: FragmentExploreReport;
    try {
      rep = await this.host.client.exploreFragment(target.space, target.seq);
    } catch (err) {
      if (gen !== this.renderGen) return;
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: `Error: ${(err as Error).message}` });
      return;
    }
    if (gen !== this.renderGen) return;

    const r = rep.root || {
      space: rep.space || target.space,
      seq: rep.seq || target.seq,
      hdp: "",
      leaf: "",
      level: 0,
      domain: "",
      epoch: 1,
    };
    const rootZone = formatAccessLevel(r.zone, r.level);
    const rootCard = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
    const rootTop = rootCard.createDiv({ cls: "nektar-sb-row-top" });
    rootTop.createEl("strong", { text: `${r.space}#${r.seq}` });
    const badges = rootTop.createDiv({ cls: "nektar-pm-badges" });
    badges.createSpan({ cls: `nektar-pill ${this.zonePillClass(rootZone)}`, text: rootZone });
    if (r.forgotten) badges.createSpan({ cls: "nektar-pill is-err", text: "Deleted" });
    if (r.dangling) badges.createSpan({ cls: "nektar-pill is-warn", text: "Dangling" });
    if (r.anchorTxid) badges.createSpan({ cls: "nektar-pill is-ok", text: "BSV" });

    const grid = rootCard.createDiv({ cls: "nektar-kv-grid nektar-exp-kv" });
    this.addExplorerKV(grid, "Who said it", r.authorLabel || r.author || "Local");
    this.addExplorerKV(grid, "Version", `v${r.version || 1}${r.hasHistory ? " (has history)" : ""}`);
    this.addExplorerKV(grid, "Domain", r.domain || "general");
    this.addExplorerKV(grid, "Epoch", `E${r.epoch || 1}`);
    if (r.class) this.addExplorerKV(grid, "Class", r.class);
    if (r.path) this.addExplorerKV(grid, "Path", r.path);
    if (r.hdp) this.addExplorerKV(grid, "HDP", shortHash(r.hdp, 18), r.hdp);
    if (r.leaf) this.addExplorerKV(grid, "Leaf", shortHash(r.leaf, 18), r.leaf);
    if (r.commitHash) this.addExplorerKV(grid, "Commit", shortHash(r.commitHash, 14), r.commitHash);
    if (r.transitionHash) this.addExplorerKV(grid, "Transition", shortHash(r.transitionHash, 14), r.transitionHash);
    if (r.batchN) this.addExplorerKV(grid, "Batch", `#${r.batchN}`);
    if (r.anchorTxid) this.addExplorerKV(grid, "BSV txid", shortHash(r.anchorTxid, 18), r.anchorTxid);

    if (r.text) {
      const pre = rootCard.createEl("pre", { cls: "nektar-code-block" });
      pre.textContent = r.text.slice(0, 1200);
    } else if (rootZone === "Vault") {
      rootCard.createDiv({
        cls: "nektar-sb-meta",
        text: "Encrypted content stays hidden here. Reveal strictly in RAM from the Vault tab.",
      });
    }

    this.renderExploreNodeList("Ancestors", rep.ancestors);
    this.renderExploreNodeList("Descendants", rep.descendants);

    if (rep.backlinks.length > 0) {
      this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: `Backlinks (${rep.backlinks.length})` });
      for (const b of rep.backlinks) {
        const clickable = Number.isFinite(b.seq) && b.seq > 0 && Boolean(b.space);
        const row = this.bodyEl.createDiv({ cls: `nektar-sb-row${clickable ? " is-clickable" : ""}` });
        const top = row.createDiv({ cls: "nektar-sb-row-top" });
        top.createEl("strong", { text: `${b.space}#${b.seq}` });
        top.createSpan({ cls: "nektar-pill is-muted", text: b.kind || "backlink" });
        if (b.snippet) {
          row.createDiv({ cls: "nektar-exp-snippet", text: b.snippet.slice(0, 160) });
        }
        if (clickable) {
          row.addEventListener("click", () => this.navigateToFragment(b.space, b.seq, true));
        }
      }
    }

    if (rep.edges.length > 0) {
      this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: `Edges (${rep.edges.length})` });
      for (const e of rep.edges) {
        const row = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
        const top = row.createDiv({ cls: "nektar-sb-row-top" });
        top.createEl("code", {
          cls: "nektar-sb-code",
          text: `${e.fromSpace}#${e.fromSeq} —${e.kind}→ ${e.toSpace}#${e.toSeq}`,
        });
        if (e.dangling) top.createSpan({ cls: "nektar-pill is-warn", text: "Dangling" });
        if (e.targetHdp) row.createEl("code", { cls: "nektar-sb-code", text: `hdp:${shortHash(e.targetHdp, 14)}` });
      }
    }

    if (rep.receipts.length > 0) {
      this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: `Proofs (${rep.receipts.length})` });
      for (const rc of rep.receipts) {
        const row = this.bodyEl.createDiv({ cls: "nektar-sb-row is-clickable" });
        const top = row.createDiv({ cls: "nektar-sb-row-top" });
        top.createEl("code", { cls: "nektar-sb-code", text: shortHash(rc.receiptHash, 14) });
        if (rc.tier !== undefined) {
          const tz = formatAccessLevel(undefined, rc.tier);
          top.createSpan({ cls: `nektar-pill ${this.zonePillClass(tz)}`, text: tz });
        }
        row.createEl("code", { cls: "nektar-sb-code", text: shortHash(rc.token, 28) });
        row.title = "Click to copy proof token";
        row.addEventListener("click", async () => {
          await navigator.clipboard.writeText(rc.token);
          new Notice("Copied proof token.");
        });
      }
    }

    if (
      rep.ancestors.length === 0 &&
      rep.descendants.length === 0 &&
      rep.backlinks.length === 0 &&
      rep.edges.length === 0 &&
      rep.receipts.length === 0
    ) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "No lineage relations or backlinks recorded for this fragment." });
    }
  }

  private renderExploreNodeList(title: string, nodes: FragmentExploreNode[]): void {
    if (!nodes.length) return;
    this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: `${title} (${nodes.length})` });
    for (const n of nodes) {
      const clickable = Number.isFinite(n.seq) && n.seq > 0 && Boolean(n.space) && !n.dangling;
      const row = this.bodyEl.createDiv({ cls: `nektar-sb-row${clickable ? " is-clickable" : ""}` });
      const top = row.createDiv({ cls: "nektar-sb-row-top" });
      top.createEl("strong", { text: `${n.space}#${n.seq}` });
      const badges = top.createDiv({ cls: "nektar-pm-badges" });
      const relLabel = n.depth ? `${n.relation || "ref"} · d${n.depth}` : n.relation || "ref";
      badges.createSpan({ cls: "nektar-pill is-muted", text: relLabel });
      if (n.level !== undefined) {
        const z = formatAccessLevel(undefined, n.level);
        badges.createSpan({ cls: `nektar-pill ${this.zonePillClass(z)}`, text: z });
      }
      if (n.dangling) badges.createSpan({ cls: "nektar-pill is-warn", text: "Dangling" });
      if (n.forgotten) badges.createSpan({ cls: "nektar-pill is-err", text: "Deleted" });

      const metaParts = [n.domain || "general", `E${n.epoch || 1}`];
      if (n.path) metaParts.push(n.path);
      row.createDiv({ cls: "nektar-sb-meta", text: metaParts.join(" · ") });
      if (n.hdp) row.createEl("code", { cls: "nektar-sb-code", text: `hdp:${shortHash(n.hdp, 14)}` });
      if (n.snippet) row.createDiv({ cls: "nektar-exp-snippet", text: n.snippet.slice(0, 160) });
      if (clickable) {
        row.addEventListener("click", () => this.navigateToFragment(n.space, n.seq, true));
      }
    }
  }

  private addExplorerKV(grid: HTMLElement, label: string, display: string, title?: string): void {
    grid.createDiv({ cls: "nektar-kv-label", text: label });
    const val = grid.createDiv({ cls: "nektar-kv-val" });
    const el = val.createEl("code", { text: display });
    if (title) el.title = title;
  }

  private async renderVaultTab(defaultSpace: string): Promise<void> {
    const topBar = this.bodyEl.createDiv({ cls: "nektar-sb-actions" });
    topBar.createSpan({ cls: "nektar-sb-meta", text: "Separated from AI Memory · RAM-only 30s reveal" });
    const btnAdd = topBar.createEl("button", { cls: "nektar-mini-btn", text: this.vaultAdding ? "Close" : "+ Secret" });
    btnAdd.addEventListener("click", () => {
      this.vaultAdding = !this.vaultAdding;
      void this.render();
    });

    if (this.vaultAdding) {
      const box = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
      const nameIn = box.createEl("input", {
        cls: "nektar-sb-input",
        attr: { type: "text", placeholder: "Secret name (e.g. STRIPE_API_KEY)" },
      });
      nameIn.style.width = "100%";
      nameIn.style.marginBottom = "4px";
      const spIn = box.createEl("input", {
        cls: "nektar-sb-input",
        attr: { type: "text", placeholder: "Space" },
      });
      spIn.style.width = "100%";
      spIn.style.marginBottom = "4px";
      spIn.value = this.vaultSpaceFilter || defaultSpace || "personal";
      const valIn = box.createEl("input", {
        cls: "nektar-sb-input",
        attr: { type: "password", placeholder: "Secret value…" },
      });
      valIn.style.width = "100%";
      const acts = box.createDiv({ cls: "nektar-sb-actions" });
      const btnSave = acts.createEl("button", { cls: "nektar-mini-btn", text: "Seal in Vault" });
      btnSave.addEventListener("click", async () => {
        if (!nameIn.value.trim() || !valIn.value) return;
        btnSave.disabled = true;
        try {
          await this.host.client.callRPC({
            op: "vault.add",
            space: spIn.value.trim() || "personal",
            name: nameIn.value.trim(),
            value: valIn.value,
          });
          this.vaultAdding = false;
          new Notice("Sealed secret in Vault.");
          await this.render();
        } catch (err) {
          new Notice(`Vault add failed: ${(err as Error).message}`);
          btnSave.disabled = false;
        }
      });
    }

    let rpcVault: VaultRPCListResult | null = null;
    try {
      rpcVault = await this.host.client.callRPC<VaultRPCListResult>({
        op: "vault.list",
        space: this.vaultSpaceFilter,
      });
    } catch {
      rpcVault = null;
    }

    if (rpcVault && Array.isArray(rpcVault.items)) {
      if (rpcVault.items.length === 0) {
        this.bodyEl.createDiv({
          cls: "nektar-muted-msg",
          text: "No secrets in Vault yet. Add a named secret above or wrap text in > [!LOCK].",
        });
        return;
      }
      for (const it of rpcVault.items) {
        this.renderUnifiedVaultCard(it);
      }
      return;
    }

    // Legacy fallback if daemon predates POST /v1/rpc
    let items: LockedVaultItem[] = [];
    try {
      items = await this.host.client.listLockedItems(defaultSpace);
    } catch (err) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: `Error: ${(err as Error).message}` });
      return;
    }
    for (const it of items) {
      const wrap = this.bodyEl.createDiv({ cls: "nektar-sb-vault-item" });
      if (it.path) wrap.createDiv({ cls: "nektar-sb-path-label", text: it.path });
      wrap.appendChild(buildLockedCardElement(this.host.lockedDeps, it.space, it.seq, it.ehShort));
    }
  }

  private renderUnifiedVaultCard(it: VaultRPCSecretItem): void {
    const row = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
    const top = row.createDiv({ cls: "nektar-sb-row-top" });
    top.createEl("strong", { text: it.name });
    top.createSpan({
      cls: "nektar-pill is-zone-locked",
      text: it.kind === "door" ? it.handle || `bsecret://${it.name}` : `${it.space}#${it.seq || 0}`,
    });
    if (this.revealedSecretId === it.id) {
      const pre = row.createEl("pre", { cls: "nektar-code-block" });
      pre.textContent = this.revealedSecretVal;
    }
    const acts = row.createDiv({ cls: "nektar-sb-actions" });
    acts.style.gap = "4px";
    const isRev = this.revealedSecretId === it.id;
    const btnRev = acts.createEl("button", { cls: "nektar-mini-btn", text: isRev ? "Hide" : "Reveal 30s" });
    btnRev.addEventListener("click", async () => {
      if (isRev) {
        this.clearVaultReveal();
        await this.render();
        return;
      }
      btnRev.disabled = true;
      try {
        const res = await this.host.client.callRPC<{ value?: string }>({
          op: "vault.reveal",
          kind: it.kind,
          space: it.space,
          name: it.name,
          seq: it.seq || 0,
        });
        this.clearVaultReveal();
        this.revealedSecretId = it.id;
        this.revealedSecretVal = String(res.value || "");
        this.revealTimer = setTimeout(() => {
          this.clearVaultReveal();
          void this.render();
        }, 30_000);
        await this.render();
      } catch (err) {
        new Notice(`Reveal failed: ${(err as Error).message}`);
        btnRev.disabled = false;
      }
    });
    if (it.handle) {
      const btnHandle = acts.createEl("button", { cls: "nektar-mini-btn", text: "Copy Handle" });
      btnHandle.addEventListener("click", async () => {
        await navigator.clipboard.writeText(it.handle!);
        new Notice(`Copied ${it.handle}`);
      });
    }
    const btnShred = acts.createEl("button", { cls: "nektar-mini-btn", text: "Shred" });
    btnShred.addEventListener("click", async () => {
      btnShred.disabled = true;
      try {
        await this.host.client.callRPC({
          op: "vault.shred",
          kind: it.kind,
          space: it.space,
          name: it.name,
          seq: it.seq || 0,
        });
        if (this.revealedSecretId === it.id) this.clearVaultReveal();
        new Notice(`Shredded ${it.name} from Vault.`);
        await this.render();
      } catch (err) {
        new Notice(`Shred failed: ${(err as Error).message}`);
        btnShred.disabled = false;
      }
    });
  }

  private async renderBranchesTab(space: string): Promise<void> {
    let branches: SpaceBranchInfo[] = [];
    let commits: SpaceCommitInfo[] = [];
    try {
      [branches, commits] = await Promise.all([
        this.host.client.listBranches(space),
        this.host.client.listCommits(space, "main"),
      ]);
    } catch (err) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: `Error: ${(err as Error).message}` });
      return;
    }

    this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: `Branches (${branches.length})` });
    for (const b of branches) {
      const row = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
      const top = row.createDiv({ cls: "nektar-sb-row-top" });
      top.createEl("strong", { text: b.branch });
      top.createEl("code", { cls: "nektar-sb-code", text: shortHash(b.headCommit, 10) });
      if (b.branch !== "main") {
        const btnDiff = top.createEl("button", { cls: "nektar-mini-btn", text: "Diff vs main" });
        btnDiff.addEventListener("click", async () => {
          try {
            this.diffBranch = b.branch;
            this.diffCache = await this.host.client.diffBranches(space, "main", b.branch);
            await this.render();
          } catch (err) {
            new Notice(`Diff failed: ${(err as Error).message}`);
          }
        });
      }
    }

    if (this.diffBranch && this.diffCache) {
      this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: `Diff: main → ${this.diffBranch}` });
      if (this.diffCache.length === 0) {
        this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "No differences." });
      }
      for (const ch of this.diffCache) {
        const box = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
        box.createEl("strong", { text: `${ch.kind.toUpperCase()} · ${ch.path}` });
        if (ch.toText) {
          const pre = box.createEl("pre", { cls: "nektar-code-block" });
          pre.textContent = ch.toText.slice(0, 800);
        }
      }
    }

    this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: `Recent Commits (main)` });
    for (const c of commits.slice(0, 12)) {
      const row = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
      const top = row.createDiv({ cls: "nektar-sb-row-top" });
      top.createEl("code", { cls: "nektar-sb-code", text: shortHash(c.commitHash, 12) });
      if (c.anchorTxid) {
        top.createSpan({ cls: "nektar-pill is-ok", text: "✓ BSV" });
      }
      if (c.message) {
        row.createDiv({ cls: "nektar-sb-meta", text: c.message });
      }
    }
  }

  private async renderRulesTab(): Promise<void> {
    let data: { configured: boolean; rulebooks: RulebookSchemaSummary[]; warning?: string };
    try {
      data = await this.host.client.listJudgeRules();
    } catch (err) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: `Error: ${(err as Error).message}` });
      return;
    }
    if (!data.configured) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "Nektar Rules not connected. Run `nektar up`." });
      return;
    }
    if (data.warning) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: data.warning });
    }
    const books = data.rulebooks || [];
    if (books.length === 0) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "No active Rules (Public / Context) found." });
      return;
    }
    for (const rb of books) {
      const card = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
      const top = card.createDiv({ cls: "nektar-sb-row-top" });
      top.createEl("strong", { text: rb.shard });
      top.createSpan({ cls: "nektar-sb-meta", text: `${rb.factCount}f · ${rb.ruleCount}r · E${rb.currentEpoch}` });
      if (rb.prohibitions?.length) {
        card.createDiv({ cls: "nektar-sb-meta", text: `Public Bans: ${rb.prohibitions.join(", ")}` });
      }
      if (rb.rulesByTier) {
        const lines: string[] = [];
        for (const tier of Object.keys(rb.rulesByTier).sort((a, b) => Number(a) - Number(b))) {
          for (const clause of rb.rulesByTier[tier] || []) {
            const tNum = Number(tier);
            const zone = tNum === 0 ? "Public" : tNum <= 25 ? "Context" : "Vault";
            lines.push(`% [${zone}] ${clause}`);
          }
        }
        if (lines.length > 0) {
          const pre = card.createEl("pre", { cls: "nektar-code-block" });
          pre.textContent = lines.join("\n");
        }
      }
    }
  }

  private addStat(grid: HTMLElement, val: string, label: string): void {
    const box = grid.createDiv({ cls: "nektar-stat-box" });
    box.createDiv({ cls: "nektar-stat-val", text: val });
    box.createDiv({ cls: "nektar-stat-lbl", text: label });
  }
}
