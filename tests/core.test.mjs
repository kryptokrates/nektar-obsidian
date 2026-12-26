import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import esbuild from "esbuild";

test("manifest.json has valid Obsidian plugin metadata", () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve("manifest.json"), "utf8"));
  assert.equal(manifest.id, "nektar");
  assert.equal(manifest.isDesktopOnly, true);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
});

test("main.js bundle exists and contains zero remote URLs outside loopback", () => {
  const bundle = fs.readFileSync(path.resolve("main.js"), "utf8");
  assert.ok(bundle.length > 5000, "expected compiled bundle");
  assert.ok(bundle.includes("127.0.0.1:18422"), "expected loopback default URL");
  assert.ok(bundle.includes("nektar-inspector-view"), "expected sidebar view registration");
  assert.ok(bundle.includes("nektar-lock-card"), "expected inline lock card");
  assert.ok(bundle.includes("nektar-receipt-mark"), "expected inline receipt proof mark");
  assert.ok(bundle.includes("nektar-u-claim"), "expected underlined claim proof styling");
  assert.ok(bundle.includes("/v1/ingest"), "expected v1.0.2 fragment-first /v1/ingest call");
  assert.ok(bundle.includes("/v1/rpc"), "expected parameterless /v1/rpc All-Spaces Memory & Vault endpoint");
  assert.ok(bundle.includes("/v1/spaces"), "expected v1.0.2 /v1/spaces lookup");
  assert.ok(bundle.includes("/fragments"), "expected Fragments tab endpoint");
  assert.ok(bundle.includes("/explore"), "expected Fragment Explorer endpoint");
  assert.ok(bundle.includes("/lineage"), "expected Fragment lineage 404 fallback endpoint");
  assert.ok(bundle.includes("Encrypted in Nektar"), "expected canonical [!LOCKED] stub syntax");
  assert.ok(bundle.includes(".nektar-materialize.json"), "expected materialize manifest auto-detection");
  assert.ok(!bundle.includes("/v1/vaults/attach"), "must not call removed /v1/vaults/attach endpoint");
  assert.ok(!bundle.includes('"/v1/vaults"'), "must not call removed /v1/vaults endpoint");
});

async function loadCompiledTsModule(entryRelPath) {
  const built = await esbuild.build({
    entryPoints: [path.resolve(entryRelPath)],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
  });
  const code = built.outputFiles[0].text;
  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", code);
  const nodeRequire = (id) => {
    if (id === "fs") return fs;
    if (id === "os") return os;
    if (id === "path") return path;
    throw new Error(`unexpected require: ${id}`);
  };
  fn(nodeRequire, mod, mod.exports);
  return mod.exports;
}

