# Nektar for Obsidian (`nektar-obsidian`)

Native Obsidian plugin for **Nektar** — zero separate browser UI, zero crypto logic in JavaScript. Everything runs against your local Nektar daemon (`127.0.0.1:18422`) with auto-discovered loopback authentication.

## Features
- **In-RAM `[!LOCKED]` Cards:** Reveal, edit, re-seal, or unlock `> [!LOCKED]` blocks directly inside Obsidian without plaintext ever touching disk (auto-relocks on tab switch or after 5 minutes).
- **Verified Section Proof Badges:** Subtle `✓ Verified · BSV`, `✓ Verified`, and `● Edited` pills next to note sections — click any badge to inspect the Merkle leaf, `hdp`, Git commit, and BSV anchor `txid`.
- **Inline `nektarr1.*` Proof Chips:** Any Robot Judge or Memory receipt token renders as a clickable inline chip (`✓ PROVEN · BSV`, `✕ DENIED`, `⚠ INVALID RECEIPT`).
- **Native Right Sidebar (`Nektar`):** 4 tabs inside Obsidian — **Proofs**, **Vault 🔒** (including diskless Level-80 notes), **Branches** (`main` vs draft diffs & commit log), and **Rules** (live Tier ≤ 25 Robot Judge rules).

## Build
```bash
npm install
npm run build
npm test
```
Copy `manifest.json`, `main.js`, and `styles.css` into `<your-vault>/.obsidian/plugins/nektar/` (or let `/nektar connect` in Hermes install it automatically).
