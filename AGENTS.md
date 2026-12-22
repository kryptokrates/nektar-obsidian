# nektar-obsidian — Cockpit Checklist & Guardrails

**North Star ([`../nektar/docs/specs/00-product-thesis.md`](../nektar/docs/specs/00-product-thesis.md)):** Optional desktop Obsidian companion UI over `nektar-memory` (`127.0.0.1:18422`) and `nektar` (`127.0.0.1:18420`). Note: standard Nektar Markdown projection works in Obsidian with **zero plugins**; this plugin adds optional in-RAM `[!LOCKED]` **Locked Vault** cards, section Merkle/BSV badges, inline `nektarr1.*` chips, and branch/rule views.

## 1. Security & UX Invariants

- **Plain-English Access Zones:** Always use **`Public`** (wire `0`), **`Working Memory`** (wire `25`), and **`Locked Vault`** (wire `80`) in UI copy and docs — never `"Robot Judge"` or `"Level-80"`.
- **Zero plaintext secrets on disk & zero JS crypto:** Decrypted **Locked Vault** items live strictly in RAM (auto-relocking on tab switch or 5m idle) and never write back to vault `.md` files. All verification runs via loopback calls to the local Go daemons (`NEKTAR_ALLOWED_ORIGINS=app://obsidian.md`).
- **Loopback-only transport:** Refuse non-loopback daemon URLs and never link to `https://nektar.run/verify`.

## 2. Verification Gates

- `npm test`
- `npm run build`
- `node .agents/skills/spec-delta/scripts/spec-delta-scanner.mjs . --with-siblings`
