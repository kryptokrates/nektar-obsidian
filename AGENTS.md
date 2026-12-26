# nektar-obsidian — Cockpit Checklist & Guardrails

**North Star ([`../nektar/docs/specs/00-product-thesis.md`](../nektar/docs/specs/00-product-thesis.md)):** Optional desktop Obsidian companion UI over `nektar-memory` (`127.0.0.1:18422`) and `nektar` (`127.0.0.1:18420`). Note: standard Nektar Markdown projection works in Obsidian with **zero plugins**; this plugin adds optional in-RAM `[!LOCKED]` **Vault** cards, section Merkle Inclusion Proof / Oracle-of-Record badges, inline `nektarr1.*` Reconstructive Certificate chips, and branch / Policy Graph views (`arXiv:2506.13246v1`).

## 1. Security & UX Invariants

- **Access Lattice & Access Levels (`arXiv:2506.13246v1` §§6–7, App E):** Always use the three one-word Access Levels **`Public`** (wire `0`), **`Context`** (wire `25`), and **`Vault`** (wire `80`) in UI copy and docs — never `"Robot Judge"` or raw `"Level-80"` integer labels (wire parsers retain `working_memory` / `locked_vault` compatibility only).
- **Zero plaintext secrets on disk & zero JS crypto:** Decrypted **Vault** fragments live strictly in RAM (auto-relocking on tab switch or 5m idle) and never write back to vault `.md` files. All verification runs via loopback calls to the local Go daemons (`NEKTAR_ALLOWED_ORIGINS=app://obsidian.md`).
- **Loopback-only transport:** Refuse non-loopback daemon URLs and never link to `https://nektar.run/verify`.

## 2. Verification Gates

- `npm test`
- `npm run build`
- `node .agents/skills/spec-delta/scripts/spec-delta-scanner.mjs . --with-siblings`
