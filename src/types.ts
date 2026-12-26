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

export interface VaultFragmentItem {
  space: string;
  seq: number;
  path?: string;
  ehShort: string;
  createdAt: number;
  text?: string;
  hdp?: string;
  leaf?: string;
  supersedes?: number;
  attachedVault?: string;
  diskRelPath?: string;
  hasDiskStub: boolean;
  canUnlockToDisk: boolean;
}

export type LockedVaultItem = VaultFragmentItem;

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

export interface PolicyGraphSchemaSummary {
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

export type RulebookSchemaSummary = PolicyGraphSchemaSummary;

export interface FragmentViewRow {
  space: string;
  seq: number;
  hdp: string;
  accessZone: string;
  domain: string;
  epoch: number;
  class?: string;
  path?: string;
  createdAt: number;
  anchorTxid?: string;
  paused?: boolean;
  visible: boolean;
  canSupersede: boolean;
  sealReason?: string;
  previewText?: string;
  isAuthority?: boolean;
  authorityConflictSeq?: number;
  enforcedGate?: boolean;
  freshnessStatus?: string;
  epistemicBasis?: string;
}

export interface FragmentListResult {
  space: string;
  currentEpoch: number;
  activeLawCount: number;
  viewerKind: string;
  viewerLabel: string;
  visibleCount: number;
  sealedCount: number;
  fragments: FragmentViewRow[];
}

export interface FragmentExploreRoot {
  space: string;
  seq: number;
  hdp: string;
  leaf: string;
  zone?: string;
  level: number;
  domain: string;
  epoch: number;
  class?: string;
  path?: string;
  commitHash?: string;
  transitionHash?: string;
  batchN?: number;
  anchorTxid?: string;
  text?: string;
  dangling?: boolean;
  forgotten?: boolean;
  author?: string;
  authorLabel?: string;
  version?: number;
  hasHistory?: boolean;
}

export interface FragmentExploreNode {
  space: string;
  seq: number;
  hdp?: string;
  leaf?: string;
  relation: string;
  depth?: number;
  level?: number;
  domain?: string;
  epoch?: number;
  class?: string;
  path?: string;
  snippet?: string;
  dangling?: boolean;
  forgotten?: boolean;
  fromSpace?: string;
  fromSeq?: number;
  author?: string;
  authorLabel?: string;
  version?: number;
  hasHistory?: boolean;
}

export interface FragmentExploreEdge {
  fromSpace: string;
  fromSeq: number;
  toSpace: string;
  toSeq: number;
  kind: string;
  targetHdp?: string;
  targetLeaf?: string;
  dangling?: boolean;
}

export interface FragmentExploreReceipt {
  receiptHash: string;
  token: string;
  createdAt: number;
  tier?: number;
}

export interface FragmentExploreBacklink {
  space: string;
  seq: number;
  kind: string;
  snippet?: string;
}

export interface FragmentLineageVertex {
  space: string;
  seq: number;
  hdp?: string;
  leaf?: string;
  relation: string;
  reason?: string;
  accessZone?: string;
  domain?: string;
  epoch?: number;
  createdAt?: number;
  anchorTxid?: string;
}

export interface FragmentLineageReport {
  space: string;
  seq: number;
  hdp: string;
  leaf: string;
  commitHash?: string;
  accessZone?: string;
  domain?: string;
  epoch?: number;
  epistemicBasis?: string;
  decayRemainingSec?: number;
  isAuthority?: boolean;
  authorityConflictSeq?: number;
  vertices?: FragmentLineageVertex[];
}

export interface FragmentExploreReport {
  space: string;
  seq: number;
  root: FragmentExploreRoot;
  ancestors: FragmentExploreNode[];
  descendants: FragmentExploreNode[];
  edges: FragmentExploreEdge[];
  receipts: FragmentExploreReceipt[];
  backlinks: FragmentExploreBacklink[];
  vertices?: FragmentLineageVertex[];
}

export interface MemoryRPCSpaceChip {
  name: string;
  contextCount: number;
  publicCount: number;
  totalCount: number;
}

export interface MemoryRPCCard {
  id: string;
  space: string;
  seq: number;
  hdp: string;
  zone: "context" | "public";
  zoneLabel: string;
  domain: string;
  epoch: number;
  text: string;
  createdAt: number;
  anchorTxid?: string;
  author?: string;
  authorLabel?: string;
  version: number;
  hasHistory: boolean;
  isHumanTruth: boolean;
  canEdit: boolean;
  canMakePublic: boolean;
  publicBlockReason?: string;
}

export interface MemoryRPCVersionNode {
  version: number;
  space: string;
  seq: number;
  hdp: string;
  zone: string;
  zoneLabel: string;
  author?: string;
  authorLabel?: string;
  isHumanTruth?: boolean;
  text: string;
  diffLines?: string[];
  diffSummary?: string;
  reason?: string;
  createdAt: number;
  isActive: boolean;
}

export interface MemoryRPCHistoryResult {
  ok: boolean;
  space: string;
  tipSeq: number;
  currentVersion: number;
  author?: string;
  authorLabel?: string;
  readOnly?: boolean;
  versions?: MemoryRPCVersionNode[];
  history?: MemoryRPCVersionNode[];
}

export interface MemoryRPCFeedResult {
  ok: boolean;
  spaces: MemoryRPCSpaceChip[];
  items: MemoryRPCCard[];
  contextTotal: number;
  publicTotal: number;
  vaultTotal: number;
}

export interface VaultRPCSecretItem {
  id: string;
  kind: "door" | "lock";
  space: string;
  seq?: number;
  name: string;
  handle?: string;
  masked: string;
  ehShort?: string;
  createdAt: number;
  stale?: boolean;
}

export interface VaultRPCListResult {
  ok: boolean;
  totalCount: number;
  items: VaultRPCSecretItem[];
}
