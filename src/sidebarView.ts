import { ItemView, Notice, WorkspaceLeaf } from "obsidian";
import type { NektarClient } from "./client";
import { buildLockedCardElement, LockedCardDeps } from "./lockedWidget";
import { formatFinalityShort, shortHash } from "./parsers";
import { ProofInspectorModal } from "./proofModal";
import type {
  LockedVaultItem,
  NoteProofOverlay,
  RulebookSchemaSummary,
  SpaceBranchInfo,
  SpaceCommitInfo,
  SpaceDiffChange,
} from "./types";

export const NEKTAR_VIEW_TYPE = "nektar-inspector-view";

type TabId = "proofs" | "vault" | "branches" | "rules";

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
    for (const [id, btn] of this.tabButtons.entries()) {
      btn.toggleClass("is-active", id === this.activeTab);
    }
    this.bodyEl.empty();

    const space = this.host.getActiveSpace();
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
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "Nektar Immune System not connected. Run `nektar up`." });
      return;
    }
    if (data.warning) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: data.warning });
    }
    const books = data.rulebooks || [];
    if (books.length === 0) {
      this.bodyEl.createDiv({ cls: "nektar-muted-msg", text: "No active rulebooks (Public / Working Memory) found." });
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
