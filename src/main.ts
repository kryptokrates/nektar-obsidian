import { EditorView } from "@codemirror/view";
import {
  App,
  Editor,
  FileSystemAdapter,
  MarkdownView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
} from "obsidian";
import {
  DEFAULT_MAINNET_MEMORY_URL,
  DEFAULT_TESTNET_MEMORY_URL,
  NektarClient,
} from "./client";
import {
  buildLockedCardElement,
  createLockedStubEditorExtension,
  LockedCardDeps,
  RamSecretVault,
} from "./lockedWidget";
import { findLockedStubsInText, formatLockedStub, parseLockedCalloutText } from "./parsers";
import {
  createProofOverlayExtension,
  decorateReadingViewReceipts,
  ProofDecoDeps,
  setProofOverlayEffect,
} from "./proofDecorations";
import { NEKTAR_VIEW_TYPE, NektarInspectorView } from "./sidebarView";
import { DEFAULT_SETTINGS, LockedStubOverlay, NektarSettings, NoteProofOverlay } from "./types";

export default class NektarObsidianPlugin extends Plugin {
  settings: NektarSettings = { ...DEFAULT_SETTINGS };
  client!: NektarClient;
  ramVault!: RamSecretVault;

  private activeSpace: string | null = null;
  private activeOverlay: NoteProofOverlay | null = null;
  private statusBarEl!: HTMLElement;
  private refreshTimer: number | null = null;
  private relockInterval: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.client = new NektarClient(() => this.settings);
    this.ramVault = new RamSecretVault(() => Math.max(1, this.settings.autoRelockMinutes) * 60_000);

    const lockedDeps: LockedCardDeps = {
      app: this.app,
      client: this.client,
      ramVault: this.ramVault,
      getStubMeta: (space: string, seq: number): LockedStubOverlay | undefined =>
        this.activeOverlay?.lockedStubs?.find((s) => s.space === space && s.seq === seq),
      onRefreshNeeded: () => {
        this.scheduleRefresh(120);
      },
    };

    const proofDeps: ProofDecoDeps = {
      app: this.app,
      client: this.client,
      showSectionBadges: () => this.settings.showSectionBadges,
      showInlineReceipts: () => this.settings.showInlineReceipts,
    };

    this.registerEditorExtension([
      createLockedStubEditorExtension(lockedDeps),
      ...createProofOverlayExtension(proofDeps),
    ]);

    // Reading View support for both [!LOCKED] RAM cards and inline nektarr1.* receipt chips
    this.registerMarkdownPostProcessor((el, ctx) => {
      const quotes = el.querySelectorAll("blockquote, .callout[data-callout='locked']");
      quotes.forEach((node) => {
        const parsed = parseLockedCalloutText(node.textContent || "", node.getAttribute("data-callout"));
        if (parsed) {
          const card = buildLockedCardElement(lockedDeps, parsed.space, parsed.seq, parsed.ehPrefix);
          node.replaceWith(card);
        }
      });

      if (ctx.sourcePath === this.app.workspace.getActiveFile()?.path) {
        decorateReadingViewReceipts(el, proofDeps, this.activeOverlay);
      }
    });

    // Native right-sidebar Nektar Inspector
    this.registerView(
      NEKTAR_VIEW_TYPE,
      (leaf) =>
        new NektarInspectorView(leaf, {
          client: this.client,
          lockedDeps,
          getActiveSpace: () => this.activeSpace,
          getActiveOverlay: () => this.activeOverlay,
          getVaultBasePath: () => this.getVaultBasePath(),
          refreshActiveNote: () => this.refreshActiveNoteNow(),
          connectCurrentVault: () => this.connectCurrentVault(),
        })
    );

    this.addRibbonIcon("shield-check", "Open Nektar Inspector", () => {
      void this.activateInspectorView();
    });

    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("nektar-status-bar");
    this.statusBarEl.setText("🔒 Nektar…");
    this.statusBarEl.addEventListener("click", () => {
      void this.activateInspectorView();
    });

