#!/usr/bin/env node
/**
 * Nektar for Obsidian — 1-command local installer (zero runtime dependencies).
 *
 * Installs `manifest.json`, `main.js`, and `styles.css` into
 * `<vault>/.obsidian/plugins/nektar/` and adds `"nektar"` to
 * `<vault>/.obsidian/community-plugins.json` without touching existing plugins.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_ID = "nektar";
const PLUGIN_FILES = ["manifest.json", "main.js", "styles.css"];
const HERE = path.dirname(fileURLToPath(import.meta.url));

export function candidateObsidianRegistryPaths(env = process.env, homeDir = os.homedir(), platform = process.platform) {
  const out = [];
  const explicit = (env.NEKTAR_OBSIDIAN_JSON || "").trim();
  if (explicit) {
    out.push(expandHome(explicit, homeDir));
  }
  const appdata = (env.APPDATA || "").trim();
  if (appdata) {
    out.push(path.join(appdata, "obsidian", "obsidian.json"));
  }
  if (platform === "darwin") {
    out.push(path.join(homeDir, "Library", "Application Support", "obsidian", "obsidian.json"));
  } else {
    const xdg = (env.XDG_CONFIG_HOME || "").trim();
    if (xdg) {
      out.push(path.join(expandHome(xdg, homeDir), "obsidian", "obsidian.json"));
    }
    out.push(path.join(homeDir, ".config", "obsidian", "obsidian.json"));
    out.push(path.join(homeDir, ".var", "app", "md.obsidian.Obsidian", "config", "obsidian", "obsidian.json"));
    out.push(path.join(homeDir, "Library", "Application Support", "obsidian", "obsidian.json"));
  }
  return out;
}

function expandHome(p, homeDir = os.homedir()) {
  if (!p) return "";
  if (p === "~") return homeDir;
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(homeDir, p.slice(2));
  }
  return p;
}

export function discoverObsidianVaults(opts = {}) {
  const paths = opts.registryPath
    ? [opts.registryPath]
    : candidateObsidianRegistryPaths(opts.env, opts.homeDir, opts.platform);
  const seen = new Set();
  const vaults = [];

  for (const reg of paths) {
    if (!reg || !fs.existsSync(reg)) continue;
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(reg, "utf8").replace(/^\uFEFF/, ""));
    } catch {
      continue;
    }
    const rawVaults = doc && typeof doc === "object" ? doc.vaults : null;
    if (!rawVaults || typeof rawVaults !== "object") continue;

    for (const [id, meta] of Object.entries(rawVaults)) {
      if (!meta || typeof meta !== "object") continue;
      const rawPath = String(meta.path || "").trim();
      if (!rawPath) continue;
      const resolved = path.resolve(expandHome(rawPath, opts.homeDir));
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) continue;
      const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) continue;
      seen.add(key);
      vaults.push({
        id: String(id),
        name: path.basename(resolved) || String(id),
        path: resolved,
        open: Boolean(meta.open),
        ts: typeof meta.ts === "number" ? meta.ts : 0,
      });
    }
  }

  vaults.sort((a, b) => {
    if (a.open !== b.open) return a.open ? -1 : 1;
    if (a.ts !== b.ts) return b.ts - a.ts;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
  return vaults;
}

function readCommunityPlugins(filePath) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.nektar-tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, filePath);
}

export function ensurePluginBuilt(sourceDir = HERE) {
  const mainJs = path.join(sourceDir, "main.js");
  if (fs.existsSync(mainJs)) return;
  const buildScript = path.join(sourceDir, "esbuild.config.mjs");
  if (!fs.existsSync(buildScript)) {
    throw new Error(`Missing built main.js and esbuild.config.mjs in ${sourceDir}`);
  }
  execFileSync(process.execPath, [buildScript, "production"], { cwd: sourceDir, stdio: "inherit" });
  if (!fs.existsSync(mainJs)) {
    throw new Error(`Build completed but main.js was not created in ${sourceDir}`);
  }
}

export function installPluginIntoVault(vaultPath, opts = {}) {
  const sourceDir = opts.sourceDir || HERE;
  const enable = opts.enable !== false;
  const dryRun = Boolean(opts.dryRun);
  const resolvedVault = path.resolve(expandHome(vaultPath));

  if (!fs.existsSync(resolvedVault) || !fs.statSync(resolvedVault).isDirectory()) {
    throw new Error(`Obsidian vault folder not found: ${resolvedVault}`);
  }

  for (const name of PLUGIN_FILES) {
    const src = path.join(sourceDir, name);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing plugin artifact ${name} in ${sourceDir} (run 'npm run build' first)`);
    }
  }

  const obsidianDir = path.join(resolvedVault, ".obsidian");
  const pluginDir = path.join(obsidianDir, "plugins", PLUGIN_ID);
  const communityPath = path.join(obsidianDir, "community-plugins.json");

  if (!dryRun) {
    fs.mkdirSync(pluginDir, { recursive: true });
    for (const name of PLUGIN_FILES) {
      fs.copyFileSync(path.join(sourceDir, name), path.join(pluginDir, name));
    }
    if (enable) {
      const existing = readCommunityPlugins(communityPath);
      if (!existing.includes(PLUGIN_ID)) {
        writeJsonAtomic(communityPath, [...existing, PLUGIN_ID]);
      }
    }
  }

  return {
    vaultPath: resolvedVault,
    pluginDir,
    files: [...PLUGIN_FILES],
    enabledInCommunityPlugins: enable,
    dryRun,
  };
}

export function uninstallPluginFromVault(vaultPath, opts = {}) {
  const dryRun = Boolean(opts.dryRun);
  const resolvedVault = path.resolve(expandHome(vaultPath));
  const obsidianDir = path.join(resolvedVault, ".obsidian");
  const pluginDir = path.join(obsidianDir, "plugins", PLUGIN_ID);
  const communityPath = path.join(obsidianDir, "community-plugins.json");

  let removedDir = false;
  let removedEntry = false;

  if (fs.existsSync(pluginDir)) {
    removedDir = true;
    if (!dryRun) {
      fs.rmSync(pluginDir, { recursive: true, force: true });
    }
  }
  if (fs.existsSync(communityPath)) {
    const existing = readCommunityPlugins(communityPath);
    if (existing.includes(PLUGIN_ID)) {
      removedEntry = true;
      if (!dryRun) {
        writeJsonAtomic(
          communityPath,
          existing.filter((id) => id !== PLUGIN_ID)
        );
      }
    }
  }
  return { vaultPath: resolvedVault, pluginDir, removedDir, removedEntry, dryRun };
}

export function cachePluginBundleLocally(sourceDir = HERE, homeDir = os.homedir()) {
  const cacheDir = path.join(homeDir, ".nektar", "obsidian-plugin");
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    for (const name of PLUGIN_FILES) {
      fs.copyFileSync(path.join(sourceDir, name), path.join(cacheDir, name));
    }
    return cacheDir;
  } catch {
    return null;
  }
}

function printHelp() {
  console.log(`Nektar for Obsidian — Local Plugin Installer

Usage:
  npx --yes github:kryptokrates/nektar-obsidian [install] [vault-path] [flags]
  node install.mjs [install|uninstall] [vault-path] [flags]

Options:
  --vault <path>   Target Obsidian vault directory (auto-detects from obsidian.json if omitted)
  --all            Install/uninstall across every discovered Obsidian vault
  --no-enable      Copy plugin files without adding "nektar" to community-plugins.json
  --no-cache       Skip caching the built bundle in ~/.nektar/obsidian-plugin
  --uninstall      Remove the Nektar plugin from the target vault(s)
  --dry-run        Show what would change without modifying disk
  -h, --help       Show this help
`);
}

function parseArgs(argv) {
  const args = {
    action: "install",
    vaults: [],
    all: false,
    enable: true,
    cache: true,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      args.help = true;
    } else if (a === "install") {
      args.action = "install";
    } else if (a === "uninstall" || a === "--uninstall") {
      args.action = "uninstall";
    } else if (a === "--all") {
      args.all = true;
    } else if (a === "--no-enable") {
      args.enable = false;
    } else if (a === "--no-cache") {
      args.cache = false;
    } else if (a === "--dry-run") {
      args.dryRun = true;
    } else if (a === "--vault" && argv[i + 1]) {
      args.vaults.push(argv[++i]);
    } else if (!a.startsWith("-")) {
      args.vaults.push(a);
    }
  }
  return args;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  let targets = opts.vaults;
  if (targets.length === 0) {
    const discovered = discoverObsidianVaults();
    if (discovered.length === 0) {
      console.error("No Obsidian vaults found in obsidian.json. Pass your vault path explicitly:\n  npx --yes github:kryptokrates/nektar-obsidian ~/Obsidian/MyVault");
      process.exit(1);
    }
    targets = opts.all ? discovered.map((v) => v.path) : [discovered[0].path];
  }

  if (opts.action === "install" && !opts.dryRun) {
    ensurePluginBuilt(HERE);
  }

  for (const vp of targets) {
    if (opts.action === "uninstall") {
      const res = uninstallPluginFromVault(vp, { dryRun: opts.dryRun });
      console.log(`${opts.dryRun ? "[dry-run] " : ""}Uninstalled Nektar plugin from ${res.vaultPath}`);
    } else {
      const res = installPluginIntoVault(vp, { sourceDir: HERE, enable: opts.enable, dryRun: opts.dryRun });
      console.log(`${opts.dryRun ? "[dry-run] " : ""}Installed Nektar plugin into ${res.pluginDir}`);
      if (opts.enable) {
        console.log("  Enabled 'nektar' in .obsidian/community-plugins.json (reload Obsidian if already open).");
      }
    }
  }

  if (opts.action === "install" && opts.cache && !opts.dryRun) {
    const cached = cachePluginBundleLocally(HERE);
    if (cached) {
      console.log(`  Cached local plugin bundle in ${cached} (Hermes '/nektar connect' can auto-install offline).`);
    }
  }

  if (opts.action === "install") {
    console.log("\nNext step: make sure Nektar is running (`nektar up`) and open your vault in Obsidian.");
    console.log("No environment variables needed — app://obsidian.md is allowed on loopback out of the box.");
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main();
}
