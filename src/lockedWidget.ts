import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { App, Notice } from "obsidian";
import type { NektarClient } from "./client";
import { findLockedStubsInText, formatFinalityShort } from "./parsers";
import { UnlockConfirmModal } from "./proofModal";
import type { LockedStubOverlay } from "./types";

const SVG_LOCK = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
const SVG_UNLOCK = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
const SVG_EYE = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>`;
const SVG_EYE_OFF = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>`;

interface RevealedEntry {
  text: string;
  diskRelPath: string;
  canUnlockToDisk: boolean;
  expiresAt: number;
}

/**
 * Keeps decrypted [!LOCKED] plaintext strictly in Obsidian RAM with automatic expiry and
 * instant clear on tab switch / plugin unload. Plaintext never touches the CM6 document or disk.
 */
export class RamSecretVault {
  private cache = new Map<string, RevealedEntry>();
  private getTimeoutMs: () => number;

  constructor(getTimeoutMs: () => number) {
    this.getTimeoutMs = getTimeoutMs;
  }

  key(space: string, seq: number): string {
    return `${space}#${seq}`;
  }

  get(space: string, seq: number): RevealedEntry | null {
    const k = this.key(space, seq);
    const entry = this.cache.get(k);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(k);
      return null;
    }
    return entry;
  }

  set(space: string, seq: number, text: string, diskRelPath: string, canUnlockToDisk: boolean): void {
    const ttl = Math.max(30_000, this.getTimeoutMs());
    this.cache.set(this.key(space, seq), {
      text,
      diskRelPath,
      canUnlockToDisk,
      expiresAt: Date.now() + ttl,
    });
  }

  hide(space: string, seq: number): void {
    this.cache.delete(this.key(space, seq));
  }

  clearAll(): void {
    this.cache.clear();
  }

  pruneExpired(): boolean {
    const now = Date.now();
    let changed = false;
    for (const [k, v] of this.cache.entries()) {
      if (now > v.expiresAt) {
        this.cache.delete(k);
        changed = true;
      }
    }
    return changed;
  }
}

export interface LockedCardDeps {
  app: App;
  client: NektarClient;
  ramVault: RamSecretVault;
  getStubMeta: (space: string, seq: number) => LockedStubOverlay | undefined;
  onRefreshNeeded: () => void;
}

function makeActionChip(label: string, cls: string, svgHtml?: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.setAttribute("role", "button");
  el.tabIndex = 0;
  el.className = `nektar-act ${cls}`;
  if (svgHtml) {
    const ic = document.createElement("span");
    ic.className = "nektar-ic";
    ic.innerHTML = svgHtml;
    el.appendChild(ic);
  }
  const tx = document.createElement("span");
  tx.textContent = label;
  el.appendChild(tx);
  return el;
}