    // Commands
    this.addCommand({
      id: "nektar-lock-selection",
      name: "Seal selected text directly into Nektar Locked Vault",
      editorCallback: async (editor: Editor) => {
        const sel = editor.getSelection();
        if (!sel.trim()) {
          new Notice("Select text first to seal it into Nektar.");
          return;
        }
        if (!this.activeSpace) {
          new Notice("Connect this vault to a Nektar Space before sealing secrets.");
          return;
        }
        try {
          const saved = await this.client.lockNewSecret(this.activeSpace, sel);
          if (!saved?.seq || saved.seq <= 0) {
            throw new Error("daemon did not return a fragment sequence number");
          }
          let ehHex = saved.ehShort || saved.eh || "";
          if (!ehHex) {
            try {
              const items = await this.client.listLockedItems(this.activeSpace);
              const match = items.find(
                (it) => it.space.toLowerCase() === this.activeSpace!.toLowerCase() && it.seq === saved.seq
              );
              if (match?.ehShort) ehHex = match.ehShort;
            } catch {
              // Fall back to canonical 00000000 placeholder in formatLockedStub.
            }
          }
          const seqLabel = `${this.activeSpace}#${saved.seq}`;
          editor.replaceSelection(formatLockedStub(this.activeSpace, saved.seq, ehHex));
          new Notice(`Sealed into Locked Vault (${seqLabel}) — plaintext removed from editor.`);
          this.scheduleRefresh(300);
        } catch (err) {
          new Notice(`Seal failed (plaintext kept unchanged): ${(err as Error).message}`);
        }
      },
    });

    this.addCommand({
      id: "nektar-verify-active-note",
      name: "Verify active note proofs",
      callback: async () => {
        await this.refreshActiveNoteNow();
        if (this.activeOverlay) {
          const s = this.activeOverlay.summary;
          new Notice(
            `Nektar: ${s.verifiedSections} verified section(s), ${s.lockedCount} locked, ${s.verifiedReceipts} valid receipt(s).`
          );
        }
      },
    });

    this.addCommand({
      id: "nektar-open-inspector",
      name: "Open Nektar Inspector",
      callback: () => {
        void this.activateInspectorView();
      },
    });

    this.addCommand({
      id: "nektar-relock-all",
      name: "Re-lock all revealed secrets in RAM",
      callback: () => {
        this.ramVault.clearAll();
        this.forceEditorRefresh();
        void this.refreshSidebar();
        new Notice("All revealed Nektar secrets cleared from RAM.");
      },
    });

    this.addCommand({
      id: "nektar-anchor-space",
      name: "Anchor this Space on BSV",
      callback: async () => {
        if (!this.activeSpace) {
          new Notice("Connect this vault to Nektar first.");
          return;
        }
        try {
          const res = await this.client.anchorSpace(this.activeSpace);
          new Notice(res.txid ? `BSV Anchor submitted: ${res.txid.slice(0, 16)}…` : "BSV Anchor queued.");
          this.scheduleRefresh(500);
        } catch (err) {
          new Notice(`Anchor failed: ${(err as Error).message}`);
        }
      },
    });

    this.addCommand({
      id: "nektar-connect-vault",
      name: "Ingest current vault into Nektar Space",
      callback: () => {
        void this.connectCurrentVault();
      },
    });

    this.addSettingTab(new NektarSettingTab(this.app, this));

