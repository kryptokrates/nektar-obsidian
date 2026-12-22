import { App, Modal, Notice } from "obsidian";
import type { NektarClient } from "./client";
import { formatFinalityShort, shortHash } from "./parsers";
import type { ReceiptProofOverlay, RulebookSchemaSummary, SectionProofOverlay } from "./types";

export class ProofInspectorModal extends Modal {
  private titleText: string;
  private section?: SectionProofOverlay;
  private receipt?: ReceiptProofOverlay;
  private truthNote: string;
  private client: NektarClient;

  constructor(
    app: App,
    client: NektarClient,
    opts: {
      title: string;
      section?: SectionProofOverlay;
      receipt?: ReceiptProofOverlay;
      truthNote: string;
    }
  ) {
    super(app);
    this.client = client;
    this.titleText = opts.title;
    this.section = opts.section;
    this.receipt = opts.receipt;
    this.truthNote = opts.truthNote;
  }

  onOpen(): void {
    this.titleEl.setText(this.titleText);
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nektar-modal");

    if (this.section) {
      this.renderSectionProof(contentEl, this.section);
    }
    if (this.receipt) {
      void this.renderReceiptProof(contentEl, this.receipt);
    }
  }

  private renderSectionProof(root: HTMLElement, s: SectionProofOverlay): void {
    const head = root.createDiv({ cls: "nektar-pm-head" });
    head.createEl("h3", { cls: "nektar-pm-title", text: s.heading || s.slug });
    const badges = head.createDiv({ cls: "nektar-pm-badges" });
    const isOk = s.status === "verified";
    badges.createSpan({
      cls: `nektar-pill ${isOk ? "is-ok" : s.status === "modified" ? "is-warn" : "is-muted"}`,
      text: isOk ? "Verified" : s.status === "modified" ? "Edited locally" : "Uncommitted",
    });
    badges.createSpan({
      cls: `nektar-pill ${s.finality === "block_settled" || s.finality === "mempool_accepted" ? "is-ok" : "is-muted"}`,
      text: formatFinalityShort(s.finality),
    });

    root.createEl("p", {
      cls: "nektar-pm-summary",
      text: isOk
        ? `This section matches its committed Nektar snapshot (${s.path}, lines ${s.lineStart}–${s.lineEnd}).`
        : `This section has local edits since snapshot #${s.seq || "?"} (${s.path}).`,
    });

    const details = root.createEl("details", { cls: "nektar-details" });
    details.createEl("summary", { text: "Cryptographic details" });
    const grid = details.createDiv({ cls: "nektar-kv-grid" });
    if (s.seq) this.addKV(grid, "Fragment", `#${s.seq}`);
    if (s.commitHash) this.addKV(grid, "Git commit", s.commitHash, true);
    if (s.hdp) this.addKV(grid, "Content HDP", s.hdp, true);
    if (s.leaf) this.addKV(grid, "Merkle leaf", s.leaf, true);
    if (s.anchorTxid) this.addKV(grid, "BSV txid", s.anchorTxid, true);
    if (s.batchN) this.addKV(grid, "Anchor batch", `#${s.batchN}`);
    if (this.truthNote) {
      details.createDiv({ cls: "nektar-truth-note", text: this.truthNote });
    }
  }