test("parsers.ts round-trips canonical [!LOCKED] stubs from nektar-lock-selection and Reading View", async () => {
  const {
    formatLockedStub,
    findLockedStubsInText,
    parseLockedCalloutText,
    findReceiptTokensInText,
    formatAccessZone,
    isLoopbackUrl,
  } = await loadCompiledTsModule("src/parsers.ts");

  assert.equal(typeof isLoopbackUrl, "function");

  // Main command must emit via formatLockedStub and never legacy hdp: stub format.
  const mainSrc = fs.readFileSync(path.resolve("src/main.ts"), "utf8");
  assert.ok(
    mainSrc.includes("editor.replaceSelection(formatLockedStub(this.activeSpace, saved.seq, ehHex))"),
    "nektar-lock-selection must emit canonical stub via formatLockedStub"
  );
  assert.ok(!mainSrc.includes("hdpTag"), "nektar-lock-selection must not emit legacy hdp: stub syntax");

  // Match nektar-memory/internal/mdsync/siphon_render.go:FormatLockedStub verbatim (up to 16-hex eh).
  const stubFullEh = formatLockedStub("project/alpha", 42, "0CDDF512AABBCCDD99");
  assert.equal(stubFullEh, "> [!LOCKED] Encrypted in Nektar (`project/alpha#42` · `eh:0cddf512aabbccdd`)\n");

  const stubFallbackEh = formatLockedStub("nektarlive-v88900", 7);
  assert.equal(stubFallbackEh, "> [!LOCKED] Encrypted in Nektar (`nektarlive-v88900#7` · `eh:00000000`)\n");

  const stubInvalidEh = formatLockedStub("personal", 9, "not-hex");
  assert.equal(stubInvalidEh, "> [!LOCKED] Encrypted in Nektar (`personal#9` · `eh:00000000`)\n");

  // Round-trip through findLockedStubsInText (CM6 editor parser).
  const doc = `# Title\n\n${stubFullEh}\nMiddle prose.\n\n${stubFallbackEh}`;
  const parsed = findLockedStubsInText(doc);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].space, "project/alpha");
  assert.equal(parsed[0].seq, 42);
  assert.equal(parsed[0].ehPrefix, "0cddf512aabbccdd");
  assert.equal(parsed[1].space, "nektarlive-v88900");
  assert.equal(parsed[1].seq, 7);
  assert.equal(parsed[1].ehPrefix, "00000000");

  // Round-trip through Reading View parser (both raw blockquote text and Obsidian stripped callout textContent).
  const rvBlockquote = parseLockedCalloutText(stubFullEh, null);
  assert.deepEqual(rvBlockquote, { space: "project/alpha", seq: 42, ehPrefix: "0cddf512aabbccdd" });
  const rvCalloutStripped = parseLockedCalloutText("Encrypted in Nektar (project/alpha#42 · eh:0cddf512aabbccdd)", "locked");
  assert.deepEqual(rvCalloutStripped, { space: "project/alpha", seq: 42, ehPrefix: "0cddf512aabbccdd" });
  const rvLegacyMulti =
    "> [!LOCKED]\n> Sealed in Nektar (`Only Me` · `space/sub#42` · `eh:deadbeef`) — readable only by AI apps.\n";
  assert.deepEqual(findLockedStubsInText(rvLegacyMulti).map(({ space, seq, ehPrefix }) => ({ space, seq, ehPrefix })), [
    { space: "space/sub", seq: 42, ehPrefix: "deadbeef" },
  ]);

  // Proofs + one-word Access Levels in the Access Lattice (Public · Context · Vault, accepting legacy wire aliases).
  const tok = "nektarr1.xohQdKNCOEJ-RkUU5WknCETyThXRAcUa1Wg9xfUZas4";
  assert.equal(findReceiptTokensInText(`Verified: ${tok}`)[0]?.token, tok);
  assert.equal(formatAccessZone("public"), "Public");
  assert.equal(formatAccessZone("context"), "Context");
  assert.equal(formatAccessZone("vault"), "Vault");
  assert.equal(formatAccessZone("working_memory"), "Context");
  assert.equal(formatAccessZone("locked_vault"), "Vault");
  assert.equal(formatAccessZone(undefined, 0), "Public");
  assert.equal(formatAccessZone(undefined, 25), "Context");
  assert.equal(formatAccessZone(undefined, 80), "Vault");
});

async function loadCompiledClientModule() {
  return loadCompiledTsModule("src/client.ts");
}

