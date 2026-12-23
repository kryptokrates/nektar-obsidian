# Nektar for Obsidian (`nektar-obsidian`)

Native Obsidian plugin for **Nektar v1.2.4+** — optional companion over Nektar's fragment-first architecture (`ingest` → Fragments → `materialize`). Zero separate browser UI, zero crypto logic in JavaScript.

> **Required daemon env var (opt-in CORS):** Start `nektar-memory` with `NEKTAR_ALLOWED_ORIGINS=app://obsidian.md` (comma-separated if adding more origins). By default `nektar-memory` trusts zero external app origins.

## Features
- **In-RAM Locked Vault Cards:** Reveal, edit, re-seal, or unlock redacted `> [!LOCKED]` placeholder stubs (created from your `> [!LOCK]` blocks) directly inside Obsidian without plaintext ever touching disk (auto-relocks on tab switch or after 5 minutes).
- **Verified Section Proof Badges:** Subtle `✓ Verified · BSV`, `✓ Verified`, and `● Edited` pills next to note sections — click any badge to inspect the Merkle leaf, `hdp`, Git commit, and BSV anchor `txid`.
- **Inline `nektarr1.*` Proof Chips:** Any Nektar Immune System or Memory receipt token renders as a clickable inline chip (`✓ PROVEN · BSV`, `✕ DENIED`, `⚠ INVALID RECEIPT`).
- **Native Right Sidebar (`Nektar`):** 4 tabs inside Obsidian — **Proofs**, **Vault 🔒** (including diskless **Locked Vault** notes), **Branches** (`main` vs draft diffs & commit log), and **Rules** (live `Public` & `Working Memory` Immune System rules).
- **Zero Background Watcher:** Auto-detects the Space from `.nektar-materialize.json`, plugin Settings override, or folder slug match via `GET /v1/spaces`, and imports edits on demand via `POST /v1/ingest`.

## Build
```bash
npm install
npm run build
npm test
```
Copy `manifest.json`, `main.js`, and `styles.css` into `<your-vault>/.obsidian/plugins/nektar/` (or let `/nektar connect` in Hermes install it automatically).
