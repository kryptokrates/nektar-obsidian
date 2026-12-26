import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { isLoopbackUrl } from "./parsers";
import type {
  FragmentExploreNode,
  FragmentExploreReport,
  FragmentLineageReport,
  FragmentListResult,
  IngestResult,
  LockedVaultItem,
  MaterializeResult,
  NektarSettings,
  NoteProofOverlay,
  RulebookSchemaSummary,
  SpaceBranchInfo,
  SpaceCommitInfo,
  SpaceDiffChange,
  SpaceSummary,
  UnlockVaultItemResult,
} from "./types";

export class NektarHttpError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "NektarHttpError";
    this.status = status;
  }
}

function accessLevelFromWire(zone?: string): number {
  const norm = (zone || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (norm === "vault" || norm === "locked_vault" || norm === "locked" || norm === "only_me" || norm === "onlyme" || norm === "80") {
    return 80;
  }
  if (norm === "context" || norm === "working_memory" || norm === "working" || norm === "private" || norm === "25") {
    return 25;
  }
  return 0;
}

function normalizeLineageToExplore(lineage: FragmentLineageReport): FragmentExploreReport {
  const vertices = Array.isArray(lineage.vertices) ? lineage.vertices : [];
  const selfVertex = vertices.find((v) => v.relation === "self" || (v.space === lineage.space && v.seq === lineage.seq));
  const ancestors: FragmentExploreNode[] = [];
  const descendants: FragmentExploreNode[] = [];
  for (const v of vertices) {
    if (v.relation === "self") continue;
    const node: FragmentExploreNode = {
      space: v.space,
      seq: v.seq,
      hdp: v.hdp || "",
      leaf: v.leaf || "",
      relation: v.relation || "ancestor",
      depth: 1,
      level: accessLevelFromWire(v.accessZone),
      domain: v.domain || "",
      epoch: v.epoch || 1,
      fromSpace: lineage.space,
      fromSeq: lineage.seq,
    };
    if (v.relation === "superseded_by") {
      descendants.push(node);
    } else {
      ancestors.push(node);
    }
  }
  const zone = lineage.accessZone || selfVertex?.accessZone || "";
  return {
    space: lineage.space,
    seq: lineage.seq,
    root: {
      space: lineage.space,
      seq: lineage.seq,
      hdp: lineage.hdp || selfVertex?.hdp || "",
      leaf: lineage.leaf || selfVertex?.leaf || "",
      zone,
      level: accessLevelFromWire(zone),
      domain: lineage.domain || selfVertex?.domain || "",
      epoch: lineage.epoch || selfVertex?.epoch || 1,
      commitHash: lineage.commitHash || "",
      anchorTxid: selfVertex?.anchorTxid || "",
      dangling: false,
      forgotten: false,
    },
    ancestors,
    descendants,
    edges: [],
    receipts: [],
    backlinks: [],
    vertices,
  };
}

export const DEFAULT_MAINNET_MEMORY_URL = "http://127.0.0.1:18422";
export const DEFAULT_TESTNET_MEMORY_URL = "http://127.0.0.1:18432";
export const DEFAULT_MAINNET_JUDGE_URL = "http://127.0.0.1:18420";
export const DEFAULT_TESTNET_JUDGE_URL = "http://127.0.0.1:18430";

export class NektarClient {
  private getSettings: () => NektarSettings;

  constructor(getSettings: () => NektarSettings) {
    this.getSettings = getSettings;
  }

  getTargetNetwork(): "main" | "test" {
    const s = this.getSettings();
    if (s.testnet) {
      return "test";
    }
    const raw = (s.memoryUrl || "").trim();
    if (raw.includes(":18432") || raw.includes(":18430")) {
      return "test";
    }
    return "main";
  }

  getBaseUrl(): string {
    const s = this.getSettings();
    const raw = (s.memoryUrl || "").trim().replace(/\/+$/, "");
    if (!raw) {
      return s.testnet ? DEFAULT_TESTNET_MEMORY_URL : DEFAULT_MAINNET_MEMORY_URL;
    }
    if (s.testnet && (raw === DEFAULT_MAINNET_MEMORY_URL || raw === "http://localhost:18422")) {
      return raw.replace(":18422", ":18432");
    }
    if (!s.testnet && (raw === DEFAULT_TESTNET_MEMORY_URL || raw === "http://localhost:18432")) {
      return raw;
    }
    return raw;
  }

  getJudgeBaseUrl(): string {
    return this.getTargetNetwork() === "test" ? DEFAULT_TESTNET_JUDGE_URL : DEFAULT_MAINNET_JUDGE_URL;
  }

  readLocalAuthToken(homeDir = os.homedir()): string {
    const base = this.getBaseUrl();
    if (!isLoopbackUrl(base)) {
      return "";
    }
    const net = this.getTargetNetwork();
    const tokenPath = path.join(homeDir, ".nektar-memory", net, "http-token");
    try {
      if (fs.existsSync(tokenPath)) {
        const tok = fs.readFileSync(tokenPath, "utf8").trim();
        if (tok) return tok;
      }
    } catch {
      // ignore unreadable token path
    }
    return "";
  }

  readLocalJudgeAuthToken(homeDir = os.homedir()): string {
    const judgeBase = this.getJudgeBaseUrl();
    if (!isLoopbackUrl(judgeBase)) {
      return "";
    }
    const net = this.getTargetNetwork();
    for (const fname of ["operator-token", "http-token"]) {
      const tokenPath = path.join(homeDir, ".nektar", net, fname);
      try {
        if (fs.existsSync(tokenPath)) {
          const tok = fs.readFileSync(tokenPath, "utf8").trim();
          if (tok) return tok;
        }
      } catch {
        // ignore unreadable token path
      }
    }
    return "";
  }

  private async request<T>(method: "GET" | "POST", apiPath: string, body?: unknown): Promise<T> {
    const base = this.getBaseUrl();
    if (!isLoopbackUrl(base)) {
      throw new Error("Refusing non-loopback Nektar URL; Nektar only talks to 127.0.0.1 / localhost.");
    }
    const token = this.readLocalAuthToken();
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Nektar-CSRF": "1",
      "X-Nektar-Client": "owner:obsidian",
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    let payload: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }

    let resp: Response;
    try {
      resp = await fetch(`${base}${apiPath}`, {
        method,
        headers,
        body: payload,
      });
    } catch (primaryErr) {
      const judgeBase = this.getJudgeBaseUrl();
      if (!isLoopbackUrl(judgeBase) || base.startsWith(judgeBase)) {
        throw primaryErr;
      }
      const proxyPath = apiPath.startsWith("/v1/")
        ? `/v1/memory${apiPath.slice(3)}`
        : `/v1/memory${apiPath}`;
      const proxyHeaders = { ...headers };
      const judgeTok = this.readLocalJudgeAuthToken();
      if (judgeTok) {
        proxyHeaders.Authorization = `Bearer ${judgeTok}`;
      }
      resp = await fetch(`${judgeBase}${proxyPath}`, {
        method,
        headers: proxyHeaders,
        body: payload,
      });
    }
    const text = await resp.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (!resp.ok) {
        throw new Error(`Nektar daemon HTTP ${resp.status}: ${text.slice(0, 160)}`);
      }
    }
    if (!resp.ok || parsed.ok === false) {
      const msg = typeof parsed.error === "string" && parsed.error
        ? parsed.error
        : `Nektar daemon HTTP ${resp.status}`;
      if (!resp.ok) {
        throw new NektarHttpError(msg, resp.status);
      }
      throw new Error(msg);
    }
    return parsed as T;
  }

  async checkHealth(): Promise<boolean> {
    try {
      const res = await this.request<{ ok: boolean }>("GET", "/v1/health");
      return Boolean(res.ok);
    } catch {
      return false;
    }
  }

  async listSpaces(): Promise<SpaceSummary[]> {
    const res = await this.request<{ spaces?: SpaceSummary[] }>("GET", "/v1/spaces");
    return Array.isArray(res.spaces) ? res.spaces : [];
  }

  async ingestDir(vaultPath: string, space?: string): Promise<IngestResult> {
    return this.request<IngestResult>("POST", "/v1/ingest", {
      source: vaultPath,
      repo: (space || "").trim() || deriveSpaceSlug(vaultPath),
    });
  }

  async materializeDir(
    projectionPath: string,
    space: string,
    format = "obsidian",
    force = false,
    readOnlyChmod = true
  ): Promise<MaterializeResult> {
    const res = await this.request<{ ok?: boolean; result?: MaterializeResult } & Partial<MaterializeResult>>(
      "POST",
      "/v1/materialize",
      {
        space,
        outPath: projectionPath,
        format,
        force,
        readOnlyChmod,
      }
    );
    if (res && typeof res === "object" && res.result && typeof res.result === "object") {
      return {
        ...res.result,
        ok: res.ok ?? res.result.ok ?? true,
      };
    }
    return res as MaterializeResult;
  }

  readManifestSpace(vaultBasePath: string): string | null {
    const manifestPath = path.join(vaultBasePath, ".nektar-materialize.json");
    try {
      if (!fs.existsSync(manifestPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { space?: unknown };
      return typeof parsed.space === "string" && parsed.space.trim() ? parsed.space.trim() : null;
    } catch {
      return null;
    }
  }

  async resolveSpaceForVaultPath(vaultBasePath: string): Promise<string | null> {
    const fromManifest = this.readManifestSpace(vaultBasePath);
    if (fromManifest) return fromManifest;
    const slug = deriveSpaceSlug(vaultBasePath).toLowerCase();
    const spaces = await this.listSpaces();
    const exact = spaces.find((s) => s.repo.toLowerCase() === slug);
    if (exact) return exact.repo;
    const projPrefix = `project/${slug}`;
    const proj = spaces.find((s) => {
      const low = s.repo.toLowerCase();
      return low === projPrefix || low.startsWith(`${projPrefix}-`);
    });
    return proj ? proj.repo : null;
  }

  async proofOverlay(space: string, relPath: string, content: string): Promise<NoteProofOverlay> {
    const res = await this.request<{ overlay: NoteProofOverlay }>(
      "POST",
      `/v1/spaces/${encodeURIComponent(space)}/proof-overlay`,
      { path: relPath, content }
    );
    return res.overlay;
  }

  async listLockedItems(space?: string): Promise<LockedVaultItem[]> {
    const res = await this.request<{ items?: LockedVaultItem[] }>("POST", "/v1/vault/items/list", {
      space: space || "",
    });
    return Array.isArray(res.items) ? res.items : [];
  }

  async readLockedItem(space: string, seq: number): Promise<LockedVaultItem> {
    const res = await this.request<{ item: LockedVaultItem }>("POST", "/v1/vault/items/read", {
      space,
      seq,
    });
    return res.item;
  }

  async saveLockedItem(space: string, seq: number, text: string): Promise<LockedVaultItem> {
    const res = await this.request<{ item: LockedVaultItem }>("POST", "/v1/vault/items/save", {
      space,
      seq,
      text,
    });
    return res.item;
  }

  async lockNewSecret(
    space: string,
    text: string
  ): Promise<{ seq?: number; hdp?: string; leaf?: string; eh?: string; ehShort?: string }> {
    return this.request<{ seq?: number; hdp?: string; leaf?: string; eh?: string; ehShort?: string }>(
      "POST",
      "/v1/remember",
      {
        shard: space,
        text,
        level: 80,
      }
    );
  }

  async listFragments(
    space: string,
    opts?: { domain?: string; zone?: string; q?: string; limit?: number }
  ): Promise<FragmentListResult> {
    const params = new URLSearchParams();
    if (opts?.domain?.trim()) params.set("domain", opts.domain.trim());
    if (opts?.zone?.trim()) params.set("zone", opts.zone.trim());
    if (opts?.q?.trim()) params.set("q", opts.q.trim());
    if (typeof opts?.limit === "number" && opts.limit > 0) params.set("limit", String(Math.floor(opts.limit)));
    const qs = params.toString();
    const res = await this.request<FragmentListResult>(
      "GET",
      `/v1/spaces/${encodeURIComponent(space)}/fragments${qs ? `?${qs}` : ""}`
    );
    return {
      ...res,
      fragments: Array.isArray(res.fragments) ? res.fragments : [],
    };
  }

  async exploreFragment(space: string, seq: number): Promise<FragmentExploreReport> {
    const base = `/v1/spaces/${encodeURIComponent(space)}/fragments/${encodeURIComponent(String(seq))}`;
    try {
      const res = await this.request<FragmentExploreReport>("GET", `${base}/explore`);
      return {
        ...res,
        ancestors: Array.isArray(res.ancestors) ? res.ancestors : [],
        descendants: Array.isArray(res.descendants) ? res.descendants : [],
        edges: Array.isArray(res.edges) ? res.edges : [],
        receipts: Array.isArray(res.receipts) ? res.receipts : [],
        backlinks: Array.isArray(res.backlinks) ? res.backlinks : [],
        vertices: Array.isArray(res.vertices) ? res.vertices : [],
      };
    } catch (err) {
      if (err instanceof NektarHttpError && err.status === 404) {
        const lineage = await this.request<FragmentLineageReport>("GET", `${base}/lineage`);
        return normalizeLineageToExplore(lineage);
      }
      throw err;
    }
  }

  async unlockLockedItem(space: string, seq: number): Promise<UnlockVaultItemResult> {
    const res = await this.request<{ result: UnlockVaultItemResult }>("POST", "/v1/vault/items/unlock", {
      space,
      seq,
    });
    return res.result;
  }

  async listBranches(space: string): Promise<SpaceBranchInfo[]> {
    const res = await this.request<{ branches?: SpaceBranchInfo[] }>(
      "GET",
      `/v1/spaces/${encodeURIComponent(space)}/branches`
    );
    return Array.isArray(res.branches) ? res.branches : [];
  }

  async diffBranches(space: string, from: string, to: string): Promise<SpaceDiffChange[]> {
    const res = await this.request<{ changes?: SpaceDiffChange[] }>(
      "GET",
      `/v1/spaces/${encodeURIComponent(space)}/diff?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    );
    return Array.isArray(res.changes) ? res.changes : [];
  }

  async listCommits(space: string, branch = "main"): Promise<SpaceCommitInfo[]> {
    const res = await this.request<{ commits?: SpaceCommitInfo[] }>(
      "GET",
      `/v1/spaces/${encodeURIComponent(space)}/commits?branch=${encodeURIComponent(branch)}`
    );
    return Array.isArray(res.commits) ? res.commits : [];
  }

  async anchorSpace(space: string): Promise<{ txid?: string; anchored?: number }> {
    return this.request("POST", `/v1/spaces/${encodeURIComponent(space)}/anchor`, {});
  }

  async listJudgeRules(): Promise<{ configured: boolean; rulebooks: RulebookSchemaSummary[]; warning?: string }> {
    return this.request("GET", "/v1/judge/rules");
  }

  async callRPC<T = Record<string, unknown>>(payload: Record<string, unknown>): Promise<T> {
    const raw = await this.request<Record<string, unknown>>("POST", "/v1/rpc", payload);
    if (raw && typeof raw.result === "object" && raw.result !== null) {
      return raw.result as T;
    }
    return raw as T;
  }

  async verifyToken(token: string): Promise<Record<string, unknown>> {
    return this.request("POST", "/v1/verify", { token });
  }
}

export function deriveSpaceSlug(vaultPath: string): string {
  const base = path.basename(path.resolve(vaultPath || "")).toLowerCase();
  const slug = base.replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "personal";
}