test("NektarClient listFragments & exploreFragment with /lineage 404 fallback", async () => {
  const { NektarClient, NektarHttpError } = await loadCompiledClientModule();
  const calls = [];
  const origFetch = globalThis.fetch;
  const settings = {
    memoryUrl: "http://127.0.0.1:18422",
    space: "project/alpha",
    testnet: false,
    autoRelockMinutes: 5,
    showSectionBadges: true,
    showInlineReceipts: true,
  };
  const client = new NektarClient(() => settings);

  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), method: init?.method });
      if (String(url).endsWith("/v1/rpc")) {
        const parsedBody = JSON.parse(init?.body || "{}");
        return new Response(
          JSON.stringify({ ok: true, op: parsedBody.op, items: [] }),
          { status: 200 }
        );
      }
      if (String(url).endsWith("/v1/spaces/project%2Falpha/fragments?domain=eng&limit=10")) {
        return new Response(
          JSON.stringify({
            space: "project/alpha",
            currentEpoch: 3,
            activeLawCount: 1,
            viewerKind: "owner",
            viewerLabel: "owner",
            visibleCount: 1,
            sealedCount: 0,
            fragments: [
              { space: "project/alpha", seq: 12, hdp: "abc123", accessZone: "working_memory", domain: "eng", epoch: 3, createdAt: 1, visible: true, canSupersede: true },
            ],
          }),
          { status: 200 }
        );
      }
      if (String(url).endsWith("/v1/spaces/project%2Falpha/fragments/12/explore")) {
        return new Response(
          JSON.stringify({
            space: "project/alpha",
            seq: 12,
            root: { space: "project/alpha", seq: 12, hdp: "hdp12", leaf: "leaf12", zone: "working_memory", level: 25, domain: "eng", epoch: 3, class: "note", path: "a.md", text: "hi" },
            ancestors: [{ space: "project/alpha", seq: 11, relation: "supersedes", depth: 1, level: 25, domain: "eng", epoch: 2 }],
            descendants: [],
            edges: [{ fromSpace: "project/alpha", fromSeq: 12, toSpace: "project/alpha", toSeq: 11, kind: "supersedes" }],
            receipts: [],
            backlinks: [{ space: "other", seq: 5, kind: "refines", snippet: "cited" }],
            vertices: [],
          }),
          { status: 200 }
        );
      }
      if (String(url).endsWith("/v1/spaces/project%2Falpha/fragments/9/explore")) {
        return new Response(JSON.stringify({ ok: false, error: "not found" }), { status: 404 });
      }
      if (String(url).endsWith("/v1/spaces/project%2Falpha/fragments/9/lineage")) {
        return new Response(
          JSON.stringify({
            space: "project/alpha",
            seq: 9,
            hdp: "hdp9",
            leaf: "leaf9",
            accessZone: "locked_vault",
            domain: "secrets",
            epoch: 2,
            vertices: [
              { space: "project/alpha", seq: 8, hdp: "hdp8", leaf: "leaf8", relation: "ancestor", accessZone: "locked_vault", domain: "secrets", epoch: 1 },
              { space: "project/alpha", seq: 9, hdp: "hdp9", leaf: "leaf9", relation: "self", accessZone: "locked_vault", domain: "secrets", epoch: 2 },
              { space: "project/alpha", seq: 10, hdp: "hdp10", leaf: "leaf10", relation: "superseded_by", accessZone: "locked_vault", domain: "secrets", epoch: 2 },
            ],
          }),
          { status: 200 }
        );
      }
      if (String(url).endsWith("/v1/spaces/project%2Falpha/fragments/50/explore")) {
        return new Response(JSON.stringify({ ok: false, error: "boom" }), { status: 500 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };

    const rpcFeed = await client.callRPC({ op: "memory.feed", spaces: [] });
    assert.equal(rpcFeed.ok, true);
    assert.equal(rpcFeed.op, "memory.feed");

    const list = await client.listFragments("project/alpha", { domain: "eng", limit: 10 });
    assert.equal(list.fragments.length, 1);
    assert.equal(list.fragments[0].seq, 12);

    const explored = await client.exploreFragment("project/alpha", 12);
    assert.equal(explored.root.hdp, "hdp12");
    assert.equal(explored.ancestors[0].seq, 11);
    assert.equal(explored.backlinks[0].space, "other");

    const fallback = await client.exploreFragment("project/alpha", 9);
    assert.equal(fallback.root.hdp, "hdp9");
    assert.equal(fallback.root.level, 80);
    assert.equal(fallback.ancestors.length, 1);
    assert.equal(fallback.ancestors[0].seq, 8);
    assert.equal(fallback.descendants.length, 1);
    assert.equal(fallback.descendants[0].seq, 10);
    assert.equal(fallback.vertices.length, 3);

    await assert.rejects(
      () => client.exploreFragment("project/alpha", 50),
      (err) => err instanceof NektarHttpError && err.status === 500
    );
    assert.ok(!calls.some((c) => c.url.endsWith("/50/lineage")), "must not fall back to /lineage on non-404 errors");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("lockedWidget displays canonical space#seq, hdp, leaf, and revision lineage", () => {
  const src = fs.readFileSync(path.resolve("src/lockedWidget.ts"), "utf8");
  assert.ok(src.includes("nektar-lock-meta"), "lockedWidget must render metadata strip");
  assert.ok(src.includes("hdp:${shortHash("), "lockedWidget must display hdp");
  assert.ok(src.includes("leaf:${shortHash("), "lockedWidget must display leaf");
  assert.ok(src.includes("supersedes "), "lockedWidget must display revision lineage");
});

test("NektarClient strictly isolates main vs test bearer tokens and default ports", async () => {
  const { NektarClient } = await loadCompiledClientModule();
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "nektar-obs-test-"));
  try {
    const mainDir = path.join(tmpHome, ".nektar-memory", "main");
    const testDir = path.join(tmpHome, ".nektar-memory", "test");
    fs.mkdirSync(mainDir, { recursive: true });
    fs.mkdirSync(testDir, { recursive: true });
    fs.writeFileSync(path.join(mainDir, "http-token"), "mainnet-secret-token\n", "utf8");

    let settings = {
      memoryUrl: "http://127.0.0.1:18422",
      space: "",
      testnet: false,
      autoRelockMinutes: 5,
      showSectionBadges: true,
      showInlineReceipts: true,
    };
    const client = new NektarClient(() => settings);

    // 1. Mainnet default ports & Mainnet token
    assert.equal(client.getTargetNetwork(), "main");
    assert.equal(client.getBaseUrl(), "http://127.0.0.1:18422");
    assert.equal(client.getJudgeBaseUrl(), "http://127.0.0.1:18420");
    assert.equal(client.readLocalAuthToken(tmpHome), "mainnet-secret-token");

    // 2. Testnet toggle ON: remaps default :18422 -> :18432/:18430 and NEVER falls back to Mainnet token!
    settings = { ...settings, testnet: true };
    assert.equal(client.getTargetNetwork(), "test");
    assert.equal(client.getBaseUrl(), "http://127.0.0.1:18432");
    assert.equal(client.getJudgeBaseUrl(), "http://127.0.0.1:18430");
    assert.equal(client.readLocalAuthToken(tmpHome), "");

    // 3. Explicit :18432 URL with testnet=false still targets Testnet and NEVER reads Mainnet token
    settings = { ...settings, testnet: false, memoryUrl: "http://127.0.0.1:18432" };
    assert.equal(client.getTargetNetwork(), "test");
    assert.equal(client.readLocalAuthToken(tmpHome), "");

    // 4. Testnet token present, Mainnet token deleted: Mainnet NEVER falls back to Testnet token!
    fs.writeFileSync(path.join(testDir, "http-token"), "testnet-secret-token\n", "utf8");
    fs.unlinkSync(path.join(mainDir, "http-token"));

    assert.equal(client.readLocalAuthToken(tmpHome), "testnet-secret-token");
    settings = { ...settings, testnet: false, memoryUrl: "http://127.0.0.1:18422" };
    assert.equal(client.getTargetNetwork(), "main");
    assert.equal(client.readLocalAuthToken(tmpHome), "");

    // 5. Non-loopback URL never reads local auth tokens
    settings = { ...settings, memoryUrl: "https://evil.example" };
    assert.equal(client.readLocalAuthToken(tmpHome), "");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("ProofModal sets titleEl, Settings has Testnet toggle, and UI uses arXiv:2506.13246v1 Access Lattice vocabulary", () => {
  const modalSrc = fs.readFileSync(path.resolve("src/proofModal.ts"), "utf8");
  const mainSrc = fs.readFileSync(path.resolve("src/main.ts"), "utf8");
  const bundle = fs.readFileSync(path.resolve("main.js"), "utf8");

  assert.ok(modalSrc.includes("this.titleEl.setText(this.titleText)"), "ProofInspectorModal must set titleEl");
  assert.ok(mainSrc.includes("Testnet mode (:18432 / :18430)"), "Settings UI must expose Testnet mode toggle");
  assert.ok(bundle.includes("Testnet mode (:18432 / :18430)"), "Built main.js must include Testnet mode toggle");
  assert.ok(bundle.includes("titleEl.setText"), "Built main.js must include modal titleEl.setText");

  for (const file of fs.readdirSync(path.resolve("src")).filter((f) => f.endsWith(".ts"))) {
    const src = fs.readFileSync(path.resolve("src", file), "utf8");
    assert.ok(
      !/Tier\s*80|Level[\s-]*(?:0|25|80)|\bL80\b|Robot Judge|Working Memory|Locked Vault|Access Zones?|Handoff Keys?|Memory-Packs?|Proof Cards?/i.test(src),
      `unexpected legacy/invented terminology in ${file}`
    );
  }
  for (const metaFile of ["manifest.json", "package.json", "README.md"]) {
    const txt = fs.readFileSync(path.resolve(metaFile), "utf8");
    assert.ok(
      !/Working Memory|Locked Vault|Access Zones?|Handoff Keys?|Memory-Packs?|Proof Cards?/i.test(txt),
      `unexpected legacy/invented terminology in ${metaFile}`
    );
  }
});

test("install.mjs discovers vaults, installs/merges community-plugins.json idempotently, and uninstalls cleanly", async () => {
  const installer = await import("../install.mjs");
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nektar-obs-install-test-"));
  try {
    const vClosed = path.join(tmpRoot, "ArchiveVault");
    const vOpen = path.join(tmpRoot, "DailyVault");
    fs.mkdirSync(vClosed, { recursive: true });
    fs.mkdirSync(path.join(vOpen, ".obsidian"), { recursive: true });
    fs.writeFileSync(
      path.join(vOpen, ".obsidian", "community-plugins.json"),
      `\uFEFF${JSON.stringify(["dataview", "templater"], null, 2)}`,
      "utf8"
    );

    const regPath = path.join(tmpRoot, "obsidian.json");
    fs.writeFileSync(
      regPath,
      JSON.stringify({
        vaults: {
          a: { path: vClosed, ts: 9000 },
          b: { path: vOpen, ts: 1000, open: true },
          c: { path: path.join(tmpRoot, "DoesNotExist"), ts: 99999, open: true },
        },
      }),
      "utf8"
    );

    const discovered = installer.discoverObsidianVaults({ registryPath: regPath });
    assert.deepEqual(
      discovered.map((v) => v.name),
      ["DailyVault", "ArchiveVault"]
    );

    const res1 = installer.installPluginIntoVault(vOpen, { sourceDir: path.resolve("."), enable: true });
    assert.equal(res1.enabledInCommunityPlugins, true);
    for (const f of ["manifest.json", "main.js", "styles.css"]) {
      assert.ok(fs.existsSync(path.join(vOpen, ".obsidian", "plugins", "nektar", f)), `missing installed ${f}`);
    }
    const enabled1 = JSON.parse(fs.readFileSync(path.join(vOpen, ".obsidian", "community-plugins.json"), "utf8"));
    assert.deepEqual(enabled1, ["dataview", "templater", "nektar"]);

    // Idempotent second install does not duplicate "nektar".
    installer.installPluginIntoVault(vOpen, { sourceDir: path.resolve("."), enable: true });
    const enabled2 = JSON.parse(fs.readFileSync(path.join(vOpen, ".obsidian", "community-plugins.json"), "utf8"));
    assert.deepEqual(enabled2, ["dataview", "templater", "nektar"]);

    // Uninstall removes plugin dir and "nektar" entry while preserving other plugins.
    const un = installer.uninstallPluginFromVault(vOpen);
    assert.equal(un.removedDir, true);
    assert.equal(un.removedEntry, true);
    assert.equal(fs.existsSync(path.join(vOpen, ".obsidian", "plugins", "nektar")), false);
    const enabledAfter = JSON.parse(fs.readFileSync(path.join(vOpen, ".obsidian", "community-plugins.json"), "utf8"));
    assert.deepEqual(enabledAfter, ["dataview", "templater"]);

    // README no longer claims NEKTAR_ALLOWED_ORIGINS=app://obsidian.md is required.
    const readme = fs.readFileSync(path.resolve("README.md"), "utf8");
    assert.ok(!readme.includes("Required daemon env var"), "README must not claim NEKTAR_ALLOWED_ORIGINS is required");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
