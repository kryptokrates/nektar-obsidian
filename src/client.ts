import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { isLoopbackUrl } from "./parsers";
import type {
  AttachedVault,
  LockedVaultItem,
  NektarSettings,
  NoteProofOverlay,
  RulebookSchemaSummary,
  SpaceBranchInfo,
  SpaceCommitInfo,
  SpaceDiffChange,
  UnlockVaultItemResult,
} from "./types";

export class NektarClient {
  private getSettings: () => NektarSettings;

  constructor(getSettings: () => NektarSettings) {
    this.getSettings = getSettings;
  }

  getBaseUrl(): string {
    const s = this.getSettings();
    const raw = (s.memoryUrl || "").trim().replace(/\/+$/, "");
    if (raw && isLoopbackUrl(raw)) {
      return raw;
    }
    return s.testnet ? "http://127.0.0.1:18432" : "http://127.0.0.1:18422";
  }

  readLocalAuthToken(): string {
    const base = this.getBaseUrl();
    const isTest = base.includes(":18432") || this.getSettings().testnet;
    const home = os.homedir();
    const candidates = [
      path.join(home, ".nektar-memory", isTest ? "test" : "main", "http-token"),
      path.join(home, ".nektar-memory", "main", "http-token"),
      path.join(home, ".nektar-memory", "test", "http-token"),
    ];
    for (const p of candidates) {
      try {
        if (fs.existsSync(p)) {
          const tok = fs.readFileSync(p, "utf8").trim();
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
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    let payload: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }

    const resp = await fetch(`${base}${apiPath}`, {
      method,
      headers,
      body: payload,
    });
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

  async listAttachedVaults(): Promise<AttachedVault[]> {
    const res = await this.request<{ vaults?: AttachedVault[] }>("GET", "/v1/vaults");
    return Array.isArray(res.vaults) ? res.vaults : [];
  }

  async attachVault(vaultPath: string, space?: string): Promise<{ vault: AttachedVault }> {
    const res = await this.request<{ result: { vault: AttachedVault } }>("POST", "/v1/vaults/attach", {
      path: vaultPath,
      space: space || "",
    });
    return res.result;
  }

  async resolveSpaceForVaultPath(vaultBasePath: string): Promise<string | null> {
    const normWant = normalizeFsPath(vaultBasePath);
    const vaults = await this.listAttachedVaults();
    for (const v of vaults) {
      if (normalizeFsPath(v.path) === normWant) {
        return v.space;
      }
    }
    return null;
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

  async verifyToken(token: string): Promise<Record<string, unknown>> {
    return this.request("POST", "/v1/verify", { token });
  }
}

export function normalizeFsPath(p: string): string {
  const clean = path.resolve(p || "").replace(/[\\/]+$/, "");
  return process.platform === "win32" ? clean.toLowerCase() : clean;
}
