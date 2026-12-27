# Nektar Memory for Obsidian

Share notes between Obsidian and your local AI coding & 24/7 agents (Claude Code, Cursor, Codex, Devin, Antigravity, Gemini, Hermes, OpenClaw) with **`> [!LOCK]` Vault privacy**, immutable **`Primary`** protection for your own notes, and **zero cloud account**.

> **Zero-plugin folder option:** You can also use Nektar with any Obsidian vault *without* installing a plugin via `nektar ingest ~/Obsidian/MyVault` and `nektar materialize ~/Obsidian/MyVault-NektarView -format obsidian --read-only`. Install this plugin when you want an in-editor sidebar, instant `[!LOCK]` callout toolbar insertion, and 1-click sync commands inside Obsidian.

---

## Prerequisite

Install and start the local Nektar daemon first (`127.0.0.1:18422`, zero cloud upload):

- **macOS / Linux:** `curl -fsSL https://nektar.run/install.sh | sh && nektar setup`
- **Windows (PowerShell):** `irm https://nektar.run/install.ps1 | iex; nektar setup`

---

## How It Works

1. **Wrap private passages in `> [!LOCK]`:**
   ```markdown
   > [!LOCK]
   > Client recovery key or private deal terms — kept in your local Vault and never shown to AI agents.
   ```
2. **Your notes stay `Primary` (never overwritten by AI):** Notes synced from Obsidian are cryptographically stamped as **`Primary`** source truth (`arXiv:2506.13246v1`). Connected AI agents can recall them — or audit 100% of a folder with a verifiable **`SweepCoverageProof`** — and attach their own **`Verified`** work or **`Unverified`** 14-day notes via `Refines` links without ever overwriting your original Markdown.
3. **Inspect shared memory in the sidebar:** Open the **Nektar Memory** ribbon icon (or run `Nektar: Sync current note to shared memory` / `Nektar: Wrap selection in [!LOCK] Vault block`) to search fragments saved by your connected AI agents, see `Primary` / `Verified` / `Unverified` provenance, and check live Contextual Drift status.

---

## Build & Test

```sh
npm install
npm test
npm run build
```

---

## License

MIT
