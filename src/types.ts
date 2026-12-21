export interface NektarSettings {
  memoryUrl: string;
  space: string;
  testnet: boolean;
  autoRelockMinutes: number;
  showSectionBadges: boolean;
  showInlineReceipts: boolean;
}

export const DEFAULT_SETTINGS: NektarSettings = {
  memoryUrl: "http://127.0.0.1:18422",
  space: "",
  testnet: false,
  autoRelockMinutes: 5,
  showSectionBadges: true,
  showInlineReceipts: true,
};

export interface SpaceSummary {
  repo: string;
  state?: string;
  headCommit?: string;
}

export interface IngestResult {
  ok: boolean;
  repo: string;
  branch: string;
  committedFiles: number;
  createdFragments: number;
  siphonedLocks: number;
  headCommit?: string;
}

export interface MaterializeResult {
  ok: boolean;
  space: string;
  branch: string;
  format: string;
  outPath: string;
  materializedFiles?: string[];
  redactedLocks: number;
}

export interface SectionProofOverlay {
  slug: string;
  path: string;
  heading: string;
  level: number;
  lineStart: number;
  lineEnd: number;
  startByte: number;
  endByte: number;
  status: "verified" | "modified" | "uncommitted";
  finality: "block_settled" | "mempool_accepted" | "local_signed" | "uncommitted";
  seq?: number;
  hdp?: string;
  leaf?: string;
  commitHash?: string;
  anchorTxid?: string;
  batchN?: number;
  createdAt?: number;
}

export interface LockedStubOverlay {
  space: string;
  seq: number;
  ehPrefix?: string;
  lineStart: number;
  lineEnd: number;
  startByte: number;
  endByte: number;
  exists: boolean;
  finality: string;
  anchorTxid?: string;
  createdAt?: number;
}

export interface ReceiptProofOverlay {
  token: string;
  line: number;
  startByte: number;
  endByte: number;
  ok: boolean;
  verdict: "PROVEN" | "DENIED" | "UNPROVABLE" | "VERIFIED" | "INVALID";
  finality?: string;
  shard?: string;
  answer?: string;
  reason?: string;
  receiptHash?: string;
  derivationsVerified?: number;
  citationsChecked?: number;
  citationsMined?: number;
  citationsBroadcast?: number;
  traceText?: string;
}

export interface NoteProofSummary {
  verifiedSections: number;
  modifiedSections: number;
  uncommittedCount: number;
  lockedCount: number;
  verifiedReceipts: number;
  invalidReceipts: number;
  headCommit?: string;
  latestAnchorTxid?: string;
  branches?: string[];
}

export interface NoteProofOverlay {
  space: string;
  path: string;
  sections: SectionProofOverlay[];
  lockedStubs: LockedStubOverlay[];
  receipts: ReceiptProofOverlay[];
  summary: NoteProofSummary;
  truthNote: string;
}

export interface LockedVaultItem {
  space: string;
  seq: number;
  path?: string;
  ehShort: string;
  createdAt: number;
  text?: string;
  attachedVault?: string;
  diskRelPath?: string;
  hasDiskStub: boolean;
  canUnlockToDisk: boolean;
}

export interface UnlockVaultItemResult {
  space: string;
  seq: number;
  diskPath: string;
  diskRelPath: string;
  mode: "inline_stub" | "new_file";
}

export interface SpaceBranchInfo {
  branch: string;
  headCommit: string;
  updatedAt?: number;
}

export interface SpaceDiffChange {
  path: string;
  kind: string;
  fromText?: string;
  toText?: string;
}

export interface SpaceCommitInfo {
  commitHash: string;
  branch?: string;
  message?: string;
  createdAt?: number;
  anchorTxid?: string;
}

export interface RulebookSchemaSummary {
  shard: string;
  maxTier: number;
  aboxRoot: string;
  rulesRoot: string;
  currentEpoch: number;
  factCount: number;
  ruleCount: number;
  prohibitions?: string[];
  requiredInputs?: string[];
  rulesByTier?: Record<string, string[]>;
}