export function buildLockedCardElement(
  deps: LockedCardDeps,
  space: string,
  seq: number,
  ehPrefix: string,
  inEditor = false
): HTMLElement {
  const card = document.createElement("div");
  card.className = `nektar-lock-card${inEditor ? " is-in-editor" : ""}`;
  card.setAttribute("data-nektar-ref", `${space}#${seq}`);

  const render = () => {
    card.innerHTML = "";
    const revealed = deps.ramVault.get(space, seq);
    const meta = deps.getStubMeta(space, seq);

    const head = document.createElement("div");
    head.className = "nektar-lock-head";

    const left = document.createElement("div");
    left.className = "nektar-lock-title";
    left.title = `${space}#${seq}${ehPrefix ? ` · eh:${ehPrefix}` : ""} · Encrypted locally in Nektar (never stored in plaintext on disk)`;

    const icon = document.createElement("span");
    icon.className = `nektar-lock-icon ${revealed ? "is-open" : ""}`;
    icon.innerHTML = revealed ? SVG_UNLOCK : SVG_LOCK;
    left.appendChild(icon);

    const label = document.createElement("span");
    label.className = "nektar-lock-label";
    label.textContent = revealed ? "Unlocked in RAM" : "Private note";
    left.appendChild(label);

    const sep = document.createElement("span");
    sep.className = "nektar-lock-sep";
    sep.textContent = "·";
    left.appendChild(sep);

    const ref = document.createElement("span");
    ref.className = "nektar-lock-ref";
    ref.textContent = revealed ? "not on disk" : `#${seq}`;
    left.appendChild(ref);

    if (meta?.finality && (meta.finality === "block_settled" || meta.finality === "mempool_accepted")) {
      const fin = document.createElement("span");
      fin.className = "nektar-micro-tag is-ok";
      fin.textContent = formatFinalityShort(meta.finality);
      left.appendChild(fin);
    }

    head.appendChild(left);

    const actions = document.createElement("div");
    actions.className = "nektar-lock-actions";

    if (!revealed) {
      const btnReveal = makeActionChip("Reveal", "is-primary", SVG_EYE);
      let busy = false;
      btnReveal.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (busy) return;
        busy = true;
        btnReveal.classList.add("is-busy");
        try {
          const item = await deps.client.readLockedItem(space, seq);
          deps.ramVault.set(
            space,
            seq,
            item.text || "",
            item.diskRelPath || item.path || `${space}#${seq}`,
            item.canUnlockToDisk
          );
          render();
        } catch (err) {
          new Notice(`Nektar decrypt failed: ${(err as Error).message}`);
          busy = false;
          btnReveal.classList.remove("is-busy");
        }
      });
      actions.appendChild(btnReveal);
    } else {
      const btnHide = makeActionChip("Hide", "is-ghost", SVG_EYE_OFF);
      btnHide.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        deps.ramVault.hide(space, seq);
        render();
      });
      actions.appendChild(btnHide);
    }

    head.appendChild(actions);
    card.appendChild(head);

    if (revealed) {
      card.classList.add("is-revealed");
      const ta = document.createElement("textarea");
      ta.className = "nektar-lock-editor";
      ta.value = revealed.text;
      ta.rows = Math.min(12, Math.max(2, revealed.text.split("\n").length + 1));
      ta.addEventListener("mousedown", (e) => e.stopPropagation());
      ta.addEventListener("keydown", (e) => e.stopPropagation());
      card.appendChild(ta);

      const foot = document.createElement("div");
      foot.className = "nektar-lock-footer";

      const btnSave = makeActionChip("Save encrypted", "is-primary");
      let saving = false;
      btnSave.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (saving) return;
        saving = true;
        btnSave.classList.add("is-busy");
        try {
          const updated = await deps.client.saveLockedItem(space, seq, ta.value);
          deps.ramVault.hide(space, seq);
          deps.ramVault.set(
            updated.space,
            updated.seq,
            updated.text || ta.value,
            updated.diskRelPath || revealed.diskRelPath,
            updated.canUnlockToDisk
          );
          new Notice(`Saved encrypted revision #${updated.seq} (stays off disk).`);
          deps.onRefreshNeeded();
        } catch (err) {
          new Notice(`Save failed: ${(err as Error).message}`);
          saving = false;
          btnSave.classList.remove("is-busy");
        }
      });
      foot.appendChild(btnSave);

      const btnCopy = makeActionChip("Copy", "is-ghost");
      btnCopy.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        await navigator.clipboard.writeText(ta.value);
        new Notice("Copied decrypted text.");
      });
      foot.appendChild(btnCopy);

      if (revealed.canUnlockToDisk) {
        const btnUnlock = makeActionChip("Unlock to .md", "is-danger");
        btnUnlock.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          new UnlockConfirmModal(deps.app, revealed.diskRelPath, async () => {
            const res = await deps.client.unlockLockedItem(space, seq);
            deps.ramVault.hide(space, seq);
            new Notice(`Unlocked into ${res.diskRelPath}.`);
            deps.onRefreshNeeded();
          }).open();
        });
        foot.appendChild(btnUnlock);
      }

      card.appendChild(foot);
    } else {
      card.classList.remove("is-revealed");
    }
  };

  render();
  return card;
}

class LockedStubWidget extends WidgetType {
  constructor(
    private deps: LockedCardDeps,
    private space: string,
    private seq: number,
    private ehPrefix: string
  ) {
    super();
  }

  eq(other: LockedStubWidget): boolean {
    return (
      other.space === this.space &&
      other.seq === this.seq &&
      other.ehPrefix === this.ehPrefix &&
      Boolean(this.deps.ramVault.get(this.space, this.seq)) ===
        Boolean(other.deps.ramVault.get(other.space, other.seq))
    );
  }

  toDOM(): HTMLElement {
    return buildLockedCardElement(this.deps, this.space, this.seq, this.ehPrefix, true);
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export function createLockedStubEditorExtension(deps: LockedCardDeps) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }

      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged || update.selectionSet) {
          this.decorations = this.build(update.view);
        }
      }

      build(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const docText = view.state.doc.toString();
        const stubs = findLockedStubsInText(docText);
        const sel = view.state.selection.main;

        for (const st of stubs) {
          const cursorInside = sel.from >= st.from && sel.to <= st.to && sel.from !== 0;
          if (cursorInside && !deps.ramVault.get(st.space, st.seq)) {
            continue;
          }
          builder.add(
            st.from,
            st.to,
            Decoration.replace({
              widget: new LockedStubWidget(deps, st.space, st.seq, st.ehPrefix),
              block: false,
            })
          );
        }
        return builder.finish();
      }
    },
    { decorations: (v) => v.decorations }
  );
}
