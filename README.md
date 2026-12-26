# Nektar for Obsidian (`nektar-obsidian`)

Native Obsidian plugin for **Nektar** — optional companion over Nektar's Immutable Memory fragment architecture (`ingest` → encrypted Memory Fragments → `materialize`, `arXiv:2506.13246v1`). Zero separate browser UI, zero crypto logic in JavaScript, strictly loopback (`127.0.0.1`).

> **Zero environment variables required:** Nektar's local daemon (`127.0.0.1:18422`) allows Obsidian's desktop origin (`app://obsidian.md`) out of the box when `nektar up` is running (only set `NEKTAR_ALLOWED_ORIGINS` if you need additional custom origins).

## Quick Start

1. **Install & start Nektar** (once):
   - macOS / Linux: `curl -fsSL https://nektar.run/install.sh | sh && nektar setup`
   - Windows (PowerShell): `irm https://nektar.run/install.ps1 | iex; nektar setup`
2. **Connect your vault** (either via CLI or Hermes `/nektar connect`):
   ```bash
   nektar ingest ~/Obsidian/MyVault
   nektar materialize ~/Obsidian/MyVault -format obsidian
   ```
   *(Already works with zero Obsidian plugins — `[[wikilinks]]`, `#tags`, `MEMORY.md`, `_nektar/ACTIVE_RULES.md`, and redacted `> [!LOCKED]` stubs work natively.)*
3. **Install this native plugin (1 command)** for in-RAM Vault secret cards, inline proof badges, and the cross-space right sidebar:
   ```bash
   npx --yes github:kryptokrates/nektar-obsidian ~/Obsidian/MyVault
   ```
   *(Omit the path to auto-detect your active vault from `obsidian.json`, or pass `--all` for all vaults. Also caches the bundle in `~/.nektar/obsidian-plugin` so Hermes `/nektar connect` can auto-install it offline into future vaults.)*
4. **Open Obsidian** — if Community Plugins are still in Restricted Mode, click **Turn on community plugins** once; **Nektar** is already enabled.

## Features
- **In-RAM Vault Cards:** Reveal, edit, re-seal, or unlock redacted `> [!LOCKED]` placeholder stubs (created from your `> [!LOCK]` blocks) directly inside Obsidian without plaintext ever touching disk (auto-relocks on tab switch or after 5 minutes).
- **Verified Section Merkle Inclusion Badges:** Subtle `✓ Verified · BSV`, `✓ Verified`, and `● Edited` pills next to note sections — click any badge to inspect the Merkle leaf, `hdp`, Git commit, and Oracle-of-Record BSV anchor `txid`.
- **Inline `nektarr1.*` Reconstructive Certificate Chips:** Any Nektar Policy Graph or Memory proof token renders as a clickable inline chip (`✓ PROVEN · BSV`, `✕ DENIED`, `⚠ INVALID PROOF`).
- **Native Right Sidebar (`Nektar`):** 5 tabs inside Obsidian — **Proofs**, **Memory** (all-spaces `Context` & `Public` Memory Fragments across the Access Lattice with inline human editing over parameterless `POST /v1/rpc`), **Vault** (separated `bsecret://` Doors & `[!LOCK]` secrets with 30s RAM reveal), **Branches** (`main` vs draft diffs & commit log), and **Rules** (live `Public` & `Context` Policy Graph clauses).
- **Zero Background Watcher:** Auto-detects the Space from `.nektar-materialize.json`, plugin Settings override, or folder slug match via `GET /v1/spaces`, and imports edits on demand via `POST /v1/ingest`.

## Build & Manual Install
```bash
npm install
npm run build
npm test
node install.mjs ~/Obsidian/MyVault   # or copy manifest.json, main.js, styles.css into <vault>/.obsidian/plugins/nektar/
```