  private async renderReceiptProof(root: HTMLElement, r: ReceiptProofOverlay): Promise<void> {
    const head = root.createDiv({ cls: "nektar-pm-head" });
    const vCls = !r.ok
      ? "is-err"
      : r.verdict === "DENIED"
        ? "is-err"
        : r.verdict === "UNPROVABLE"
          ? "is-warn"
          : "is-ok";

    const badges = head.createDiv({ cls: "nektar-pm-badges" });
    badges.createSpan({
      cls: `nektar-pill ${vCls}`,
      text: r.ok ? r.verdict : "INVALID",
    });
    if (r.finality) {
      badges.createSpan({
        cls: `nektar-pill ${r.finality === "block_settled" || r.finality === "mempool_accepted" ? "is-ok" : "is-muted"}`,
        text: formatFinalityShort(r.finality),
      });
    }
    if (r.shard) {
      badges.createSpan({ cls: "nektar-pill is-muted", text: r.shard });
    }

    // 1. Human-readable decision statement
    const decisionLine = (r.answer || r.traceText?.split("\n")[0] || "").replace(/^(PROVEN|DENIED|UNPROVABLE):\s*/i, "").trim();
    if (decisionLine) {
      root.createDiv({ cls: "nektar-pm-decision", text: decisionLine });
    }

    // 2. The Rulebook & Active Rules behind this decision (the centerpiece!)
    const rbSection = root.createDiv({ cls: "nektar-pm-rulebook" });
    if (r.shard) {
      rbSection.createDiv({ cls: "nektar-pm-loading", text: `Loading rulebook "${r.shard}"…` });
      try {
        const res = await this.client.listJudgeRules();
        const match = (res.rulebooks || []).find(
          (b) => b.shard.toLowerCase() === r.shard!.toLowerCase()
        );
        rbSection.empty();
        if (match) {
          this.renderRulebookCard(rbSection, match);
        } else {
          rbSection.createDiv({
            cls: "nektar-muted-msg",
            text: `Rulebook "${r.shard}" is not listed under Public / Working Memory rules.`,
          });
        }
      } catch {
        rbSection.empty();
      }
    }

    // 3. Collapsed technical/cryptographic details (zero visual bloat by default)
    const details = root.createEl("details", { cls: "nektar-details" });
    details.createEl("summary", { text: "Cryptographic details" });
    const grid = details.createDiv({ cls: "nektar-kv-grid" });
    this.addKV(grid, "Token", r.token, true);
    if (r.receiptHash) this.addKV(grid, "Receipt hash", r.receiptHash, true);
    if (r.reason) this.addKV(grid, "Verification", r.reason);
    if (r.citationsChecked !== undefined) {
      this.addKV(
        grid,
        "Proof depth",
        `${r.derivationsVerified || 0} derivation(s) · ${r.citationsChecked} citation(s) (${r.citationsMined || 0} mined)`
      );
    }
    if (this.truthNote) {
      details.createDiv({ cls: "nektar-truth-note", text: this.truthNote });
    }

    // 4. Clean flat footer actions
    const actions = root.createDiv({ cls: "nektar-modal-actions" });
    const btnCopy = actions.createSpan({ cls: "nektar-act is-ghost", text: "Copy token" });
    btnCopy.setAttribute("role", "button");
    btnCopy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(r.token);
      new Notice("Copied receipt token.");
    });

    const btnReverify = actions.createSpan({ cls: "nektar-act is-primary", text: "Re-verify" });
    btnReverify.setAttribute("role", "button");
    let verifying = false;
    btnReverify.addEventListener("click", async () => {
      if (verifying) return;
      verifying = true;
      btnReverify.classList.add("is-busy");
      try {
        const fresh = await this.client.verifyToken(r.token);
        const ok = Boolean(fresh.ok);
        new Notice(ok ? `Verified OK (${shortHash(r.token, 18)})` : `Failed: ${String(fresh.reason || "invalid")}`);
      } catch (err) {
        new Notice(`Verify error: ${(err as Error).message}`);
      } finally {
        verifying = false;
        btnReverify.classList.remove("is-busy");
      }
    });
  }

  private renderRulebookCard(root: HTMLElement, rb: RulebookSchemaSummary): void {
    const hdr = root.createDiv({ cls: "nektar-pm-rb-head" });
    hdr.createSpan({ cls: "nektar-pm-rb-name", text: `Rulebook · ${rb.shard}` });
    hdr.createSpan({
      cls: "nektar-sb-meta",
      text: `${rb.factCount} facts · ${rb.ruleCount} rules · Epoch ${rb.currentEpoch}`,
    });

    if (rb.rulesByTier) {
      const tiers = Object.keys(rb.rulesByTier).sort((a, b) => Number(a) - Number(b));
      const rulesList = root.createDiv({ cls: "nektar-pm-rules" });
      for (const t of tiers) {
        const tNum = Number(t);
        const isBan = tNum === 0;
        const zone = isBan ? "Public" : tNum <= 25 ? "Working Memory" : "Locked Vault";
        for (const clause of rb.rulesByTier[t] || []) {
          const row = rulesList.createDiv({ cls: "nektar-pm-rule-row" });
          row.createSpan({
            cls: `nektar-pm-tier ${isBan ? "is-ban" : ""}`,
            text: isBan ? "Ban (Public)" : `Rule (${zone})`,
          });
          row.createEl("code", { cls: "nektar-pm-clause", text: clause });
        }
      }
    }
  }

  private addKV(grid: HTMLElement, label: string, value: string, copyable = false): void {
    grid.createDiv({ cls: "nektar-kv-label", text: label });
    const valEl = grid.createDiv({ cls: "nektar-kv-val" });
    valEl.createEl("code", { text: value });
    if (copyable) {
      const btn = valEl.createSpan({ cls: "nektar-act is-ghost", text: "Copy" });
      btn.setAttribute("role", "button");
      btn.addEventListener("click", async () => {
        await navigator.clipboard.writeText(value);
        new Notice(`Copied ${label}.`);
      });
    }
  }
}

export class UnlockConfirmModal extends Modal {
  private targetLabel: string;
  private onConfirm: () => Promise<void>;

  constructor(app: App, targetLabel: string, onConfirm: () => Promise<void>) {
    super(app);
    this.targetLabel = targetLabel;
    this.onConfirm = onConfirm;
  }

  onOpen(): void {
    this.titleEl.setText("Unlock secret back to Markdown?");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nektar-modal");
    contentEl.createEl("h3", { text: "Unlock secret back to Markdown?" });
    contentEl.createEl("p", {
      cls: "nektar-pm-summary",
      text: `This replaces the encrypted block in "${this.targetLabel}" with plain Markdown on disk.`,
    });
    const actions = contentEl.createDiv({ cls: "nektar-modal-actions" });
    const btnCancel = actions.createSpan({ cls: "nektar-act is-ghost", text: "Cancel" });
    btnCancel.setAttribute("role", "button");
    btnCancel.addEventListener("click", () => this.close());
    const btnYes = actions.createSpan({ cls: "nektar-act is-danger", text: "Yes, unlock to .md" });
    btnYes.setAttribute("role", "button");
    btnYes.addEventListener("click", async () => {
      btnYes.classList.add("is-busy");
      try {
        await this.onConfirm();
        this.close();
      } catch (err) {
        new Notice(`Unlock failed: ${(err as Error).message}`);
        btnYes.classList.remove("is-busy");
      }
    });
  }
}
