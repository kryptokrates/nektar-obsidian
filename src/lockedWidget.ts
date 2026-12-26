import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { App, Notice } from "obsidian";
import type { NektarClient } from "./client";
import { findLockedStubsInText, formatFinalityShort, shortHash } from "./parsers";
import type { LockedStubOverlay } from "./types";

const SVG_LOCK = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
const SVG_UNLOCK = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
const SVG_EYE = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>`;
const SVG_EYE_OFF = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>`;

interface RevealedEntry {
  text: string;
  diskRelPath: string;
  canUnlockToDisk: boolean;
  hdp?: string;
  leaf?: string;
  supersedes?: number;
  prevSpace?: string;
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

  set(
    space: string,
    seq: number,
    text: string,
    diskRelPath: string,
    canUnlockToDisk: boolean,
    meta?: { hdp?: string; leaf?: string; supersedes?: number; prevSpace?: string }
  ): void {
    const ttl = Math.max(30_000, this.getTimeoutMs());
    this.cache.set(this.key(space, seq), {
      text,
      diskRelPath,
      canUnlockToDisk,
      hdp: meta?.hdp,
      leaf: meta?.leaf,
      supersedes: meta?.supersedes,
      prevSpace: meta?.prevSpace,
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
  let curSpace = space;
  let curSeq = seq;
  let curEh = ehPrefix;

  const card = document.createElement("div");
  card.className = `nektar-lock-card${inEditor ? " is-in-editor" : ""}`;
  card.setAttribute("data-nektar-ref", `${curSpace}#${curSeq}`);

  const enrichProofMeta = async (targetSpace: string, targetSeq: number) => {
    try {
      const explored = await deps.client.exploreFragment(targetSpace, targetSeq);
      const current = deps.ramVault.get(targetSpace, targetSeq);
      if (!current || curSpace !== targetSpace || curSeq !== targetSeq) return;
      const ancestor = explored.ancestors.find((a) => a.relation === "ancestor" || a.relation === "supersedes");
      const hdp = current.hdp || explored.root?.hdp || "";
      const leaf = current.leaf || explored.root?.leaf || "";
      const supersedes = current.supersedes || ancestor?.seq;
      const prevSpace = current.prevSpace || ancestor?.space;
      if (hdp || leaf || supersedes) {
        deps.ramVault.set(targetSpace, targetSeq, current.text, current.diskRelPath, current.canUnlockToDisk, {
          hdp,
          leaf,
          supersedes,
          prevSpace,
        });
        render();
      }
    } catch {
      // Optional metadata enrichment; ignore if daemon endpoint unavailable.
    }
  };

  const render = () => {
    card.innerHTML = "";
    card.setAttribute("data-nektar-ref", `${curSpace}#${curSeq}`);
    const revealed = deps.ramVault.get(curSpace, curSeq);
    const meta = deps.getStubMeta(curSpace, curSeq);

    const head = document.createElement("div");
    head.className = "nektar-lock-head";

    const left = document.createElement("div");
    left.className = "nektar-lock-title";
    left.title = `${curSpace}#${curSeq}${curEh ? ` · eh:${curEh}` : ""} · Encrypted locally in Nektar (never stored in plaintext on disk)`;

    const icon = document.createElement("span");
    icon.className = `nektar-lock-icon ${revealed ? "is-open" : ""}`;
    icon.innerHTML = revealed ? SVG_UNLOCK : SVG_LOCK;
    left.appendChild(icon);

    const label = document.createElement("span");
    label.className = "nektar-lock-label";
    label.textContent = revealed ? "Unlocked in RAM" : "Vault Fragment";
    left.appendChild(label);

    const sep = document.createElement("span");
    sep.className = "nektar-lock-sep";
    sep.textContent = "·";
    left.appendChild(sep);

    const ref = document.createElement("span");
    ref.className = "nektar-lock-ref";
    ref.textContent = `${curSpace}#${curSeq}`;
    left.appendChild(ref);

    if (revealed) {
      const ramTag = document.createElement("span");
      ramTag.className = "nektar-micro-tag is-ok";
      ramTag.textContent = "not on disk";
      left.appendChild(ramTag);
    }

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
          const item = await deps.client.readLockedItem(curSpace, curSeq);
          curSpace = item.space || curSpace;
          curSeq = item.seq || curSeq;
          curEh = item.ehShort || curEh;
          deps.ramVault.set(
            curSpace,
            curSeq,
            item.text || "",
            item.diskRelPath || item.path || `${curSpace}#${curSeq}`,
            item.canUnlockToDisk,
            {
              hdp: item.hdp,
              leaf: item.leaf,
              supersedes: item.supersedes,
            }
          );
          render();
          if (!item.hdp || !item.leaf) {
            void enrichProofMeta(curSpace, curSeq);
          }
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
        deps.ramVault.hide(curSpace, curSeq);
        render();
      });
      actions.appendChild(btnHide);
    }

    head.appendChild(actions);
    card.appendChild(head);

    if (revealed) {
      card.classList.add("is-revealed");

      const metaBar = document.createElement("div");
      metaBar.className = "nektar-lock-meta";
      const refItem = document.createElement("span");
      refItem.className = "nektar-lock-meta-item";
      refItem.textContent = `${curSpace}#${curSeq}`;
      metaBar.appendChild(refItem);

      if (revealed.hdp) {
        const hdpItem = document.createElement("span");
        hdpItem.className = "nektar-lock-meta-item";
        hdpItem.textContent = `hdp:${shortHash(revealed.hdp, 12)}`;
        hdpItem.title = revealed.hdp;
        metaBar.appendChild(hdpItem);
      }
      if (revealed.leaf) {
        const leafItem = document.createElement("span");
        leafItem.className = "nektar-lock-meta-item";
        leafItem.textContent = `leaf:${shortHash(revealed.leaf, 12)}`;
        leafItem.title = revealed.leaf;
        metaBar.appendChild(leafItem);
      }
      if (revealed.supersedes) {
        const prevLabel =
          revealed.prevSpace && revealed.prevSpace !== curSpace
            ? `${revealed.prevSpace}#${revealed.supersedes}`
            : `#${revealed.supersedes}`;
        const linItem = document.createElement("span");
        linItem.className = "nektar-lock-meta-item";
        linItem.textContent = `supersedes ${prevLabel} → #${curSeq}`;
        metaBar.appendChild(linItem);
      }
      card.appendChild(metaBar);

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
          const prevSpace = curSpace;
          const prevSeq = curSeq;
          const updated = await deps.client.saveLockedItem(prevSpace, prevSeq, ta.value);
          const nextSpace = updated.space || prevSpace;
          const nextSeq = updated.seq || prevSeq;
          const supersedes = updated.supersedes || (nextSeq !== prevSeq ? prevSeq : undefined);
          let hdp = updated.hdp || "";
          let leaf = updated.leaf || "";
          if (!hdp || !leaf) {
            try {
              const explored = await deps.client.exploreFragment(nextSpace, nextSeq);
              hdp = hdp || explored.root?.hdp || "";
              leaf = leaf || explored.root?.leaf || "";
            } catch {
              // Keep card updated even if explore endpoint is unavailable.
            }
          }
          deps.ramVault.hide(prevSpace, prevSeq);
          curSpace = nextSpace;
          curSeq = nextSeq;
          curEh = updated.ehShort || curEh;
          deps.ramVault.set(
            curSpace,
            curSeq,
            updated.text || ta.value,
            updated.diskRelPath || revealed.diskRelPath,
            updated.canUnlockToDisk,
            {
              hdp,
              leaf,
              supersedes,
              prevSpace,
            }
          );
          render();
          const lineageNote = supersedes ? ` (supersedes #${supersedes})` : "";
          new Notice(`Saved encrypted revision ${curSpace}#${curSeq}${lineageNote} — stays off disk.`);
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
