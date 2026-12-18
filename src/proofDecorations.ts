import { RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { App } from "obsidian";
import type { NektarClient } from "./client";
import { findReceiptTokensInText, formatFinalityShort } from "./parsers";
import { ProofInspectorModal } from "./proofModal";
import type { NoteProofOverlay, ReceiptProofOverlay, SectionProofOverlay } from "./types";

const SVG_CHECK = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`;
const SVG_X = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
const SVG_WARN = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;

export const setProofOverlayEffect = StateEffect.define<NoteProofOverlay | null>();

export interface ProofDecoDeps {
  app: App;
  client: NektarClient;
  showSectionBadges: () => boolean;
  showInlineReceipts: () => boolean;
}

/**
 * Replaces a raw `nektarr1.*` token with a quiet, box-free inline proof mark
 * (just a crisp underlined icon/word — zero pill, zero badge box).
 */
class ReceiptInlineMarkWidget extends WidgetType {
  constructor(
    private deps: ProofDecoDeps,
    private receipt: ReceiptProofOverlay,
    private truthNote: string
  ) {
    super();
  }

  eq(other: ReceiptInlineMarkWidget): boolean {
    return (
      other.receipt.token === this.receipt.token &&
      other.receipt.ok === this.receipt.ok &&
      other.receipt.verdict === this.receipt.verdict &&
      other.receipt.finality === this.receipt.finality
    );
  }

  toDOM(): HTMLElement {
    const r = this.receipt;
    const mark = document.createElement("span");
    mark.setAttribute("role", "button");
    mark.tabIndex = 0;

    const cls = !r.ok
      ? "is-invalid"
      : r.verdict === "DENIED"
        ? "is-denied"
        : r.verdict === "UNPROVABLE"
          ? "is-modified"
          : "is-proven";
    mark.className = `nektar-receipt-mark ${cls}`;

    const ic = document.createElement("span");
    ic.className = "nektar-ic";
    ic.innerHTML = !r.ok ? SVG_WARN : r.verdict === "DENIED" ? SVG_X : SVG_CHECK;
    mark.appendChild(ic);

    const word = document.createElement("span");
    word.textContent = !r.ok
      ? "invalid"
      : r.verdict === "DENIED"
        ? "denied"
        : r.verdict === "UNPROVABLE"
          ? "unprovable"
          : "proven";
    mark.appendChild(word);

    const fin = formatFinalityShort(r.finality);
    mark.title = `${r.verdict} (${fin})\n${r.traceText || r.reason || ""}\n${r.token}\nClick to inspect proof`;

    mark.addEventListener("mousedown", (e) => e.preventDefault());
    mark.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      new ProofInspectorModal(this.deps.app, this.deps.client, {
        title: r.ok ? `Proof · ${r.verdict}` : "Invalid Nektar Receipt",
        receipt: r,
        truthNote: this.truthNote,
      }).open();
    });
    return mark;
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

  // Click handler so clicking directly on any underlined heading or underlined claim opens the Proof Inspector.
  const clickHandler = EditorView.domEventHandlers({
    click(event, view) {
      const target = event.target as HTMLElement | null;
      if (!target) return false;
      const ov = view.state.field(overlayField, false);
      if (!ov) return false;

      const receiptEl = target.closest(".nektar-u-claim") as HTMLElement | null;
      if (receiptEl) {
        const tok = receiptEl.getAttribute("data-nektar-token");
        const rec = ov.receipts.find((r) => r.token === tok);
        if (rec) {
          new ProofInspectorModal(deps.app, deps.client, {
            title: rec.ok ? `Proof · ${rec.verdict}` : "Invalid Nektar Receipt",
            receipt: rec,
            truthNote: ov.truthNote,
          }).open();
          return true;
        }
      }

      const secEl = target.closest(".nektar-u-heading") as HTMLElement | null;
      if (secEl && (event.altKey || event.ctrlKey || event.metaKey)) {
        const slug = secEl.getAttribute("data-nektar-slug");
        const sec = ov.sections.find((s) => s.slug === slug);
        if (sec) {
          new ProofInspectorModal(deps.app, deps.client, {
            title: `Proof · ${sec.heading || sec.slug}`,
            section: sec,
            truthNote: ov.truthNote,
          }).open();
          return true;
        }
      }
      return false;
    },
  });

  const decoField = EditorView.decorations.compute([overlayField, "doc"], (state) => {
    const ov = state.field(overlayField);
    if (!ov) return Decoration.none;

    type PendingDeco = { from: number; to: number; deco: Decoration; isReplace: boolean };
    const pending: PendingDeco[] = [];
    const doc = state.doc;

    // 1. Subtle underline right under verified/edited heading text (zero tags!)
    if (deps.showSectionBadges()) {
      for (const sec of ov.sections || []) {
        if (sec.lineStart < 1 || sec.lineStart > doc.lines) continue;
        const line = doc.line(sec.lineStart);
        const headingMatch = /^(\s*#{1,6}\s+)(.+)$/.exec(line.text);
        if (!headingMatch) continue;
        const textFrom = line.from + headingMatch[1].length;
        const textTo = line.to;
        if (textTo <= textFrom) continue;

        const isAnchored = sec.finality === "block_settled" || sec.finality === "mempool_accepted";
        const uCls =
          sec.status === "verified"
            ? isAnchored
              ? "nektar-u-heading is-anchored"
              : "nektar-u-heading is-signed"
            : sec.status === "modified"
              ? "nektar-u-heading is-modified"
              : "";
        if (!uCls) continue;

        const tip =
          sec.status === "verified"
            ? `Verified in Nektar (${formatFinalityShort(sec.finality)}) · Ctrl+Click to inspect proof`
            : "Edited since last Nektar commit · Ctrl+Click to inspect";
        pending.push({
          from: textFrom,
          to: textTo,
          isReplace: false,
          deco: Decoration.mark({
            class: uCls,
            attributes: { title: tip, "data-nektar-slug": sec.slug },
          }),
        });
      }
    }

    // 2. Underline the verified/denied statement text itself + collapse raw nektarr1.* to a tiny box-free mark
    if (deps.showInlineReceipts() && (ov.receipts || []).length > 0) {
      const byToken = new Map<string, ReceiptProofOverlay>();
      for (const r of ov.receipts) {
        byToken.set(r.token, r);
      }
      const matches = findReceiptTokensInText(doc.toString());
      for (const m of matches) {
        const info = byToken.get(m.token);
        if (!info) continue;

        const stateCls = !info.ok
          ? "is-invalid"
          : info.verdict === "DENIED"
            ? "is-denied"
            : info.verdict === "UNPROVABLE"
              ? "is-modified"
              : "is-proven";

        // Underline the statement text preceding the receipt token on the same line
        const line = doc.lineAt(m.from);
        const beforeRaw = line.text.slice(0, m.from - line.from);
        const prefixMatch = /^(\s*(?:[-*+]\s+|\d+\.\s+|>\s+)?)(.+?)([\s:—–-]*)$/.exec(beforeRaw);
        if (prefixMatch && prefixMatch[2].trim().length > 0) {
          const claimFrom = line.from + prefixMatch[1].length;
          const claimTo = claimFrom + prefixMatch[2].length;
          if (claimTo > claimFrom && claimTo <= m.from) {
            pending.push({
              from: claimFrom,
              to: claimTo,
              isReplace: false,
              deco: Decoration.mark({
                class: `nektar-u-claim ${stateCls}`,
                attributes: {
                  title: `${info.verdict} (${formatFinalityShort(info.finality)}) — Click to inspect proof`,
                  "data-nektar-token": info.token,
                },
              }),
            });
          }
        }

        // Collapse raw nektarr1.* token into tiny box-free inline proof mark
        pending.push({
          from: m.from,
          to: m.to,
          isReplace: true,
          deco: Decoration.replace({
            widget: new ReceiptInlineMarkWidget(deps, info, ov.truthNote),
          }),
        });
      }
    }

    pending.sort((a, b) => a.from - b.from || (a.isReplace ? 1 : 0) - (b.isReplace ? 1 : 0) || a.to - b.to);
    const builder = new RangeSetBuilder<Decoration>();
    let lastReplaceEnd = -1;
    for (const p of pending) {
      if (p.isReplace && p.from < lastReplaceEnd) continue;
      builder.add(p.from, p.to, p.deco);
      if (p.isReplace) lastReplaceEnd = p.to;
    }
    return builder.finish();
  });

  return [overlayField, decoField, clickHandler];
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
        const textPart = raw.slice(idx, m.from);
        const span = document.createElement("span");
        const stateCls = !info.ok
          ? "is-invalid"
          : info.verdict === "DENIED"
            ? "is-denied"
            : info.verdict === "UNPROVABLE"
              ? "is-modified"
              : "is-proven";
        span.className = `nektar-u-claim ${stateCls}`;
        span.textContent = textPart;
        span.title = `${info.verdict} (${formatFinalityShort(info.finality)}) — Click to inspect proof`;
        span.addEventListener("click", () => {
          new ProofInspectorModal(deps.app, deps.client, {
            title: info.ok ? `Proof · ${info.verdict}` : "Invalid Nektar Receipt",
            receipt: info,
            truthNote: overlay.truthNote,
          }).open();
        });
        frag.appendChild(span);
      }
      frag.appendChild(new ReceiptInlineMarkWidget(deps, info, overlay.truthNote).toDOM());
      idx = m.to;
    }
    if (idx < raw.length) {
      frag.appendChild(document.createTextNode(raw.slice(idx)));
    }
    node.parentNode?.replaceChild(frag, node);
  }
}
