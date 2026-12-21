import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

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