    // Auto-clear revealed RAM secrets on tab switch + refresh proofs on open/edit
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.ramVault.clearAll();
        this.scheduleRefresh(150);
      })
    );
    this.registerEvent(
      this.app.workspace.on("editor-change", () => {
        this.scheduleRefresh(400);
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile && file.path === this.app.workspace.getActiveFile()?.path) {
          this.scheduleRefresh(300);
        }
      })
    );

    // Periodic RAM auto-relock sweep every 30s
    this.relockInterval = window.setInterval(() => {
      if (this.ramVault.pruneExpired()) {
        this.forceEditorRefresh();
        void this.refreshSidebar();
      }
    }, 30_000);

    this.app.workspace.onLayoutReady(async () => {
      await this.resolveVaultSpace();
      await this.refreshActiveNoteNow();
    });
  }

  onunload(): void {
    this.ramVault?.clearAll();
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    if (this.relockInterval !== null) window.clearInterval(this.relockInterval);
  }

  getVaultBasePath(): string {
    const adapter = this.app.vault.adapter;
    if (adapter instanceof FileSystemAdapter) {
      return adapter.getBasePath();
    }
    return "";
  }

  async resolveVaultSpace(): Promise<void> {
    const configured = (this.settings.space || "").trim();
    if (configured) {
      this.activeSpace = configured;
      this.updateStatusBar();
      return;
    }
    const basePath = this.getVaultBasePath();
    if (!basePath) return;
    try {
      this.activeSpace = await this.client.resolveSpaceForVaultPath(basePath);
    } catch {
      this.activeSpace = this.client.readManifestSpace(basePath);
    }
    this.updateStatusBar();
  }

  async connectCurrentVault(): Promise<void> {
    const basePath = this.getVaultBasePath();
    if (!basePath) {
      new Notice("Cannot determine local vault folder path.");
      return;
    }
    try {
      const res = await this.client.ingestDir(basePath, this.settings.space);
      this.activeSpace = res.repo;
      // Write strictly to a separate read-only projection directory (never overwrite the mutable source vault).
      const projDir = `${basePath.replace(/[\\/]+$/, "")}-nektar-view`;
      await this.client.materializeDir(projDir, res.repo, "obsidian", true, true);
      new Notice(`Ingested ${res.committedFiles} file(s) into Space "${this.activeSpace}" (${res.siphonedLocks} lock(s) sealed); read-only projection at ${projDir}.`);
      await this.refreshActiveNoteNow();
    } catch (err) {
      new Notice(`Ingest failed: ${(err as Error).message}`);
    }
  }

  async syncVaultNow(): Promise<void> {
    return this.connectCurrentVault();
  }

  scheduleRefresh(delayMs = 350): void {
    if (this.refreshTimer !== null) {
      window.clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshActiveNoteNow();
    }, delayMs);
  }

  async refreshActiveNoteNow(): Promise<void> {
    if (!this.activeSpace) {
      await this.resolveVaultSpace();
    }
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = view?.file || this.app.workspace.getActiveFile();
    if (!file || !this.activeSpace) {
      this.activeOverlay = null;
      this.updateStatusBar();
      await this.refreshSidebar();
      return;
    }
    try {
      const content = view ? view.editor.getValue() : await this.app.vault.cachedRead(file);
      const ov = await this.client.proofOverlay(this.activeSpace, file.path, content);
      this.activeOverlay = ov;
      this.pushOverlayToActiveEditor(ov);
    } catch {
      this.activeOverlay = null;
    }
    this.updateStatusBar();
    await this.refreshSidebar();
  }

  private pushOverlayToActiveEditor(ov: NoteProofOverlay | null): void {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const cm = (view?.editor as unknown as { cm?: EditorView })?.cm;
    if (cm) {
      cm.dispatch({ effects: setProofOverlayEffect.of(ov) });
    }
  }

  private forceEditorRefresh(): void {
    this.pushOverlayToActiveEditor(this.activeOverlay);
  }

  private updateStatusBar(): void {
    if (!this.statusBarEl) return;
    if (!this.activeSpace) {
      this.statusBarEl.setText("🔒 Nektar (disconnected)");
      return;
    }
    const ov = this.activeOverlay;
    if (!ov) {
      this.statusBarEl.setText(`🔒 Nektar · ${this.activeSpace}`);
      return;
    }
    const s = ov.summary;
    const parts: string[] = [];
    if (s.verifiedSections > 0) parts.push(`${s.verifiedSections} ✓`);
    if (s.modifiedSections > 0) parts.push(`${s.modifiedSections} edited`);
    if (s.lockedCount > 0) parts.push(`${s.lockedCount} 🔒`);
    if (s.verifiedReceipts > 0) parts.push(`${s.verifiedReceipts} proof`);
    if (s.invalidReceipts > 0) parts.push(`${s.invalidReceipts} ⚠`);
    if (s.latestAnchorTxid) parts.push("BSV");
    this.statusBarEl.setText(`Nektar · ${parts.length ? parts.join(" · ") : this.activeSpace}`);
  }

  async activateInspectorView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(NEKTAR_VIEW_TYPE)[0];
    if (!leaf) {
      const right = workspace.getRightLeaf(false);
      if (!right) return;
      leaf = right;
      await leaf.setViewState({ type: NEKTAR_VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
    await this.refreshSidebar();
  }

  private async refreshSidebar(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(NEKTAR_VIEW_TYPE)) {
      if (leaf.view instanceof NektarInspectorView) {
        await leaf.view.render();
      }
    }
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    await this.resolveVaultSpace();
    await this.refreshActiveNoteNow();
  }
}

