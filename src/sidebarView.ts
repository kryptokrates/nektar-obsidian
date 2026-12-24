import { ItemView, Notice, WorkspaceLeaf } from "obsidian";
import type { NektarClient } from "./client";
import { buildLockedCardElement, LockedCardDeps } from "./lockedWidget";
import { formatAccessZone, formatFinalityShort, shortHash } from "./parsers";
import { ProofInspectorModal } from "./proofModal";
import type {
  FragmentExploreNode,
  FragmentExploreReport,
  FragmentListResult,
  LockedVaultItem,
  NoteProofOverlay,
  RulebookSchemaSummary,
  SpaceBranchInfo,
  SpaceCommitInfo,
  SpaceDiffChange,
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
      { id: "fragments", label: "Fragments" },
      { id: "vault", label: "Vault" },
      { id: "branches", label: "Branches" },
      { id: "rules", label: "Rules" },
    ];
    for (const d of defs) {
      const btn = tabs.createEl("button", { cls: "nektar-sb-tab", text: d.label });
      btn.addEventListener("click", () => {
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
    if (!space && this.activeTab !== "rules") {
      const box = this.bodyEl.createDiv({ cls: "nektar-empty-card" });
      box.createEl("p", {
        text: "No matching Nektar Space found yet (fragments stay source of truth). Ingest this folder or set a Space in plugin settings.",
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
        await this.renderFragmentsTab(space!, gen);
        break;
      case "vault":
        await this.renderVaultTab(space!);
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
    this.addStat(stats, String(ov.summary.verifiedReceipts), "Receipts");

    if (ov.receipts.length > 0) {
      this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: "Inline Receipts (nektarr1.*)" });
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
            title: r.ok ? `Receipt Proof · ${r.verdict}` : "Invalid Nektar Receipt",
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

  private zonePillClass(zoneLabel: string): string {
    if (zoneLabel === "Locked Vault") return "is-zone-locked";
    if (zoneLabel === "Working Memory") return "is-zone-working";
    return "is-ok";
  }

  private async renderFragmentsTab(space: string, gen: number): Promise<void> {
    if (this.exploreTarget) {
      await this.renderFragmentExploreView(this.exploreTarget, gen);
      return;
    }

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

    if (data.fragments.length === 0) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "No fragments recorded in this Space yet." });
      return;
    }

    for (const f of data.fragments) {
      const zoneLabel = formatAccessZone(f.accessZone);
      const row = this.bodyEl.createDiv({ cls: "nektar-sb-row is-clickable" });
      const top = row.createDiv({ cls: "nektar-sb-row-top" });
      top.createEl("strong", { text: `#${f.seq}` });
      top.createSpan({ cls: `nektar-pill ${this.zonePillClass(zoneLabel)}`, text: zoneLabel });

      const metaParts = [f.domain || "general", `E${f.epoch || 1}`];
      if (f.path) metaParts.push(f.path);
      row.createDiv({ cls: "nektar-sb-meta", text: metaParts.join(" · ") });

      if (f.hdp) {
        row.createEl("code", { cls: "nektar-sb-code", text: `hdp:${shortHash(f.hdp, 16)}` });
      }
      if (f.visible && f.previewText) {
        row.createDiv({ cls: "nektar-exp-snippet", text: f.previewText.slice(0, 140) });
      } else if (!f.visible && f.sealReason) {
        row.createDiv({ cls: "nektar-sb-meta", text: f.sealReason });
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
    const rootZone = formatAccessZone(r.zone, r.level);
    const rootCard = this.bodyEl.createDiv({ cls: "nektar-sb-row" });
    const rootTop = rootCard.createDiv({ cls: "nektar-sb-row-top" });
    rootTop.createEl("strong", { text: `${r.space}#${r.seq}` });
    const badges = rootTop.createDiv({ cls: "nektar-pm-badges" });
    badges.createSpan({ cls: `nektar-pill ${this.zonePillClass(rootZone)}`, text: rootZone });
    if (r.forgotten) badges.createSpan({ cls: "nektar-pill is-err", text: "Deleted" });
    if (r.dangling) badges.createSpan({ cls: "nektar-pill is-warn", text: "Dangling" });
    if (r.anchorTxid) badges.createSpan({ cls: "nektar-pill is-ok", text: "BSV" });

    const grid = rootCard.createDiv({ cls: "nektar-kv-grid nektar-exp-kv" });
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
    } else if (rootZone === "Locked Vault") {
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
      this.bodyEl.createEl("h4", { cls: "nektar-sb-subhead", text: `Receipts (${rep.receipts.length})` });
      for (const rc of rep.receipts) {
        const row = this.bodyEl.createDiv({ cls: "nektar-sb-row is-clickable" });
        const top = row.createDiv({ cls: "nektar-sb-row-top" });
        top.createEl("code", { cls: "nektar-sb-code", text: shortHash(rc.receiptHash, 14) });
        if (rc.tier !== undefined) {
          const tz = formatAccessZone(undefined, rc.tier);
          top.createSpan({ cls: `nektar-pill ${this.zonePillClass(tz)}`, text: tz });
        }
        row.createEl("code", { cls: "nektar-sb-code", text: shortHash(rc.token, 28) });
        row.title = "Click to copy receipt token";
        row.addEventListener("click", async () => {
          await navigator.clipboard.writeText(rc.token);
          new Notice("Copied receipt token.");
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
        const z = formatAccessZone(undefined, n.level);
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

  private async renderVaultTab(space: string): Promise<void> {
    this.bodyEl.createEl("p", {
      cls: "nektar-muted-msg",
      text: "Locked Vault encrypted items in this Space (including diskless secrets). Decrypted strictly in RAM.",
    });
    let items: LockedVaultItem[] = [];
    try {
      items = await this.host.client.listLockedItems(space);
    } catch (err) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: `Error: ${(err as Error).message}` });
      return;
    }
    if (items.length === 0) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "No encrypted secrets in this Space yet. Wrap text in > [!LOCK] to seal it." });
      return;
    }
    for (const it of items) {
      const wrap = this.bodyEl.createDiv({ cls: "nektar-sb-vault-item" });
      if (it.path) {
        wrap.createDiv({ cls: "nektar-sb-path-label", text: it.path });
      }
      wrap.appendChild(buildLockedCardElement(this.host.lockedDeps, it.space, it.seq, it.ehShort));
    }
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
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "No active Rules (Public / Working Memory) found." });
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
            const zone = tNum === 0 ? "Public" : tNum <= 25 ? "Working Memory" : "Locked Vault";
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
