export interface ParsedLockedStub {
  space: string;
  seq: number;
  ehPrefix: string;
  from: number;
  to: number;
}

export interface ParsedReceiptMatch {
  token: string;
  from: number;
  to: number;
}

const RE_LOCKED_HEADER = /^>\s*\[!LOCKED\]/i;
const RE_REF_TOKEN = /`([a-zA-Z0-9._/-]+)#([0-9]+)`/;
const RE_EH_TOKEN = /`eh:([0-9a-fA-F]{8,64})`/;
const RE_RECEIPT = /\b(nektarr1\.[A-Za-z0-9_-]{20,})\b/g;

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
