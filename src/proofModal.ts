import { App, Modal, Notice } from "obsidian";
import type { NektarClient } from "./client";
import { formatFinalityShort, shortHash } from "./parsers";
import type { ReceiptProofOverlay, SectionProofOverlay } from "./types";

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
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nektar-modal");

    contentEl.createEl("h2", { text: this.titleText });

    if (this.section) {
      this.renderSectionProof(contentEl, this.section);
    }
    if (this.receipt) {
      this.renderReceiptProof(contentEl, this.receipt);
    }

    if (this.truthNote) {
      const noteBox = contentEl.createDiv({ cls: "nektar-truth-note" });
      noteBox.createEl("strong", { text: "Epistemic Boundary: " });
      noteBox.createSpan({ text: this.truthNote });
    }
  }

  private renderSectionProof(root: HTMLElement, s: SectionProofOverlay): void {
    const badgeRow = root.createDiv({ cls: "nektar-modal-badges" });
    const statusCls =
      s.status === "verified" ? "is-ok" : s.status === "modified" ? "is-warn" : "is-muted";
    badgeRow.createSpan({
      cls: `nektar-pill ${statusCls}`,
      text: s.status === "verified" ? "✓ Matches Committed Hash" : s.status === "modified" ? "● Uncommitted Local Edit" : "Not Committed Yet",
    });
    badgeRow.createSpan({
      cls: `nektar-pill ${s.finality === "block_settled" || s.finality === "mempool_accepted" ? "is-ok" : "is-muted"}`,
      text: formatFinalityShort(s.finality),
    });

    const grid = root.createDiv({ cls: "nektar-kv-grid" });
    this.addKV(grid, "Section Path", s.path);
    this.addKV(grid, "Lines", `${s.lineStart}–${s.lineEnd}`);
    if (s.seq) this.addKV(grid, "Fragment Seq", `#${s.seq}`);
    if (s.commitHash) this.addKV(grid, "Git Commit", s.commitHash, true);
    if (s.hdp) this.addKV(grid, "Content HDP", s.hdp, true);
    if (s.leaf) this.addKV(grid, "Merkle Leaf", s.leaf, true);
    if (s.anchorTxid) this.addKV(grid, "BSV Anchor TxID", s.anchorTxid, true);
    if (s.batchN) this.addKV(grid, "Anchor Batch", `#${s.batchN}`);
  }

  private renderReceiptProof(root: HTMLElement, r: ReceiptProofOverlay): void {
    const badgeRow = root.createDiv({ cls: "nektar-modal-badges" });
    const vCls = !r.ok
      ? "is-err"
      : r.verdict === "DENIED"
        ? "is-err"
        : r.verdict === "UNPROVABLE"
          ? "is-warn"
          : "is-ok";
    badgeRow.createSpan({
      cls: `nektar-pill ${vCls}`,
      text: r.ok ? `✓ ${r.verdict}` : "⚠ INVALID RECEIPT",
    });
    if (r.finality) {
      badgeRow.createSpan({
        cls: `nektar-pill ${r.finality === "block_settled" || r.finality === "mempool_accepted" ? "is-ok" : "is-muted"}`,
        text: formatFinalityShort(r.finality),
      });
    }

    const grid = root.createDiv({ cls: "nektar-kv-grid" });
    this.addKV(grid, "Receipt Token", r.token, true);
    if (r.reason) this.addKV(grid, "Verifier Note", r.reason);
    if (r.receiptHash) this.addKV(grid, "Receipt Hash", r.receiptHash, true);
    if (r.derivationsVerified !== undefined) {
      this.addKV(grid, "Derivations Verified", String(r.derivationsVerified));
    }
    if (r.citationsChecked !== undefined) {
      this.addKV(
        grid,
        "Citations",
        `${r.citationsChecked} checked · ${r.citationsMined || 0} mined · ${r.citationsBroadcast || 0} broadcast`
      );
    }
    if (r.traceText) {
      const pre = root.createEl("pre", { cls: "nektar-code-block" });
      pre.textContent = r.traceText;
    }

    const actions = root.createDiv({ cls: "nektar-modal-actions" });
    const btnCopy = actions.createEl("button", { text: "Copy Receipt Token" });
    btnCopy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(r.token);
      new Notice("Copied nektarr1.* receipt token.");
    });

    const btnReverify = actions.createEl("button", { cls: "mod-cta", text: "Re-verify Offline Now" });
    btnReverify.addEventListener("click", async () => {
      btnReverify.disabled = true;
      try {
        const fresh = await this.client.verifyToken(r.token);
        const ok = Boolean(fresh.ok);
        new Notice(ok ? `Verified OK (${shortHash(r.token, 20)})` : `Verification FAILED: ${String(fresh.reason || "invalid")}`);
      } catch (err) {
        new Notice(`Verify error: ${(err as Error).message}`);
      } finally {
        btnReverify.disabled = false;
      }
    });
  }

  private addKV(grid: HTMLElement, label: string, value: string, copyable = false): void {
    grid.createDiv({ cls: "nektar-kv-label", text: label });
    const valEl = grid.createDiv({ cls: "nektar-kv-val" });
    valEl.createEl("code", { text: value });
    if (copyable) {
      const btn = valEl.createEl("button", { cls: "nektar-mini-btn", text: "Copy" });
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
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nektar-modal");
    contentEl.createEl("h3", { text: "Unlock secret back to Markdown?" });
    contentEl.createEl("p", {
      text: `This will replace the encrypted [!LOCKED] block in "${this.targetLabel}" with plain readable Markdown on disk. It will become visible to file sync tools until locked again.`,
    });
    const actions = contentEl.createDiv({ cls: "nektar-modal-actions" });
    const btnCancel = actions.createEl("button", { text: "Cancel" });
    btnCancel.addEventListener("click", () => this.close());
    const btnYes = actions.createEl("button", { cls: "mod-warning", text: "Yes, Unlock to .md" });
    btnYes.addEventListener("click", async () => {
      btnYes.disabled = true;
      try {
        await this.onConfirm();
        this.close();
      } catch (err) {
        new Notice(`Unlock failed: ${(err as Error).message}`);
        btnYes.disabled = false;
      }
    });
  }
}
