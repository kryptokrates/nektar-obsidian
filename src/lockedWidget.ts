import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { App, Notice } from "obsidian";
import type { NektarClient } from "./client";
import { findLockedStubsInText, formatFinalityShort } from "./parsers";
import { UnlockConfirmModal } from "./proofModal";
import type { LockedStubOverlay } from "./types";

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

export function buildLockedCardElement(
  deps: LockedCardDeps,
  space: string,
  seq: number,
  ehPrefix: string
): HTMLElement {
  const card = document.createElement("div");
  card.className = "nektar-lock-card";
  card.setAttribute("data-nektar-ref", `${space}#${seq}`);

  const render = () => {
    card.innerHTML = "";
    const revealed = deps.ramVault.get(space, seq);
    const meta = deps.getStubMeta(space, seq);

    const head = document.createElement("div");
    head.className = "nektar-lock-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "nektar-lock-title";
    const icon = document.createElement("span");
    icon.textContent = revealed ? "🔓" : "🔒";
    titleWrap.appendChild(icon);

    const label = document.createElement("strong");
    label.textContent = revealed ? "Revealed in RAM (not on disk)" : "Encrypted in Nektar";
    titleWrap.appendChild(label);

    const refPill = document.createElement("code");
    refPill.className = "nektar-lock-ref";
    refPill.textContent = `${space}#${seq}${ehPrefix ? ` · eh:${ehPrefix}` : ""}`;
    titleWrap.appendChild(refPill);

    if (meta?.finality) {
      const fin = document.createElement("span");
      const okFin = meta.finality === "block_settled" || meta.finality === "mempool_accepted";
      fin.className = `nektar-pill ${okFin ? "is-ok" : "is-muted"}`;
      fin.textContent = formatFinalityShort(meta.finality);
      titleWrap.appendChild(fin);
    }

    head.appendChild(titleWrap);

    const btns = document.createElement("div");
    btns.className = "nektar-lock-actions";

    if (!revealed) {
      const btnReveal = document.createElement("button");
      btnReveal.className = "nektar-btn nektar-btn-accent";
      btnReveal.textContent = "Reveal";
      btnReveal.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        btnReveal.disabled = true;
        btnReveal.textContent = "Decrypting…";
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
          btnReveal.disabled = false;
          btnReveal.textContent = "Reveal";
        }
      });
      btns.appendChild(btnReveal);
    } else {
      const btnHide = document.createElement("button");
      btnHide.className = "nektar-btn";
      btnHide.textContent = "Re-lock";
      btnHide.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        deps.ramVault.hide(space, seq);
        render();
      });
      btns.appendChild(btnHide);
    }

    head.appendChild(btns);
    card.appendChild(head);

    if (revealed) {
      card.classList.add("is-revealed");
      const ta = document.createElement("textarea");
      ta.className = "nektar-lock-editor";
      ta.value = revealed.text;
      ta.rows = Math.min(12, Math.max(3, revealed.text.split("\n").length + 1));
      ta.addEventListener("mousedown", (e) => e.stopPropagation());
      ta.addEventListener("keydown", (e) => e.stopPropagation());
      card.appendChild(ta);

      const foot = document.createElement("div");
      foot.className = "nektar-lock-footer";

      const btnSave = document.createElement("button");
      btnSave.className = "nektar-btn nektar-btn-accent";
      btnSave.textContent = "Save Encrypted";
      btnSave.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        btnSave.disabled = true;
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
          new Notice(`Saved encrypted revision ${updated.space}#${updated.seq} (stays off disk).`);
          deps.onRefreshNeeded();
        } catch (err) {
          new Notice(`Save failed: ${(err as Error).message}`);
          btnSave.disabled = false;
        }
      });
      foot.appendChild(btnSave);

      const btnCopy = document.createElement("button");
      btnCopy.className = "nektar-btn";
      btnCopy.textContent = "Copy";
      btnCopy.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        await navigator.clipboard.writeText(ta.value);
        new Notice("Copied decrypted text.");
      });
      foot.appendChild(btnCopy);

      if (revealed.canUnlockToDisk) {
        const btnUnlock = document.createElement("button");
        btnUnlock.className = "nektar-btn nektar-btn-danger";
        btnUnlock.textContent = "Unlock to .md";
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
      const sub = document.createElement("div");
      sub.className = "nektar-lock-sub";
      sub.textContent = "Hidden from disk & cloud syncs · Click Reveal to view or edit in Obsidian RAM.";
      card.appendChild(sub);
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
    return buildLockedCardElement(this.deps, this.space, this.seq, this.ehPrefix);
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
          // If the user explicitly places their cursor inside the raw stub line, let them edit raw Markdown.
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
