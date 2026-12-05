#!/usr/bin/env node
// Writes npm-shrinkwrap.json from bun.lock so `npm i -g` and `npx` install the
// exact dependency tree the tests ran on. Bun cannot write an npm lockfile,
// and `npm install --package-lock-only` would re-resolve (the drift this
// file exists to stop), so the conversion is done here, deterministically.
//
// Only the runtime closure ships: package.json `dependencies` and what they
// need. None of its packages has an install script (checked when this was
// written), so entries carry no `hasInstallScript`.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_REGISTRY = "https://registry.npmjs.org/";

/** bun.lock is JSON with trailing commas; drop them outside strings. */
export function parseBunLock(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      out += char;
      if (char === "\\") out += text[++i];
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === ",") {
      const next = text.slice(i + 1).match(/^\s*(.)/s)?.[1];
      if (next === "}" || next === "]") continue;
    }
    out += char;
  }
  return JSON.parse(out);
}

/** `a/@s/b/c` → ["a", "@s/b", "c"]: bun.lock keys are placement paths. */
function segmentsOf(key) {
  const parts = key.split("/");
  const segments = [];
  for (let i = 0; i < parts.length; i++)
    segments.push(
      parts[i].startsWith("@") ? `${parts[i]}/${parts[++i]}` : parts[i],
    );
  return segments;
}

function splitIdent(ident) {
  const at = ident.lastIndexOf("@");
  return { name: ident.slice(0, at), version: ident.slice(at + 1) };
}

const asArray = (value) => (Array.isArray(value) ? value : [value]);

function sortKeys(object) {
  return Object.fromEntries(
    Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/** The npm lockfile v3 for package.json's runtime closure, from bun.lock. */
export function shrinkwrapFromBunLock(lockText, packageJson) {
  const lock = parseBunLock(lockText);
  const packages = lock.packages ?? {};
  // Node resolution over the placement tree: nearest ancestor wins.
  const resolveFrom = (from, name) => {
    for (let depth = from.length; depth >= 0; depth--) {
      const key = [...from.slice(0, depth), name].join("/");
      if (packages[key]) return key;
    }
    return undefined;
  };
  // Per placement: reached only through optional edges / only through peers.
  const flags = new Map();
  const queue = [];
  const reach = (from, name, optional, peer, via) => {
    const key = resolveFrom(from, name);
    if (!key) {
      if (optional) return;
      throw new Error(`bun.lock has no ${name} (needed by ${via})`);
    }
    const seen = flags.get(key);
    const next = seen
      ? { optional: seen.optional && optional, peer: seen.peer && peer }
      : { optional, peer };
    if (seen && seen.optional === next.optional && seen.peer === next.peer)
      return;
    flags.set(key, next);
    queue.push(key);
  };
  for (const name of Object.keys(packageJson.dependencies ?? {}))
    reach([], name, false, false, "package.json");
  while (queue.length) {
    const key = queue.shift();
    const { optional, peer } = flags.get(key);
    const meta = packages[key][2] ?? {};
    const from = segmentsOf(key);
    const optionalPeers = new Set(meta.optionalPeers ?? []);
    for (const name of Object.keys(meta.dependencies ?? {}))
      reach(from, name, optional, peer, key);
    for (const name of Object.keys(meta.optionalDependencies ?? {}))
      reach(from, name, true, peer, key);
    for (const name of Object.keys(meta.peerDependencies ?? {}))
      if (!optionalPeers.has(name)) reach(from, name, optional, true, key);
  }

  const entries = {};
  for (const [key, { optional, peer }] of flags) {
    const [ident, registry, meta = {}, integrity] = packages[key];
    const { name, version } = splitIdent(ident);
    const segments = segmentsOf(key);
    const unscoped = name.includes("/") ? name.split("/")[1] : name;
    const base = registry || DEFAULT_REGISTRY;
    const entry = {
      ...(segments.at(-1) !== name ? { name } : {}),
      version,
      resolved: `${base.endsWith("/") ? base : `${base}/`}${name}/-/${unscoped}-${version}.tgz`,
      integrity,
    };
    if (meta.dependencies) entry.dependencies = meta.dependencies;
    if (meta.optionalDependencies)
      entry.optionalDependencies = meta.optionalDependencies;
    if (meta.peerDependencies) {
      entry.peerDependencies = meta.peerDependencies;
      if (meta.optionalPeers?.length)
        entry.peerDependenciesMeta = Object.fromEntries(
          [...meta.optionalPeers]
            .sort()
            .map((peerName) => [peerName, { optional: true }]),
        );
    }
    if (meta.bin) entry.bin = meta.bin;
    if (meta.os) entry.os = asArray(meta.os);
    if (meta.cpu) entry.cpu = asArray(meta.cpu);
    if (optional) entry.optional = true;
    if (peer) entry.peer = true;
    entries[`node_modules/${segments.join("/node_modules/")}`] = entry;
  }

  const root = {
    name: packageJson.name,
    version: packageJson.version,
    ...(packageJson.license ? { license: packageJson.license } : {}),
    ...(packageJson.dependencies
      ? { dependencies: packageJson.dependencies }
      : {}),
    ...(packageJson.peerDependencies
      ? { peerDependencies: packageJson.peerDependencies }
      : {}),
    ...(packageJson.peerDependenciesMeta
      ? { peerDependenciesMeta: packageJson.peerDependenciesMeta }
      : {}),
    ...(packageJson.bin ? { bin: packageJson.bin } : {}),
    ...(packageJson.engines ? { engines: packageJson.engines } : {}),
  };
  return {
    name: packageJson.name,
    version: packageJson.version,
    lockfileVersion: 3,
    requires: true,
    packages: { "": root, ...sortKeys(entries) },
  };
}

export const renderShrinkwrap = (shrinkwrap) =>
  `${JSON.stringify(shrinkwrap, null, 2)}\n`;

function main() {
  const root = resolve(fileURLToPath(import.meta.url), "../..");
  const target = resolve(root, "npm-shrinkwrap.json");
  const expected = renderShrinkwrap(
    shrinkwrapFromBunLock(
      readFileSync(resolve(root, "bun.lock"), "utf8"),
      JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")),
    ),
  );
  if (process.argv.includes("--check")) {
    let current;
    try {
      current = readFileSync(target, "utf8");
    } catch {}
    if (current !== expected) {
      console.error("npm-shrinkwrap.json is stale: run bun run shrinkwrap");
      process.exit(1);
    }
    return;
  }
  writeFileSync(target, expected);
  console.log(
    `Wrote npm-shrinkwrap.json (${Object.keys(JSON.parse(expected).packages).length - 1} packages)`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main();