class NektarSettingTab extends PluginSettingTab {
  plugin: NektarObsidianPlugin;

  constructor(app: App, plugin: NektarObsidianPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Nektar — Local Proofs & Encrypted Vault" });

    new Setting(containerEl)
      .setName("Testnet mode (:18432 / :18430)")
      .setDesc("Use local Testnet daemons (:18432 memory / :18430 Rules) and isolated ~/.nektar-memory/test/ credentials without Mainnet fallback.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.testnet).onChange(async (val) => {
          this.plugin.settings.testnet = val;
          const cur = (this.plugin.settings.memoryUrl || "").trim().replace(/\/+$/, "");
          if (val && (!cur || cur === DEFAULT_MAINNET_MEMORY_URL || cur === "http://localhost:18422")) {
            this.plugin.settings.memoryUrl = cur === "http://localhost:18422"
              ? "http://localhost:18432"
              : DEFAULT_TESTNET_MEMORY_URL;
          } else if (!val && (!cur || cur === DEFAULT_TESTNET_MEMORY_URL || cur === "http://localhost:18432")) {
            this.plugin.settings.memoryUrl = cur === "http://localhost:18432"
              ? "http://localhost:18422"
              : DEFAULT_MAINNET_MEMORY_URL;
          }
          await this.plugin.saveSettings();
          this.display();
        })
      );

    const defaultLoopbackUrl = this.plugin.settings.testnet
      ? DEFAULT_TESTNET_MEMORY_URL
      : DEFAULT_MAINNET_MEMORY_URL;

    new Setting(containerEl)
      .setName("Local Nektar daemon URL")
      .setDesc("Loopback only (default http://127.0.0.1:18422 mainnet, :18432 testnet). Start nektar-memory with NEKTAR_ALLOWED_ORIGINS=app://obsidian.md.")
      .addText((text) =>
        text
          .setPlaceholder(defaultLoopbackUrl)
          .setValue(this.plugin.settings.memoryUrl)
          .onChange(async (val) => {
            this.plugin.settings.memoryUrl = val.trim() || defaultLoopbackUrl;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Nektar Space override")
      .setDesc("Optional Space name. When blank, auto-reads .nektar-materialize.json or matches the folder name.")
      .addText((text) =>
        text
          .setPlaceholder("auto (from manifest or folder)")
          .setValue(this.plugin.settings.space)
          .onChange(async (val) => {
            this.plugin.settings.space = val.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Auto-relock timeout (minutes)")
      .setDesc("Revealed [!LOCKED] secrets clear automatically from Obsidian RAM after this many minutes.")
      .addSlider((slider) =>
        slider
          .setLimits(1, 30, 1)
          .setValue(this.plugin.settings.autoRelockMinutes)
          .setDynamicTooltip()
          .onChange(async (val) => {
            this.plugin.settings.autoRelockMinutes = val;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Show verified section proof badges")
      .setDesc("Display subtle ✓ Verified / ● Edited badges next to note sections.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showSectionBadges).onChange(async (val) => {
          this.plugin.settings.showSectionBadges = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Show inline nektarr1.* proof chips")
      .setDesc("Render verified Nektar Rules & Memory receipt tokens as clickable inline chips.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showInlineReceipts).onChange(async (val) => {
          this.plugin.settings.showInlineReceipts = val;
          await this.plugin.saveSettings();
        })
      );
  }
}

export { findLockedStubsInText };
