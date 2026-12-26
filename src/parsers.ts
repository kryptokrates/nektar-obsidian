export interface ParsedLockedStub {
  space: string;
  seq: number;
  ehPrefix: string;
  from: number;
  to: number;
}

export interface ParsedLockedCallout {
  space: string;
  seq: number;
  ehPrefix: string;
}

export interface ParsedReceiptMatch {
  token: string;
  from: number;
  to: number;
}

const RE_LOCKED_HEADER = /^>\s*\[!LOCKED\]/i;
const RE_REF_TOKEN = /`([a-zA-Z0-9._/-]+)#([0-9]+)`/;
const RE_EH_TOKEN = /`eh:([0-9a-fA-F]{8,64})`/;
const RE_READING_REF_TOKEN = /([a-zA-Z0-9._/-]+)#([0-9]+)/;
const RE_READING_EH_TOKEN = /eh:([0-9a-fA-F]{8,64})/i;
const RE_HEX_EH = /^[0-9a-f]{8,64}$/;
const RE_RECEIPT = /\b(nektarr1\.[A-Za-z0-9_-]{20,})\b/g;

/**
 * Formats the canonical 1-line `[!LOCKED]` Markdown stub matching
 * `nektar-memory/internal/mdsync/siphon_render.go:FormatLockedStub` verbatim.
 */
export function formatLockedStub(space: string, seq: number, ehHex?: string): string {
  const cleanEh = (ehHex || "").trim().toLowerCase();
  const ehShort = RE_HEX_EH.test(cleanEh) ? cleanEh.slice(0, 16) : "00000000";
  return `> [!LOCKED] Encrypted in Nektar (\`${space}#${seq}\` · \`eh:${ehShort}\`)\n`;
}

/**
 * Parses Reading View blockquote / callout text (where Obsidian strips backticks into `<code>`)
 * and returns `{ space, seq, ehPrefix }` if it represents a `[!LOCKED]` stub.
 */
export function parseLockedCalloutText(rawText: string, dataCallout?: string | null): ParsedLockedCallout | null {
  const text = (rawText || "").trim();
  const refMatch = RE_READING_REF_TOKEN.exec(text);
  if (!refMatch) return null;
  const isLockedCallout =
    (dataCallout || "").toLowerCase() === "locked" ||
    text.toUpperCase().includes("[!LOCKED]") ||
    text.includes("Encrypted in Nektar") ||
    text.includes("Sealed in Nektar");
  if (!isLockedCallout) return null;
  const seq = Number.parseInt(refMatch[2], 10);
  if (!Number.isFinite(seq) || seq <= 0) return null;
  const ehMatch = RE_READING_EH_TOKEN.exec(text);
  return {
    space: refMatch[1],
    seq,
    ehPrefix: ehMatch ? ehMatch[1].toLowerCase() : "",
  };
}

/**
 * Maps wire level/zone strings or numeric strata into one-word Access Levels
 * in the Access Lattice (Public · Context · Vault, arXiv:2506.13246v1 §§6–7, App E).
 */
export function formatAccessLevel(zone?: string, level?: number): string {
  const norm = (zone || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (norm === "public" || norm === "0") return "Public";
  if (norm === "context" || norm === "working_memory" || norm === "working" || norm === "private" || norm === "25") {
    return "Context";
  }
  if (norm === "vault" || norm === "locked_vault" || norm === "locked" || norm === "only_me" || norm === "onlyme" || norm === "80") {
    return "Vault";
  }
  if (typeof level === "number" && Number.isFinite(level)) {
    if (level >= 80) return "Vault";
    if (level >= 25) return "Context";
    return "Public";
  }
  return "Public";
}

export const formatAccessZone = formatAccessLevel;

export function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    const h = u.hostname.toLowerCase();
    return (u.protocol === "http:" || u.protocol === "https:") &&
      (h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]");
  } catch {
    return false;
  }
}

/**
 * Parses `> [!LOCKED]` callout blocks (1-line or multi-line legacy stubs) in a Markdown document
 * and returns their exact character offsets plus `(space, seq, ehPrefix)`.
 */
export function findLockedStubsInText(text: string): ParsedLockedStub[] {
  const out: ParsedLockedStub[] = [];
  const len = text.length;
  let pos = 0;

  while (pos < len) {
    let lineEnd = text.indexOf("\n", pos);
    if (lineEnd === -1) lineEnd = len;
    const line = text.slice(pos, lineEnd).replace(/\r$/, "");

    if (RE_LOCKED_HEADER.test(line.trimStart())) {
      const blockStart = pos;
      let blockEnd = lineEnd;
      let cursor = lineEnd < len ? lineEnd + 1 : len;
      while (cursor < len) {
        let nextEnd = text.indexOf("\n", cursor);
        if (nextEnd === -1) nextEnd = len;
        const nextLine = text.slice(cursor, nextEnd).replace(/\r$/, "");
        if (!nextLine.trimStart().startsWith(">")) {
          break;
        }
        blockEnd = nextEnd;
        cursor = nextEnd < len ? nextEnd + 1 : len;
      }
      const rawBlock = text.slice(blockStart, blockEnd);
      const refMatch = RE_REF_TOKEN.exec(rawBlock);
      if (refMatch) {
        const seq = Number.parseInt(refMatch[2], 10);
        if (Number.isFinite(seq) && seq > 0) {
          const ehMatch = RE_EH_TOKEN.exec(rawBlock);
          out.push({
            space: refMatch[1],
            seq,
            ehPrefix: ehMatch ? ehMatch[1].toLowerCase() : "",
            from: blockStart,
            to: blockEnd,
          });
        }
      }
      pos = cursor;
      continue;
    }

    pos = lineEnd < len ? lineEnd + 1 : len;
  }

  return out;
}

export function findReceiptTokensInText(text: string): ParsedReceiptMatch[] {
  const out: ParsedReceiptMatch[] = [];
  RE_RECEIPT.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = RE_RECEIPT.exec(text)) !== null) {
    out.push({
      token: m[1],
      from: m.index,
      to: m.index + m[1].length,
    });
  }
  return out;
}

export function formatFinalityShort(finality?: string): string {
  switch (finality) {
    case "block_settled":
      return "BSV Mined";
    case "mempool_accepted":
      return "BSV Anchored";
    case "local_signed":
      return "Signed";
    default:
      return "Uncommitted";
  }
}

export function shortHash(h?: string, n = 12): string {
  if (!h) return "";
  return h.length > n ? `${h.slice(0, n)}…` : h;
}
