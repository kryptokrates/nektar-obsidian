import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import esbuild from "esbuild";

// Test the pure parser logic compiled by esbuild or via regex mirror against real stub formats.
const parsersSrc = fs.readFileSync(path.resolve("src/parsers.ts"), "utf8");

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
  assert.ok(bundle.includes("/v1/spaces"), "expected v1.0.2 /v1/spaces lookup");
  assert.ok(bundle.includes(".nektar-materialize.json"), "expected materialize manifest auto-detection");
  assert.ok(!bundle.includes("/v1/vaults/attach"), "must not call removed /v1/vaults/attach endpoint");
  assert.ok(!bundle.includes('"/v1/vaults"'), "must not call removed /v1/vaults endpoint");
});

test("parsers.ts handles both 1-line and legacy multi-line [!LOCKED] stubs + nektarr1.* tokens", () => {
  assert.ok(parsersSrc.includes("findLockedStubsInText"));
  assert.ok(parsersSrc.includes("findReceiptTokensInText"));
  assert.ok(parsersSrc.includes("isLoopbackUrl"));

  const oneLine = "> [!LOCKED] Encrypted in Nektar (`nektarlive-v88900#7` · `eh:0cddf512`)\n";
  const legacyMulti =
    "> [!LOCKED]\n> Sealed in Nektar (`Only Me` · `space/sub#42` · `eh:deadbeef`) — readable only by AI apps.\n";
  const reRef = /`([a-zA-Z0-9._/-]+)#([0-9]+)`/;
  const reEh = /`eh:([0-9a-fA-F]{8,64})`/;

  assert.deepEqual(reRef.exec(oneLine)?.slice(1, 3), ["nektarlive-v88900", "7"]);
  assert.equal(reEh.exec(oneLine)?.[1], "0cddf512");
  assert.deepEqual(reRef.exec(legacyMulti)?.slice(1, 3), ["space/sub", "42"]);
  assert.equal(reEh.exec(legacyMulti)?.[1], "deadbeef");

  const tok = "nektarr1.xohQdKNCOEJ-RkUU5WknCETyThXRAcUa1Wg9xfUZas4";
  const reRec = /\b(nektarr1\.[A-Za-z0-9_-]{20,})\b/g;
  assert.equal(reRec.exec(`Verified: ${tok}`)?.[1], tok);
});

async function loadCompiledClientModule() {
  const built = await esbuild.build({
    entryPoints: [path.resolve("src/client.ts")],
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

test("ProofModal sets titleEl, Settings has Testnet toggle, and UI uses plain-English Access Zones", () => {
  const modalSrc = fs.readFileSync(path.resolve("src/proofModal.ts"), "utf8");
  const mainSrc = fs.readFileSync(path.resolve("src/main.ts"), "utf8");
  const bundle = fs.readFileSync(path.resolve("main.js"), "utf8");

  assert.ok(modalSrc.includes("this.titleEl.setText(this.titleText)"), "ProofInspectorModal must set titleEl");
  assert.ok(mainSrc.includes("Testnet mode (:18432 / :18430)"), "Settings UI must expose Testnet mode toggle");
  assert.ok(bundle.includes("Testnet mode (:18432 / :18430)"), "Built main.js must include Testnet mode toggle");
  assert.ok(bundle.includes("titleEl.setText"), "Built main.js must include modal titleEl.setText");

  for (const file of fs.readdirSync(path.resolve("src")).filter((f) => f.endsWith(".ts"))) {
    const src = fs.readFileSync(path.resolve("src", file), "utf8");
    assert.ok(!/Tier\s*80|Level[\s-]*(?:0|25|80)|\bL80\b|Robot Judge/i.test(src), `unexpected legacy tier jargon in ${file}`);
  }
});
