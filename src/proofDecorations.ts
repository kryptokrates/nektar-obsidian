import { RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { App } from "obsidian";
import type { NektarClient } from "./client";
import { findReceiptTokensInText, formatFinalityShort } from "./parsers";
import { ProofInspectorModal } from "./proofModal";
import type { NoteProofOverlay, ReceiptProofOverlay, SectionProofOverlay } from "./types";

export const setProofOverlayEffect = StateEffect.define<NoteProofOverlay | null>();

export interface ProofDecoDeps {
  app: App;
  client: NektarClient;
  showSectionBadges: () => boolean;
  showInlineReceipts: () => boolean;
}

class SectionProofPillWidget extends WidgetType {
  constructor(
    private deps: ProofDecoDeps,
    private section: SectionProofOverlay,
    private truthNote: string
  ) {
    super();
  }

  eq(other: SectionProofPillWidget): boolean {
    return (
      other.section.slug === this.section.slug &&
      other.section.status === this.section.status &&
      other.section.finality === this.section.finality &&
      other.section.seq === this.section.seq
    );
  }

  toDOM(): HTMLElement {
    const pill = document.createElement("button");
    pill.type = "button";
    const s = this.section;
    const isVerified = s.status === "verified";
    const isModified = s.status === "modified";
    const isAnchored = s.finality === "block_settled" || s.finality === "mempool_accepted";

    pill.className = `nektar-inline-pill ${
      isVerified ? (isAnchored ? "is-anchored" : "is-signed") : isModified ? "is-modified" : "is-uncommitted"
    }`;
    pill.textContent = isVerified
      ? `✓ ${isAnchored ? "Verified · BSV" : "Verified"}`
      : isModified
        ? "● Edited"
        : "○ Local";
    pill.title = isVerified
      ? `Cryptographically verified (${formatFinalityShort(s.finality)}) — click to inspect Merkle proof`
      : isModified
        ? "Edited since last Nektar commit — click to inspect previous proof"
        : "Not yet committed in Nektar";

    pill.addEventListener("mousedown", (e) => e.preventDefault());
    pill.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      new ProofInspectorModal(this.deps.app, this.deps.client, {
        title: `Proof · ${s.heading || s.slug}`,
        section: s,
        truthNote: this.truthNote,
      }).open();
    });
    return pill;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class ReceiptChipWidget extends WidgetType {
  constructor(
    private deps: ProofDecoDeps,
    private receipt: ReceiptProofOverlay,
    private truthNote: string
  ) {
    super();
  }

  eq(other: ReceiptChipWidget): boolean {
    return (
      other.receipt.token === this.receipt.token &&
      other.receipt.ok === this.receipt.ok &&
      other.receipt.verdict === this.receipt.verdict &&
      other.receipt.finality === this.receipt.finality
    );
  }

  toDOM(): HTMLElement {
    const r = this.receipt;
    const chip = document.createElement("button");
    chip.type = "button";
    const cls = !r.ok
      ? "is-invalid"
      : r.verdict === "DENIED"
        ? "is-denied"
        : r.verdict === "UNPROVABLE"
          ? "is-modified"
          : "is-anchored";
    chip.className = `nektar-receipt-chip ${cls}`;

    const finLabel =
      r.finality === "block_settled"
        ? " · BSV Mined"
        : r.finality === "mempool_accepted"
          ? " · BSV"
          : "";
    chip.textContent = !r.ok
      ? "⚠ INVALID RECEIPT"
      : r.verdict === "DENIED"
        ? `✕ DENIED${finLabel}`
        : r.verdict === "PROVEN"
          ? `✓ PROVEN${finLabel}`
          : r.verdict === "UNPROVABLE"
            ? `? UNPROVABLE${finLabel}`
            : `✓ VERIFIED${finLabel}`;
    chip.title = `${r.token}\nClick to inspect cryptographic proof`;

    chip.addEventListener("mousedown", (e) => e.preventDefault());
    chip.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      new ProofInspectorModal(this.deps.app, this.deps.client, {
        title: r.ok ? `Receipt Proof · ${r.verdict}` : "Invalid Nektar Receipt",
        receipt: r,
        truthNote: this.truthNote,
      }).open();
    });
    return chip;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export function createProofOverlayExtension(deps: ProofDecoDeps) {
  const overlayField = StateField.define<NoteProofOverlay | null>({
    create: () => null,
    update(value, tr) {
      for (const e of tr.effects) {
        if (e.is(setProofOverlayEffect)) {
          return e.value;
        }
      }
      return value;
    },
  });

  const decoField = EditorView.decorations.compute([overlayField, "doc"], (state) => {
    const ov = state.field(overlayField);
    if (!ov) return Decoration.none;

    type PendingDeco = { from: number; to: number; deco: Decoration; order: number };
    const pending: PendingDeco[] = [];
    const doc = state.doc;

    if (deps.showSectionBadges()) {
      for (const sec of ov.sections || []) {
        if (sec.lineStart < 1 || sec.lineStart > doc.lines) continue;
        const line = doc.line(sec.lineStart);
        const lineCls =
          sec.status === "verified"
            ? sec.finality === "block_settled" || sec.finality === "mempool_accepted"
              ? "nektar-line-verified-bsv"
              : "nektar-line-verified"
            : sec.status === "modified"
              ? "nektar-line-modified"
              : "";
        if (lineCls) {
          pending.push({
            from: line.from,
            to: line.from,
            deco: Decoration.line({ class: lineCls }),
            order: 0,
          });
        }
        pending.push({
          from: line.to,
          to: line.to,
          deco: Decoration.widget({
            widget: new SectionProofPillWidget(deps, sec, ov.truthNote),
            side: 1,
          }),
          order: 2,
        });
      }
    }

    if (deps.showInlineReceipts() && (ov.receipts || []).length > 0) {
      const byToken = new Map<string, ReceiptProofOverlay>();
      for (const r of ov.receipts) {
        byToken.set(r.token, r);
      }
      const matches = findReceiptTokensInText(doc.toString());
      for (const m of matches) {
        const info = byToken.get(m.token);
        if (!info) continue;
        pending.push({
          from: m.from,
          to: m.to,
          deco: Decoration.replace({
            widget: new ReceiptChipWidget(deps, info, ov.truthNote),
          }),
          order: 1,
        });
      }
    }

    pending.sort((a, b) => a.from - b.from || a.order - b.order || a.to - b.to);
    const builder = new RangeSetBuilder<Decoration>();
    let lastEnd = -1;
    for (const p of pending) {
      if (p.to > p.from && p.from < lastEnd) continue;
      builder.add(p.from, p.to, p.deco);
      if (p.to > p.from) lastEnd = p.to;
    }
    return builder.finish();
  });

  return [overlayField, decoField];
}

export function decorateReadingViewReceipts(
  el: HTMLElement,
  deps: ProofDecoDeps,
  overlay: NoteProofOverlay | null
): void {
  if (!deps.showInlineReceipts() || !overlay || !overlay.receipts?.length) return;
  const byToken = new Map<string, ReceiptProofOverlay>();
  for (const r of overlay.receipts) {
    byToken.set(r.token, r);
  }

  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let cur: Node | null;
  while ((cur = walker.nextNode()) !== null) {
    if (cur.nodeValue && cur.nodeValue.includes("nektarr1.")) {
      textNodes.push(cur as Text);
    }
  }

  for (const node of textNodes) {
    const raw = node.nodeValue || "";
    const matches = findReceiptTokensInText(raw);
    if (!matches.length) continue;

    const frag = document.createDocumentFragment();
    let idx = 0;
    for (const m of matches) {
      const info = byToken.get(m.token);
      if (!info) continue;
      if (m.from > idx) {
        frag.appendChild(document.createTextNode(raw.slice(idx, m.from)));
      }
      frag.appendChild(new ReceiptChipWidget(deps, info, overlay.truthNote).toDOM());
      idx = m.to;
    }
    if (idx < raw.length) {
      frag.appendChild(document.createTextNode(raw.slice(idx)));
    }
    node.parentNode?.replaceChild(frag, node);
  }
}
