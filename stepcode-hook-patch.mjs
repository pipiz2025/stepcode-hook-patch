#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const EXIT = Object.freeze({
  OK: 0,
  UNSUPPORTED_VERSION: 2,
  HASH_MISMATCH: 3,
  ANCHOR_CONFLICT: 4,
  BACKUP_STATE_ERROR: 5,
  ROLLBACK_REFUSED: 6,
  IO_ERROR: 7,
  ENSURE_SAFE_SKIP: 8,
});

export const PATCH_ID = 'stepcode-plugin-hook-paths-v1';
export const MARKER = `/* stepcode-hook-patch:${PATCH_ID} */`;
export const INSERT_ANCHOR = 'var DefaultResourceLoader=class';
export const INSERT_CLASS_ANCHOR = 'class DefaultResourceLoader';
export const CALL_ANCHOR = 'extensionPaths=this.noExtensions?cliEnabledExtensions:this.mergePaths(cliEnabledExtensions,enabledExtensions)';
export const CALL_REPLACEMENT = 'extensionPaths=await __stepcodePluginHookPaths(this.noExtensions?cliEnabledExtensions:this.mergePaths(cliEnabledExtensions,enabledExtensions))';
export const CALL_ANCHOR_PATTERN_SOURCE = '(extensionPaths)\\s*=\\s*(this\\.noExtensions\\s*\\?\\s*cliEnabledExtensions\\s*:\\s*this\\.mergePaths\\(\\s*cliEnabledExtensions\\s*,\\s*enabledExtensions\\s*\\))';
export const DEFAULT_TARGET_RELATIVE_PATH = 'resources/server/node_modules/@step-harness/web/dist/server.js';
const ADAPTIVE_REPLACEMENT_REGEX = /extensionPaths\s*=\s*await\s+__stepcodePluginHookPaths\(/;
export const HELPER_SOURCE = `async function __stepcodePluginHookPaths(basePaths){
  let paths=Array.isArray(basePaths)?basePaths.slice():[];
  let warn=(message)=>{console.warn("[stepcode-hook-patch] "+message)};
  try{
    let fsPromises=await import("node:fs/promises");
    let pathModule=await import("node:path");
    let isPathContained=(root,candidate)=>{
      let relative=pathModule.relative(pathModule.resolve(root),pathModule.resolve(candidate));
      return relative===""||(relative!==".."&&!relative.startsWith(".."+pathModule.sep)&&!pathModule.isAbsolute(relative));
    };
    let installed=await listInstalledStepPlugins();
    for(let plugin of installed?.plugins??[]){
      if(!plugin||plugin.enabled===!1)continue;
      let label=plugin.id??plugin.rootPath??"unknown";
      try{
        let read=await readStepPluginManifest(plugin.rootPath);
        if(read?.errors?.length){warn("Plugin '"+label+"' manifest error: "+read.errors.join("; "));continue}
        let entry=read?.manifest?.entry;
        if(typeof entry!="string"||!entry.trim())continue;
        let entryPath=pathModule.resolve(plugin.rootPath,entry);
        if(!isPathContained(plugin.rootPath,entryPath)){warn("Plugin '"+label+"' entry '"+entry+"' escapes plugin root; skipped.");continue}
        let exists=true;
        try{await fsPromises.access(entryPath)}catch{exists=false}
        if(!exists){warn("Plugin '"+label+"' entry '"+entry+"' does not exist; skipped.");continue}
        if(!paths.includes(entryPath))paths.push(entryPath);
      }catch(error){
        warn("Plugin '"+label+"' entry skipped: "+(error instanceof Error?error.message:String(error)));
      }
    }
  }catch(error){
    warn("Plugin discovery skipped: "+(error instanceof Error?error.message:String(error)));
  }
  return paths;
}`;
const LEGACY_HELPER_SOURCE = `async function __stepcodePluginHookPaths(basePaths){
  let paths=Array.isArray(basePaths)?basePaths.slice():[];
  let warn=(message)=>{console.warn("[stepcode-hook-patch] "+message)};
  try{
    let installed=await listInstalledStepPlugins();
    for(let plugin of installed?.plugins??[]){
      if(!plugin||plugin.enabled===!1)continue;
      let label=plugin.id??plugin.rootPath??"unknown";
      try{
        let read=await readStepPluginManifest(plugin.rootPath);
        if(read?.errors?.length){warn("Plugin '"+label+"' manifest error: "+read.errors.join("; "));continue}
        let entry=read?.manifest?.entry;
        if(typeof entry!="string"||!entry.trim())continue;
        let entryPath=path7.resolve(plugin.rootPath,entry);
        if(!isPathContained(plugin.rootPath,entryPath)){warn("Plugin '"+label+"' entry '"+entry+"' escapes plugin root; skipped.");continue}
        let exists=typeof fs3.existsSync=="function"?fs3.existsSync(entryPath):existsSync25(entryPath);
        if(!exists){warn("Plugin '"+label+"' entry '"+entry+"' does not exist; skipped.");continue}
        if(!paths.includes(entryPath))paths.push(entryPath);
      }catch(error){
        warn("Plugin '"+label+"' entry skipped: "+(error instanceof Error?error.message:String(error)));
      }
    }
  }catch(error){
    warn("Plugin discovery skipped: "+(error instanceof Error?error.message:String(error)));
  }
  return paths;
}`;

export const DEFAULT_TARGETS = Object.freeze({
  '1.1.2': Object.freeze({
    targetRelativePath: DEFAULT_TARGET_RELATIVE_PATH,
    sourceSha256: 'db0401f1f0d463ce02afd6dba1e89f7820720bd1e86d72778f29f7cdd9328752',
  }),
});

const STATE_FILENAME = 'state.json';
const LOCK_FILENAME = 'patch.lock';
const DISCOVERED_FILENAME = 'discovered-targets.json';
const UPGRADE_REPORT_FILENAME = 'upgrade-report.json';
export const DEFAULT_LOCK_STALE_MS = 10 * 60 * 1000;
const HEX64 = /^[0-9a-f]{64}$/;
const UNPATCHED_ANCHORS = Object.freeze({ marker: 0, insertAnchor: 1, callAnchor: 2, callReplacement: 0, helper: 0 });
const PATCHED_ANCHORS = Object.freeze({ marker: 1, insertAnchor: 1, callAnchor: 0, callReplacement: 2, helper: 1 });

export class PatchError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'PatchError';
    this.code = code;
    this.details = details;
  }
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function countOccurrences(source, needle) {
  let count = 0;
  let index = 0;
  while ((index = source.indexOf(needle, index)) !== -1) {
    count += 1;
    index += needle.length;
  }
  return count;
}

function countRegexMatches(source, regex) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  let count = 0;
  let match;
  while ((match = re.exec(source)) !== null) {
    count += 1;
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return count;
}

export function inspectSourceAnchors(source) {
  return {
    marker: countOccurrences(source, MARKER),
    insertAnchor: countOccurrences(source, INSERT_ANCHOR),
    callAnchor: countOccurrences(source, CALL_ANCHOR),
    callReplacement: countOccurrences(source, CALL_REPLACEMENT),
    helper: countOccurrences(source, 'async function __stepcodePluginHookPaths('),
  };
}

export function discoverAnchors(source) {
  const varCount = countOccurrences(source, INSERT_ANCHOR);
  const classCount = countOccurrences(source, INSERT_CLASS_ANCHOR);
  let insertAnchor = null;
  if (varCount === 1 && classCount === 0) insertAnchor = INSERT_ANCHOR;
  else if (varCount === 0 && classCount === 1) insertAnchor = INSERT_CLASS_ANCHOR;
  else {
    throw new PatchError(
      EXIT.ANCHOR_CONFLICT,
      `Cannot discover unique insertion anchor: var-anchor=${varCount}, class-anchor=${classCount} (expected exactly one)`,
    );
  }
  const callRegex = new RegExp(CALL_ANCHOR_PATTERN_SOURCE, 'g');
  const matches = [];
  let match;
  while ((match = callRegex.exec(source)) !== null) {
    matches.push(match[0]);
    if (match[0].length === 0) callRegex.lastIndex += 1;
  }
  if (matches.length !== 2) {
    throw new PatchError(EXIT.ANCHOR_CONFLICT, `Expected exactly 2 call anchors, found ${matches.length}`);
  }
  return {
    insertAnchor,
    insertAnchorCount: 1,
    callAnchorPattern: CALL_ANCHOR_PATTERN_SOURCE,
    callAnchorCount: matches.length,
    callMatches: matches,
  };
}

function assertAnchorCounts(counts, expected, kind) {
  const mismatches = Object.keys(expected)
    .filter((key) => counts[key] !== expected[key])
    .map((key) => `${key}=${counts[key]} (expected ${expected[key]})`);
  if (mismatches.length > 0) {
    throw new PatchError(EXIT.ANCHOR_CONFLICT, `${kind} anchor/marker conflict: ${mismatches.join(', ')}`);
  }
}

function buildPatchedSourceWithHelper(source, helperSource) {
  assertAnchorCounts(inspectSourceAnchors(source), UNPATCHED_ANCHORS, 'Source');
  const insertion = `${MARKER}\n${helperSource}\n`;
  const withHelper = source.replace(INSERT_ANCHOR, () => insertion + INSERT_ANCHOR);
  const patched = withHelper.split(CALL_ANCHOR).join(CALL_REPLACEMENT);
  assertAnchorCounts(inspectSourceAnchors(patched), PATCHED_ANCHORS, 'Patched');
  return patched;
}

export function buildPatchedSource(source) {
  return buildPatchedSourceWithHelper(source, HELPER_SOURCE);
}

function buildLegacyPatchedSource(source) {
  return buildPatchedSourceWithHelper(source, LEGACY_HELPER_SOURCE);
}

function assertAdaptivePatchedAnchors(source, anchors) {
  const counts = inspectSourceAnchors(source);
  const insertCount = countOccurrences(source, anchors.insertAnchor);
  const callAnchorCount = countRegexMatches(source, new RegExp(anchors.callAnchorPattern, 'g'));
  const replacementCount = countRegexMatches(source, ADAPTIVE_REPLACEMENT_REGEX);
  const mismatches = [];
  if (counts.marker !== 1) mismatches.push(`marker=${counts.marker} (expected 1)`);
  if (insertCount !== 1) mismatches.push(`insertAnchor=${insertCount} (expected 1)`);
  if (counts.helper !== 1) mismatches.push(`helper=${counts.helper} (expected 1)`);
  if (callAnchorCount !== 0) mismatches.push(`callAnchor=${callAnchorCount} (expected 0)`);
  if (replacementCount !== 2) mismatches.push(`callReplacement=${replacementCount} (expected 2)`);
  if (mismatches.length > 0) {
    throw new PatchError(EXIT.ANCHOR_CONFLICT, `Patched anchor/marker conflict: ${mismatches.join(', ')}`);
  }
}

export function buildAdaptivePatchedSource(source, expectedAnchors) {
  const discovered = discoverAnchors(source);
  if (expectedAnchors) {
    const mismatch = discovered.insertAnchor !== expectedAnchors.insertAnchor
      || discovered.callAnchorPattern !== expectedAnchors.callAnchorPattern
      || discovered.callAnchorCount !== expectedAnchors.callAnchorCount;
    if (mismatch) throw new PatchError(EXIT.ANCHOR_CONFLICT, 'Discovered anchors do not match recorded target anchors');
  }
  const baseCounts = inspectSourceAnchors(source);
  if (baseCounts.marker !== 0 || baseCounts.helper !== 0) {
    throw new PatchError(
      EXIT.ANCHOR_CONFLICT,
      `Source anchor/marker conflict: marker=${baseCounts.marker} (expected 0), helper=${baseCounts.helper} (expected 0)`,
    );
  }
  if (countRegexMatches(source, ADAPTIVE_REPLACEMENT_REGEX) !== 0) {
    throw new PatchError(EXIT.ANCHOR_CONFLICT, 'Source anchor/marker conflict: callReplacement>0 (expected 0)');
  }
  const insertion = `${MARKER}\n${HELPER_SOURCE}\n`;
  const withHelper = source.replace(discovered.insertAnchor, () => insertion + discovered.insertAnchor);
  const callRegex = new RegExp(discovered.callAnchorPattern, 'g');
  const patched = withHelper.replace(callRegex, (_match, lhs, rhs) => `${lhs}=await __stepcodePluginHookPaths(${rhs})`);
  assertAdaptivePatchedAnchors(patched, {
    insertAnchor: discovered.insertAnchor,
    callAnchorPattern: discovered.callAnchorPattern,
  });
  return patched;
}

function buildPatchedSourceForSpec(source, spec) {
  return spec.kind === 'discovered' ? buildAdaptivePatchedSource(source, spec.anchors) : buildPatchedSource(source);
}

function rebuildPatchedCandidates(source, spec) {
  const candidates = [spec ? buildPatchedSourceForSpec(source, spec) : buildAdaptivePatchedSource(source)];
  try {
    candidates.push(buildLegacyPatchedSource(source));
  } catch {
    // Legacy helper compatibility applies only to sources with exact anchors.
  }
  return candidates;
}

function assertPatchedAnchorsForSpec(source, spec, counts) {
  if (spec.kind === 'discovered') assertAdaptivePatchedAnchors(source, spec.anchors);
  else assertAnchorCounts(counts, PATCHED_ANCHORS, 'Patched');
}

function align4(value) {
  return (value + 3) & ~3;
}

export function readVersionFromAsar(asarPath) {
  let buffer;
  try {
    buffer = fs.readFileSync(asarPath);
  } catch (error) {
    throw new PatchError(EXIT.IO_ERROR, `Cannot read app.asar at ${asarPath}: ${error.message}`);
  }
  if (buffer.length < 16) throw new PatchError(EXIT.IO_ERROR, `Invalid app.asar header at ${asarPath}`);
  const headerSize = buffer.readUInt32LE(4);
  const jsonLength = buffer.readUInt32LE(12);
  const jsonEnd = 16 + jsonLength;
  const alignedJsonEnd = align4(jsonEnd);
  const declaredDataOffset = align4(8 + headerSize);
  const dataOffset = Math.max(alignedJsonEnd, declaredDataOffset);
  if (jsonLength <= 0 || jsonEnd > buffer.length || dataOffset > buffer.length) {
    throw new PatchError(EXIT.IO_ERROR, `Invalid app.asar header bounds at ${asarPath}`);
  }
  let header;
  try {
    header = JSON.parse(buffer.subarray(16, jsonEnd).toString('utf8'));
  } catch (error) {
    throw new PatchError(EXIT.IO_ERROR, `Invalid app.asar header JSON at ${asarPath}: ${error.message}`);
  }
  const entry = header?.files?.['package.json'];
  if (!entry || typeof entry !== 'object') {
    throw new PatchError(EXIT.IO_ERROR, `app.asar does not contain package.json at ${asarPath}`);
  }
  const size = Number(entry.size);
  const offset = Number(entry.offset);
  if (!Number.isInteger(size) || size < 0 || !Number.isInteger(offset) || offset < 0) {
    throw new PatchError(EXIT.IO_ERROR, `Invalid app.asar package.json entry at ${asarPath}`);
  }
  const start = dataOffset + offset;
  const end = start + size;
  if (end > buffer.length) throw new PatchError(EXIT.IO_ERROR, `app.asar package.json is out of bounds at ${asarPath}`);
  let pkg;
  try {
      pkg = JSON.parse(buffer.subarray(start, end).toString('utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new PatchError(EXIT.IO_ERROR, `Invalid app.asar package.json at ${asarPath}: ${error.message}`);
  }
  if (typeof pkg?.version !== 'string' || !pkg.version.trim()) {
    throw new PatchError(EXIT.IO_ERROR, `app.asar package.json has no version at ${asarPath}`);
  }
  return pkg.version.trim();
}

function getFileStat(filePath, errorCode) {
  try {
    return fs.statSync(filePath);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw new PatchError(errorCode, `Cannot stat ${filePath}: ${error.message}`);
  }
}

export function readStepCodeVersion(installDir) {
  const appPackagePath = path.join(installDir, 'resources', 'app', 'package.json');
  const appPackageStat = getFileStat(appPackagePath, EXIT.IO_ERROR);
  if (appPackageStat?.isFile()) {
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(appPackagePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new PatchError(EXIT.IO_ERROR, `Cannot read ${appPackagePath}: ${error.message}`);
    }
    if (typeof pkg?.version !== 'string' || !pkg.version.trim()) {
      throw new PatchError(EXIT.IO_ERROR, `${appPackagePath} has no version`);
    }
    return pkg.version.trim();
  }
  const asarPath = path.join(installDir, 'resources', 'app.asar');
  const asarStat = getFileStat(asarPath, EXIT.IO_ERROR);
  if (asarStat?.isFile()) return readVersionFromAsar(asarPath);
  throw new PatchError(EXIT.IO_ERROR, `Cannot find StepCode version under ${installDir}/resources`);
}

function resolveRegistrySpec(registry, version) {
  const spec = registry && Object.hasOwn(registry, version) ? registry[version] : undefined;
  if (!spec) return null;
  const relativePath = spec.targetRelativePath;
  if (typeof relativePath !== 'string' || !relativePath.trim() || path.isAbsolute(relativePath)) {
    throw new PatchError(EXIT.IO_ERROR, `Invalid target registry entry for ${version}`);
  }
  if (typeof spec.sourceSha256 !== 'string' || !HEX64.test(spec.sourceSha256)) {
    throw new PatchError(EXIT.IO_ERROR, `Invalid source hash in target registry for ${version}`);
  }
  return { targetRelativePath: relativePath, sourceSha256: spec.sourceSha256, kind: 'registry' };
}

function resolveTargetSpec(registry, version, discoveredData) {
  const registrySpec = resolveRegistrySpec(registry, version);
  if (registrySpec) return registrySpec;
  const entry = discoveredData && Object.hasOwn(discoveredData, version) ? discoveredData[version] : undefined;
  if (!entry) throw new PatchError(EXIT.UNSUPPORTED_VERSION, `Unsupported StepCode version: ${version}`);
  validateDiscoveredEntry(version, entry);
  return {
    targetRelativePath: entry.targetRelativePath,
    sourceSha256: entry.sourceSha256,
    anchors: {
      insertAnchor: entry.anchors.insertAnchor,
      callAnchorPattern: entry.anchors.callAnchorPattern,
      callAnchorCount: entry.anchors.callAnchorCount,
    },
    kind: 'discovered',
  };
}

function isPathContained(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function samePath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function defaultStateDir(env = process.env) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  return path.join(home, '.stepcode', 'patch-backups', 'stepcode-hooks');
}

function buildPaths(stateDir, version, sourceSha256) {
  return {
    stateDir,
    statePath: path.join(stateDir, STATE_FILENAME),
    lockPath: path.join(stateDir, LOCK_FILENAME),
    backupPath: path.join(stateDir, `server.js.${version}.${sourceSha256}.bak`),
  };
}

function validateDiscoveredEntry(version, entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw stateError(`Invalid discovered target entry for ${version}`);
  }
  const relativePath = entry.targetRelativePath;
  if (typeof relativePath !== 'string' || !relativePath.trim() || path.isAbsolute(relativePath)) {
    throw stateError(`Invalid discovered target path for ${version}`);
  }
  if (typeof entry.sourceSha256 !== 'string' || !HEX64.test(entry.sourceSha256)) {
    throw stateError(`Invalid discovered source hash for ${version}`);
  }
  const anchors = entry.anchors;
  if (!anchors || typeof anchors !== 'object' || Array.isArray(anchors)) {
    throw stateError(`Invalid discovered anchors for ${version}`);
  }
  if (anchors.insertAnchor !== INSERT_ANCHOR && anchors.insertAnchor !== INSERT_CLASS_ANCHOR) {
    throw stateError(`Invalid discovered insertion anchor for ${version}`);
  }
  if (typeof anchors.callAnchorPattern !== 'string' || !anchors.callAnchorPattern.trim()) {
    throw stateError(`Invalid discovered call anchor pattern for ${version}`);
  }
  try {
    new RegExp(anchors.callAnchorPattern, 'g');
  } catch {
    throw stateError(`Invalid discovered call anchor pattern for ${version}`);
  }
  if (anchors.callAnchorCount !== 2) {
    throw stateError(`Invalid discovered call anchor count for ${version}`);
  }
  return entry;
}

function readDiscoveredTargets(stateDir) {
  const filePath = path.join(stateDir, DISCOVERED_FILENAME);
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { filePath, raw: null, data: {} };
    throw stateError(`Cannot read discovered targets file ${filePath}: ${error.message}`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw stateError(`Invalid ${DISCOVERED_FILENAME} at ${filePath}: ${error.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw stateError(`${DISCOVERED_FILENAME} must be an object`);
  }
  for (const [version, entry] of Object.entries(data)) validateDiscoveredEntry(version, entry);
  return { filePath, raw, data };
}

function stateError(message) {
  return new PatchError(EXIT.BACKUP_STATE_ERROR, message);
}

function validateStateShape(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw stateError('state.json must be an object');
  for (const field of ['patchId', 'stepcodeVersion', 'targetPath', 'backupPath']) {
    if (typeof state[field] !== 'string' || !state[field].trim()) throw stateError(`state.json ${field} must be a non-empty string`);
  }
  if (typeof state.sourceSha256 !== 'string' || !HEX64.test(state.sourceSha256)) throw stateError('state.json sourceSha256 must be a lowercase SHA-256 hex digest');
  if (state.patchedSha256 !== null && (typeof state.patchedSha256 !== 'string' || !HEX64.test(state.patchedSha256))) {
    throw stateError('state.json patchedSha256 must be null or a lowercase SHA-256 hex digest');
  }
  if (state.appliedAt !== null && (typeof state.appliedAt !== 'string' || !state.appliedAt.trim())) {
    throw stateError('state.json appliedAt must be null or a non-empty string');
  }
  if ((state.patchedSha256 === null) !== (state.appliedAt === null)) {
    throw stateError('state.json patchedSha256 and appliedAt must both be null or both be set');
  }
}

function readState(statePath) {
  let raw;
  try {
    raw = fs.readFileSync(statePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw stateError(`Cannot read state file ${statePath}: ${error.message}`);
  }
  let state;
  try {
    state = JSON.parse(raw);
  } catch (error) {
    throw stateError(`Invalid state.json at ${statePath}: ${error.message}`);
  }
  validateStateShape(state);
  return { raw, state };
}

function validateStateContext(state, expected) {
  if (state.patchId !== PATCH_ID) throw stateError(`state.json patchId ${state.patchId} does not match ${PATCH_ID}`);
  if (state.stepcodeVersion !== expected.version) throw stateError(`state.json stepcodeVersion ${state.stepcodeVersion} does not match ${expected.version}`);
  if (!samePath(state.targetPath, expected.targetPath)) throw stateError(`state.json targetPath ${state.targetPath} does not match ${expected.targetPath}`);
  if (state.sourceSha256 !== expected.sourceSha256) throw stateError(`state.json sourceSha256 ${state.sourceSha256} does not match ${expected.sourceSha256}`);
  if (!samePath(state.backupPath, expected.backupPath)) throw stateError(`state.json backupPath ${state.backupPath} does not match ${expected.backupPath}`);
}

function parseLockInfo(raw) {
  try {
    const info = JSON.parse(raw);
    if (!info || typeof info !== 'object' || Array.isArray(info)) return null;
    const pid = Number(info.pid);
    const createdAtMs = Date.parse(info.createdAt);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isFinite(createdAtMs)) return null;
    return { pid, createdAtMs, token: typeof info.token === 'string' ? info.token : '' };
  } catch {
    return null;
  }
}

function isProcessAlive(pid) {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function inspectLock(lockPath, staleMs) {
  let raw;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { path: lockPath, exists: false, active: false, stale: false, reason: null, raw: null, info: null };
    throw stateError(`Cannot read lock file ${lockPath}: ${error.message}`);
  }
  const info = parseLockInfo(raw);
  let stale = false;
  let reason = null;
  if (!info) {
    stale = true;
    reason = 'invalid lock file';
  } else {
    const age = Date.now() - info.createdAtMs;
    if (!Number.isFinite(age) || age > staleMs) {
      stale = true;
      reason = 'expired lock';
    } else if (!isProcessAlive(info.pid)) {
      stale = true;
      reason = 'dead lock owner';
    }
  }
  return { path: lockPath, exists: true, active: !stale, stale, reason, raw, info };
}

function summarizeLock(lock) {
  if (!lock) return null;
  return {
    path: lock.lockPath ?? lock.path,
    exists: lock.exists ?? true,
    active: Boolean(lock.active),
    stale: Boolean(lock.stale),
    reason: lock.reason ?? null,
    pid: lock.info?.pid ?? lock.pid ?? null,
  };
}

function acquireLock(lockPath, staleMs) {
  ensureStateDir(path.dirname(lockPath));
  const existing = inspectLock(lockPath, staleMs);
  if (existing.active) {
    throw stateError(`Patch lock is active at ${lockPath} (pid ${existing.info?.pid ?? 'unknown'})`);
  }
  if (existing.exists) {
    let currentRaw;
    try {
      currentRaw = fs.readFileSync(lockPath, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw stateError(`Cannot re-read stale lock ${lockPath}: ${error.message}`);
      currentRaw = null;
    }
    if (currentRaw !== null) {
      if (currentRaw !== existing.raw) throw stateError(`Patch lock changed while clearing stale lock: ${lockPath}`);
      try {
        fs.unlinkSync(lockPath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw stateError(`Cannot clear stale lock ${lockPath}: ${error.message}`);
      }
    }
  }
  const token = crypto.randomUUID();
  const payload = JSON.stringify({ patchId: PATCH_ID, pid: process.pid, createdAt: new Date().toISOString(), token }) + '\n';
  let fd;
  try {
    fd = fs.openSync(lockPath, 'wx', 0o600);
    fs.writeFileSync(fd, payload);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    if (error.code === 'EEXIST') throw stateError(`Patch lock already exists at ${lockPath}`);
    throw stateError(`Cannot create patch lock at ${lockPath}: ${error.message}`);
  }
  let released = false;
  return {
    lockPath,
    token,
    pid: process.pid,
    active: true,
    stale: false,
    reason: null,
    release() {
      if (released) return;
      released = true;
      try {
        const current = fs.readFileSync(lockPath, 'utf8');
        if (current.includes(token)) fs.unlinkSync(lockPath);
      } catch {
        // A failed release leaves a lock that the next run treats as stale once this process exits or expires.
      }
    },
  };
}

function ensureStateDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error) {
    throw stateError(`Cannot create state directory ${dir}: ${error.message}`);
  }
}

function writeTempVerified(dir, label, data, expectedHash, mode, errorCode) {
  const tempPath = path.join(dir, `.stepcode-hook-patch.${label}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tempPath, 'wx', mode);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    const actualHash = sha256(fs.readFileSync(tempPath));
    if (actualHash !== expectedHash) {
      throw new PatchError(errorCode, `Temp file hash mismatch at ${tempPath}: expected ${expectedHash}, got ${actualHash}`);
    }
    return tempPath;
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
    throw error instanceof PatchError ? error : new PatchError(errorCode, `Cannot write temp file in ${dir}: ${error.message}`);
  }
}

function renameOrThrow(sourcePath, targetPath, errorCode, label) {
  try {
    fs.renameSync(sourcePath, targetPath);
  } catch (error) {
    try { fs.unlinkSync(sourcePath); } catch { /* ignore */ }
    throw new PatchError(errorCode, `Cannot replace ${label} at ${targetPath}: ${error.message}`);
  }
}

function verifyFileHash(filePath, expectedHash, errorCode, label) {
  let bytes;
  try {
    bytes = fs.readFileSync(filePath);
  } catch (error) {
    throw new PatchError(errorCode, `Cannot read ${label} at ${filePath}: ${error.message}`);
  }
  const actualHash = sha256(bytes);
  if (actualHash !== expectedHash) {
    throw new PatchError(errorCode, `${label} hash mismatch at ${filePath}: expected ${expectedHash}, got ${actualHash}`);
  }
  return bytes;
}

function readBackup(backupPath, expectedSourceSha256) {
  let bytes;
  try {
    bytes = fs.readFileSync(backupPath);
  } catch (error) {
    if (error.code === 'ENOENT') throw stateError(`Backup file is missing: ${backupPath}`);
    throw stateError(`Cannot read backup file ${backupPath}: ${error.message}`);
  }
  const actualHash = sha256(bytes);
  if (actualHash !== expectedSourceSha256) {
    throw stateError(`Backup hash mismatch at ${backupPath}: expected ${expectedSourceSha256}, got ${actualHash}`);
  }
  return bytes;
}

function writeBackupAtomic(paths, sourceBytes, sourceSha256) {
  ensureStateDir(paths.stateDir);
  const tempPath = writeTempVerified(paths.stateDir, 'backup', sourceBytes, sourceSha256, 0o600, EXIT.BACKUP_STATE_ERROR);
  renameOrThrow(tempPath, paths.backupPath, EXIT.BACKUP_STATE_ERROR, 'backup');
  readBackup(paths.backupPath, sourceSha256);
}

function writeStateAtomic(statePath, state) {
  const dir = path.dirname(statePath);
  ensureStateDir(dir);
  const data = Buffer.from(`${JSON.stringify(state, null, 2)}\n`, 'utf8');
  const tempPath = writeTempVerified(dir, 'state', data, sha256(data), 0o600, EXIT.BACKUP_STATE_ERROR);
  renameOrThrow(tempPath, statePath, EXIT.BACKUP_STATE_ERROR, 'state');
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch (error) {
    throw stateError(`Cannot verify state file ${statePath}: ${error.message}`);
  }
  if (JSON.stringify(parsed) !== JSON.stringify(state)) throw stateError(`State verification failed after write: ${statePath}`);
}

function restoreStateRecord(statePath, record) {
  try {
    if (!record) {
      try {
        fs.unlinkSync(statePath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      return;
    }
    const dir = path.dirname(statePath);
    const data = Buffer.from(record.raw, 'utf8');
    const tempPath = writeTempVerified(dir, 'state', data, sha256(data), 0o600, EXIT.BACKUP_STATE_ERROR);
    renameOrThrow(tempPath, statePath, EXIT.BACKUP_STATE_ERROR, 'state');
  } catch (error) {
    throw stateError(`Cannot restore state file ${statePath}: ${error.message}`);
  }
}

function readTargetMode(targetPath) {
  try {
    return (fs.statSync(targetPath).mode & 0o777) || 0o666;
  } catch (error) {
    throw new PatchError(EXIT.IO_ERROR, `Cannot stat target file ${targetPath}: ${error.message}`);
  }
}

function replaceTargetWithBytes(targetPath, bytes, expectedHash, mode) {
  const dir = path.dirname(targetPath);
  const tempPath = writeTempVerified(dir, 'target', bytes, expectedHash, mode, EXIT.IO_ERROR);
  renameOrThrow(tempPath, targetPath, EXIT.IO_ERROR, 'target');
  verifyFileHash(targetPath, expectedHash, EXIT.BACKUP_STATE_ERROR, 'target');
}

function readTargetContext(installDir, registry, discoveredData) {
  const installStat = getFileStat(installDir, EXIT.IO_ERROR);
  if (!installStat) throw new PatchError(EXIT.IO_ERROR, `Install directory not found: ${installDir}`);
  if (!installStat.isDirectory()) throw new PatchError(EXIT.IO_ERROR, `Install path is not a directory: ${installDir}`);
  const version = readStepCodeVersion(installDir);
  const spec = resolveTargetSpec(registry, version, discoveredData);
  const targetPath = path.resolve(installDir, spec.targetRelativePath);
  if (!isPathContained(installDir, targetPath)) throw new PatchError(EXIT.IO_ERROR, `Target path escapes install directory: ${targetPath}`);
  let bytes;
  try {
    bytes = fs.readFileSync(targetPath);
  } catch (error) {
    throw new PatchError(EXIT.IO_ERROR, `Cannot read target file ${targetPath}: ${error.message}`);
  }
  return { installDir, version, spec, targetPath, bytes, text: bytes.toString('utf8'), hash: sha256(bytes) };
}

function createReport(parsed) {
  return {
    ok: false,
    action: parsed.action,
    result: 'error',
    code: EXIT.IO_ERROR,
    dryRun: Boolean(parsed.dryRun),
    applied: false,
    installDir: parsed.installDir,
    stateDir: parsed.stateDir,
    stepcodeVersion: null,
    supported: null,
    targetPath: null,
    sourceSha256: null,
    targetSha256: null,
    patchedSha256: null,
    statePath: path.join(parsed.stateDir, STATE_FILENAME),
    backupPath: null,
    backupExists: false,
    lockPath: path.join(parsed.stateDir, LOCK_FILENAME),
    lock: null,
    markerCount: null,
    anchors: null,
    state: null,
    message: '',
  };
}

function asPatchError(error, fallbackCode) {
  if (error instanceof PatchError) return error;
  return new PatchError(fallbackCode, error?.message ? String(error.message) : String(error));
}

function isStateForExpectedContext(state, expected) {
  return state.patchId === PATCH_ID
    && state.stepcodeVersion === expected.version
    && samePath(state.targetPath, expected.targetPath)
    && state.sourceSha256 === expected.sourceSha256
    && samePath(state.backupPath, expected.backupPath);
}

function preflightApply(parsed, { registry, lockStaleMs, skipLock = false, allowStaleState = false }) {
  const report = createReport(parsed);
  try {
    if (!skipLock) {
      const lock = inspectLock(path.join(parsed.stateDir, LOCK_FILENAME), lockStaleMs);
      report.lock = summarizeLock(lock);
      if (lock.active) throw stateError(`Patch lock is active at ${lock.path} (pid ${lock.info?.pid ?? 'unknown'})`);
    }
    const discovered = readDiscoveredTargets(parsed.stateDir);
    const ctx = readTargetContext(parsed.installDir, registry, discovered.data);
    report.stepcodeVersion = ctx.version;
    report.supported = true;
    report.targetKind = ctx.spec.kind;
    report.targetPath = ctx.targetPath;
    report.sourceSha256 = ctx.spec.sourceSha256;
    report.targetSha256 = ctx.hash;
    const paths = buildPaths(parsed.stateDir, ctx.version, ctx.spec.sourceSha256);
    report.statePath = paths.statePath;
    report.backupPath = paths.backupPath;
    const stateRecord = readState(paths.statePath);
    let staleState = false;
    if (stateRecord) {
      const expected = {
        version: ctx.version,
        targetPath: ctx.targetPath,
        sourceSha256: ctx.spec.sourceSha256,
        backupPath: paths.backupPath,
      };
      if (isStateForExpectedContext(stateRecord.state, expected)) {
        // State matches this target; no extra validation needed.
      } else if (allowStaleState) {
        staleState = true;
      } else {
        validateStateContext(stateRecord.state, expected);
      }
    }
    report.state = stateRecord ? stateRecord.state : null;
    const counts = inspectSourceAnchors(ctx.text);
    report.anchors = counts;
    report.markerCount = counts.marker;
    if (ctx.hash === ctx.spec.sourceSha256) {
      if (ctx.spec.kind === 'discovered') {
        discoverAnchors(ctx.text);
        const baseCounts = inspectSourceAnchors(ctx.text);
        if (baseCounts.marker !== 0 || baseCounts.helper !== 0) {
          throw new PatchError(EXIT.ANCHOR_CONFLICT, `Source anchor/marker conflict: marker=${baseCounts.marker} (expected 0), helper=${baseCounts.helper} (expected 0)`);
        }
      } else {
        assertAnchorCounts(counts, UNPATCHED_ANCHORS, 'Source');
      }
      if (!staleState && stateRecord && stateRecord.state.patchedSha256 !== null) {
        throw stateError('State records an applied patch, but target matches the original source hash.');
      }
      const backupStat = getFileStat(paths.backupPath, EXIT.BACKUP_STATE_ERROR);
      if (backupStat) {
        if (!backupStat.isFile()) throw stateError(`Backup path is not a file: ${paths.backupPath}`);
        readBackup(paths.backupPath, ctx.spec.sourceSha256);
        report.backupExists = true;
      }
      const patchedSource = buildPatchedSourceForSpec(ctx.text, ctx.spec);
      const patchedBytes = Buffer.from(patchedSource, 'utf8');
      const patchedHash = sha256(patchedBytes);
      report.patchedSha256 = patchedHash;
      report.ok = true;
      report.code = EXIT.OK;
      report.applied = false;
      report.result = parsed.dryRun ? 'would-apply' : 'ready-to-apply';
      report.message = parsed.dryRun ? 'Dry run: patch can be applied.' : 'Target is ready to patch.';
      return { report, plan: { kind: 'apply', ctx, paths, stateRecord, patchedBytes, patchedHash } };
    }
    if (!staleState && stateRecord && stateRecord.state.patchedSha256 === ctx.hash) {
      assertPatchedAnchorsForSpec(ctx.text, ctx.spec, counts);
      const backupBytes = readBackup(paths.backupPath, ctx.spec.sourceSha256);
      report.backupExists = true;
      let rebuiltHashes;
      try {
        rebuiltHashes = rebuildPatchedCandidates(backupBytes.toString('utf8'), ctx.spec)
          .map((rebuilt) => sha256(Buffer.from(rebuilt, 'utf8')));
      } catch (error) {
        throw stateError(`Backup is not a valid patch source: ${error.message}`);
      }
      if (!rebuiltHashes.includes(ctx.hash) || !rebuiltHashes.includes(stateRecord.state.patchedSha256)) {
        throw stateError(`Backup/state mismatch: rebuilt patched hash ${rebuiltHashes[0]}, target ${ctx.hash}, state ${stateRecord.state.patchedSha256}`);
      }
      report.patchedSha256 = ctx.hash;
      report.ok = true;
      report.code = EXIT.OK;
      report.applied = true;
      report.result = 'already-applied';
      report.message = 'Patch is already applied and matches state and backup.';
      return { report, plan: { kind: 'already-applied', ctx, paths, stateRecord } };
    }
    throw new PatchError(
      EXIT.HASH_MISMATCH,
      `Target SHA-256 ${ctx.hash} does not match supported source ${ctx.spec.sourceSha256}${stateRecord ? ` or state patchedSha256 ${stateRecord.state.patchedSha256}` : ''}.`,
    );
  } catch (error) {
    const patchError = asPatchError(error, EXIT.IO_ERROR);
    patchError.details = report;
    throw patchError;
  }
}

function preflightRollback(parsed, { registry, lockStaleMs, skipLock = false }) {
  const report = createReport(parsed);
  try {
    if (!skipLock) {
      const lock = inspectLock(path.join(parsed.stateDir, LOCK_FILENAME), lockStaleMs);
      report.lock = summarizeLock(lock);
      if (lock.active) throw stateError(`Patch lock is active at ${lock.path} (pid ${lock.info?.pid ?? 'unknown'})`);
    }
    const discovered = readDiscoveredTargets(parsed.stateDir);
    const ctx = readTargetContext(parsed.installDir, registry, discovered.data);
    report.stepcodeVersion = ctx.version;
    report.supported = true;
    report.targetKind = ctx.spec.kind;
    report.targetPath = ctx.targetPath;
    report.sourceSha256 = ctx.spec.sourceSha256;
    report.targetSha256 = ctx.hash;
    const paths = buildPaths(parsed.stateDir, ctx.version, ctx.spec.sourceSha256);
    report.statePath = paths.statePath;
    report.backupPath = paths.backupPath;
    const stateRecord = readState(paths.statePath);
    if (!stateRecord) throw new PatchError(EXIT.ROLLBACK_REFUSED, `No patch state found at ${paths.statePath}; rollback refused.`);
    report.state = stateRecord.state;
    validateStateContext(stateRecord.state, {
      version: ctx.version,
      targetPath: ctx.targetPath,
      sourceSha256: ctx.spec.sourceSha256,
      backupPath: paths.backupPath,
    });
    const state = stateRecord.state;
    if (state.patchedSha256 === null) throw new PatchError(EXIT.ROLLBACK_REFUSED, 'State records a rolled-back patch; rollback refused.');
    if (ctx.hash !== state.patchedSha256) {
      throw new PatchError(EXIT.ROLLBACK_REFUSED, `Target SHA-256 ${ctx.hash} does not match state patchedSha256 ${state.patchedSha256}; rollback refused.`);
    }
    const counts = inspectSourceAnchors(ctx.text);
    report.anchors = counts;
    report.markerCount = counts.marker;
    assertPatchedAnchorsForSpec(ctx.text, ctx.spec, counts);
    const backupBytes = readBackup(paths.backupPath, ctx.spec.sourceSha256);
    report.backupExists = true;
    let rebuiltHashes;
    try {
      rebuiltHashes = rebuildPatchedCandidates(backupBytes.toString('utf8'), ctx.spec)
        .map((rebuilt) => sha256(Buffer.from(rebuilt, 'utf8')));
    } catch (error) {
      throw stateError(`Backup is not a valid patch source: ${error.message}`);
    }
    if (!rebuiltHashes.includes(state.patchedSha256) || !rebuiltHashes.includes(ctx.hash)) {
      throw stateError(`Backup/state patched hash mismatch: rebuilt ${rebuiltHashes[0]}, target ${ctx.hash}, state ${state.patchedSha256}`);
    }
    report.patchedSha256 = state.patchedSha256;
    report.ok = true;
    report.code = EXIT.OK;
    report.applied = true;
    report.result = 'ready-to-rollback';
    report.message = 'Patch can be rolled back.';
    return { report, plan: { kind: 'rollback', ctx, paths, stateRecord, backupBytes } };
  } catch (error) {
    const patchError = asPatchError(error, EXIT.IO_ERROR);
    patchError.details = report;
    throw patchError;
  }
}

function executeApply(plan) {
  const { ctx, paths, stateRecord, patchedBytes, patchedHash } = plan;
  const sourceSha256 = ctx.spec.sourceSha256;
  const originalMode = readTargetMode(ctx.targetPath);
  let targetTemp = null;
  let targetReplaced = false;
  let stateTouched = false;
  try {
    writeBackupAtomic(paths, ctx.bytes, sourceSha256);
    targetTemp = writeTempVerified(path.dirname(ctx.targetPath), 'target', patchedBytes, patchedHash, originalMode, EXIT.IO_ERROR);
    renameOrThrow(targetTemp, ctx.targetPath, EXIT.IO_ERROR, 'target');
    targetTemp = null;
    targetReplaced = true;
    verifyFileHash(ctx.targetPath, patchedHash, EXIT.BACKUP_STATE_ERROR, 'patched target');
    const newState = {
      patchId: PATCH_ID,
      stepcodeVersion: ctx.version,
      targetPath: ctx.targetPath,
      sourceSha256,
      patchedSha256: patchedHash,
      backupPath: paths.backupPath,
      appliedAt: new Date().toISOString(),
    };
    stateTouched = true;
    writeStateAtomic(paths.statePath, newState);
    return newState;
  } catch (error) {
    const failure = asPatchError(error, EXIT.IO_ERROR);
    if (targetTemp) {
      try { fs.unlinkSync(targetTemp); } catch { /* ignore */ }
    }
    if (targetReplaced) {
      try {
        const backupBytes = readBackup(paths.backupPath, sourceSha256);
        replaceTargetWithBytes(ctx.targetPath, backupBytes, sourceSha256, originalMode);
      } catch (restoreError) {
        throw new PatchError(EXIT.BACKUP_STATE_ERROR, `${failure.message}; restoring backup failed: ${restoreError.message}`);
      }
    }
    if (stateTouched) {
      try {
        restoreStateRecord(paths.statePath, stateRecord);
      } catch (restoreError) {
        throw new PatchError(EXIT.BACKUP_STATE_ERROR, `${failure.message}; restoring state failed: ${restoreError.message}`);
      }
    }
    throw failure;
  }
}

function executeRollback(plan) {
  const { ctx, paths, stateRecord, backupBytes } = plan;
  const sourceSha256 = ctx.spec.sourceSha256;
  const state = stateRecord.state;
  const patchedSha256 = state.patchedSha256;
  const originalMode = readTargetMode(ctx.targetPath);
  const updatedState = { ...state, patchedSha256: null, appliedAt: null };
  let targetTemp = null;
  let targetReplaced = false;
  let stateTouched = false;
  try {
    targetTemp = writeTempVerified(path.dirname(ctx.targetPath), 'target', backupBytes, sourceSha256, originalMode, EXIT.IO_ERROR);
    renameOrThrow(targetTemp, ctx.targetPath, EXIT.IO_ERROR, 'target');
    targetTemp = null;
    targetReplaced = true;
    verifyFileHash(ctx.targetPath, sourceSha256, EXIT.BACKUP_STATE_ERROR, 'rolled-back target');
    stateTouched = true;
    writeStateAtomic(paths.statePath, updatedState);
    return updatedState;
  } catch (error) {
    const failure = asPatchError(error, EXIT.IO_ERROR);
    if (targetTemp) {
      try { fs.unlinkSync(targetTemp); } catch { /* ignore */ }
    }
    if (targetReplaced) {
      try {
        replaceTargetWithBytes(ctx.targetPath, ctx.bytes, patchedSha256, originalMode);
      } catch (restoreError) {
        throw new PatchError(EXIT.BACKUP_STATE_ERROR, `${failure.message}; restoring patched target failed: ${restoreError.message}`);
      }
    }
    if (stateTouched) {
      try {
        restoreStateRecord(paths.statePath, stateRecord);
      } catch (restoreError) {
        throw new PatchError(EXIT.BACKUP_STATE_ERROR, `${failure.message}; restoring state failed: ${restoreError.message}`);
      }
    }
    throw failure;
  }
}

function runApply(parsed, deps) {
  const first = preflightApply(parsed, deps);
  if (parsed.dryRun || first.plan.kind === 'already-applied') return first.report;
  const lock = acquireLock(first.plan.paths.lockPath, deps.lockStaleMs);
  try {
    const second = preflightApply(parsed, { ...deps, skipLock: true });
    second.report.lock = summarizeLock(lock);
    if (second.plan.kind === 'already-applied') return second.report;
    const state = executeApply(second.plan);
    second.report.state = state;
    second.report.applied = true;
    second.report.result = 'applied';
    second.report.ok = true;
    second.report.code = EXIT.OK;
    second.report.message = `Applied patch ${PATCH_ID} to ${second.plan.ctx.targetPath}.`;
    return second.report;
  } finally {
    lock.release();
  }
}

function runRollback(parsed, deps) {
  const first = preflightRollback(parsed, deps);
  const lock = acquireLock(first.plan.paths.lockPath, deps.lockStaleMs);
  try {
    const second = preflightRollback(parsed, { ...deps, skipLock: true });
    second.report.lock = summarizeLock(lock);
    const state = executeRollback(second.plan);
    second.report.state = state;
    second.report.applied = false;
    second.report.result = 'rolled-back';
    second.report.ok = true;
    second.report.code = EXIT.OK;
    second.report.message = `Rolled back patch ${PATCH_ID} at ${second.plan.ctx.targetPath}.`;
    return second.report;
  } finally {
    lock.release();
  }
}

function writeJsonAtomic(filePath, value, label) {
  const dir = path.dirname(filePath);
  ensureStateDir(dir);
  const data = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
  const tempPath = writeTempVerified(dir, label, data, sha256(data), 0o600, EXIT.BACKUP_STATE_ERROR);
  renameOrThrow(tempPath, filePath, EXIT.BACKUP_STATE_ERROR, label);
  try {
    JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw stateError(`Cannot verify ${label} at ${filePath}: ${error.message}`);
  }
}

function writeUpgradeReport(stateDir, upgradeReport) {
  const filePath = path.join(stateDir, UPGRADE_REPORT_FILENAME);
  writeJsonAtomic(filePath, upgradeReport, 'upgrade-report');
  return filePath;
}

function defaultRunNodeCheck(filePath) {
  const result = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8', windowsHide: true });
  return {
    ok: result.status === 0 && !result.error,
    exitCode: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? result.error.message : null,
  };
}

function normalizeCheckOutcome(raw, tempFile) {
  let outcome = raw;
  if (typeof raw === 'boolean') outcome = { ok: raw };
  if (!outcome || typeof outcome !== 'object') outcome = { ok: false, error: 'node check runner returned no result' };
  const ok = outcome.ok === true;
  const exitCode = Number.isInteger(outcome.exitCode) ? outcome.exitCode : (ok ? 0 : null);
  return {
    ran: true,
    ok,
    command: `"${process.execPath}" --check "${tempFile}"`,
    exitCode,
    stdout: typeof outcome.stdout === 'string' ? outcome.stdout : '',
    stderr: typeof outcome.stderr === 'string' ? outcome.stderr : '',
    error: outcome.error ? String(outcome.error) : (ok ? null : `node --check failed${exitCode === null ? '' : ` with exit code ${exitCode}`}`),
  };
}

function validatePatchedCandidate(patchedSource, runNodeCheck) {
  let tempDir = null;
  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepcode-hook-patch-check-'));
    const tempFile = path.join(tempDir, 'server.js');
    fs.writeFileSync(tempFile, patchedSource, 'utf8');
    const raw = runNodeCheck(tempFile);
    return normalizeCheckOutcome(raw, tempFile);
  } catch (error) {
    return {
      ran: true,
      ok: false,
      command: null,
      exitCode: null,
      stdout: '',
      stderr: '',
      error: `Cannot validate candidate: ${error.message}`,
    };
  } finally {
    if (tempDir) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

function describeDiscovery(mode, anchors, error = null) {
  return {
    mode,
    insertAnchor: anchors?.insertAnchor ?? null,
    insertAnchorCount: anchors ? (anchors.insertAnchorCount ?? 1) : null,
    callAnchorPattern: anchors?.callAnchorPattern ?? null,
    callAnchorCount: anchors?.callAnchorCount ?? null,
    error,
  };
}

function createUpgradeReport() {
  return {
    timestamp: new Date().toISOString(),
    action: 'ensure',
    status: 'skipped',
    stepcodeVersion: null,
    targetPath: null,
    targetSha256: null,
    patchId: PATCH_ID,
    discovery: describeDiscovery('none', null),
    validation: {
      ran: false,
      ok: false,
      command: null,
      exitCode: null,
      stdout: '',
      stderr: '',
      error: null,
    },
    applied: false,
    error: null,
  };
}

function buildEnsureCliReport(parsed, upgrade, base = null) {
  const report = base ? { ...base } : createReport(parsed);
  const ok = upgrade.status !== 'skipped';
  report.action = 'ensure';
  report.ok = ok;
  report.result = upgrade.status;
  report.code = ok ? EXIT.OK : EXIT.ENSURE_SAFE_SKIP;
  report.applied = upgrade.applied;
  report.stepcodeVersion = upgrade.stepcodeVersion;
  report.targetPath = upgrade.targetPath;
  report.targetSha256 = upgrade.targetSha256;
  report.discovery = upgrade.discovery;
  report.validation = upgrade.validation;
  report.upgradeReportPath = path.join(parsed.stateDir, UPGRADE_REPORT_FILENAME);
  if (upgrade.error) report.error = upgrade.error;
  if (ok) {
    report.message = upgrade.status === 'already-applied'
      ? 'Patch is already applied and matches state and backup.'
      : `Applied patch ${PATCH_ID} to ${upgrade.targetPath}.`;
  } else {
    report.message = upgrade.error ?? 'ensure skipped';
  }
  return report;
}

function detectEnsureAlreadyApplied(parsed, ctx, stateRecord) {
  if (!stateRecord) return null;
  const state = stateRecord.state;
  if (state.patchId !== PATCH_ID) throw stateError(`state.json patchId ${state.patchId} does not match ${PATCH_ID}`);
  if (state.stepcodeVersion !== ctx.version || !samePath(state.targetPath, ctx.targetPath)) return null;
  if (state.patchedSha256 === ctx.hash) {
    const sourceSha256 = state.sourceSha256;
    const paths = buildPaths(parsed.stateDir, ctx.version, sourceSha256);
    if (!samePath(state.backupPath, paths.backupPath)) {
      throw stateError(`state.json backupPath ${state.backupPath} does not match ${paths.backupPath}`);
    }
    const backupBytes = readBackup(paths.backupPath, sourceSha256);
    const backupText = backupBytes.toString('utf8');
    let discovery;
    try {
      discovery = discoverAnchors(backupText);
    } catch (error) {
      throw stateError(`Backup is not a valid patch source: ${error.message}`);
    }
    const rebuiltHashes = rebuildPatchedCandidates(backupText)
      .map((rebuilt) => sha256(Buffer.from(rebuilt, 'utf8')));
    if (!rebuiltHashes.includes(ctx.hash) || !rebuiltHashes.includes(state.patchedSha256)) {
      throw stateError(`Backup/state mismatch: rebuilt patched hash ${rebuiltHashes[0]}, target ${ctx.hash}, state ${state.patchedSha256}`);
    }
    assertAdaptivePatchedAnchors(ctx.text, discovery);
    return {
      sourceSha256,
      backupPath: paths.backupPath,
      state,
      discovery: describeDiscovery('already-applied', discovery),
    };
  }
  if (state.patchedSha256 !== null && state.sourceSha256 === ctx.hash) {
    throw stateError('State records an applied patch, but target matches the original source hash.');
  }
  return null;
}

function runEnsure(parsed, deps) {
  const upgrade = createUpgradeReport();
  let targetPath = null;
  try {
    const installStat = getFileStat(parsed.installDir, EXIT.IO_ERROR);
    if (!installStat) throw new PatchError(EXIT.IO_ERROR, `Install directory not found: ${parsed.installDir}`);
    if (!installStat.isDirectory()) throw new PatchError(EXIT.IO_ERROR, `Install path is not a directory: ${parsed.installDir}`);
    const version = readStepCodeVersion(parsed.installDir);
    upgrade.stepcodeVersion = version;
    const lock = inspectLock(path.join(parsed.stateDir, LOCK_FILENAME), deps.lockStaleMs);
    if (lock.active) throw stateError(`Patch lock is active at ${lock.path} (pid ${lock.info?.pid ?? 'unknown'})`);
    const discovered = readDiscoveredTargets(parsed.stateDir);
    const registrySpec = resolveRegistrySpec(deps.registry, version);
    const discoveredEntry = Object.hasOwn(discovered.data, version) ? discovered.data[version] : null;
    const relativePath = registrySpec?.targetRelativePath ?? discoveredEntry?.targetRelativePath ?? DEFAULT_TARGET_RELATIVE_PATH;
    targetPath = path.resolve(parsed.installDir, relativePath);
    if (!isPathContained(parsed.installDir, targetPath)) {
      throw new PatchError(EXIT.IO_ERROR, `Target path escapes install directory: ${targetPath}`);
    }
    upgrade.targetPath = targetPath;
    let bytes;
    try {
      bytes = fs.readFileSync(targetPath);
    } catch (error) {
      throw new PatchError(EXIT.IO_ERROR, `Cannot read target file ${targetPath}: ${error.message}`);
    }
    const ctx = {
      installDir: parsed.installDir,
      version,
      relativePath,
      targetPath,
      bytes,
      text: bytes.toString('utf8'),
      hash: sha256(bytes),
    };
    upgrade.targetSha256 = ctx.hash;
    const stateRecord = readState(path.join(parsed.stateDir, STATE_FILENAME));

    const already = detectEnsureAlreadyApplied(parsed, ctx, stateRecord);
    if (already) {
      upgrade.status = 'already-applied';
      upgrade.applied = true;
      upgrade.discovery = already.discovery;
      upgrade.validation = { ran: false, ok: true, command: null, exitCode: null, stdout: '', stderr: '', error: null };
      upgrade.error = null;
      const report = createReport(parsed);
      report.ok = true;
      report.code = EXIT.OK;
      report.result = 'already-applied';
      report.applied = true;
      report.stepcodeVersion = version;
      report.targetPath = targetPath;
      report.targetSha256 = ctx.hash;
      report.sourceSha256 = already.sourceSha256;
      report.patchedSha256 = ctx.hash;
      report.backupPath = already.backupPath;
      report.backupExists = true;
      report.state = already.state;
      report.anchors = inspectSourceAnchors(ctx.text);
      report.markerCount = report.anchors.marker;
      const cliReport = buildEnsureCliReport(parsed, upgrade, report);
      writeUpgradeReport(parsed.stateDir, upgrade);
      return cliReport;
    }

    if (registrySpec && registrySpec.sourceSha256 === ctx.hash) {
      const candidate = buildPatchedSource(ctx.text);
      const validation = validatePatchedCandidate(candidate, deps.runNodeCheck);
      upgrade.validation = validation;
      if (!validation.ok) {
        throw new PatchError(EXIT.ENSURE_SAFE_SKIP, `Candidate validation failed: ${validation.error ?? 'node --check failed'}`);
      }
      const applyReport = runApply(parsed, { ...deps, allowStaleState: true });
      upgrade.status = applyReport.result === 'already-applied' ? 'already-applied' : 'applied';
      upgrade.applied = true;
      upgrade.discovery = describeDiscovery('registry', {
        insertAnchor: INSERT_ANCHOR,
        insertAnchorCount: 1,
        callAnchorPattern: CALL_ANCHOR_PATTERN_SOURCE,
        callAnchorCount: 2,
      });
      upgrade.error = null;
      const cliReport = buildEnsureCliReport(parsed, upgrade, applyReport);
      writeUpgradeReport(parsed.stateDir, upgrade);
      return cliReport;
    }

    if (discoveredEntry && discoveredEntry.sourceSha256 === ctx.hash) {
      const anchors = {
        insertAnchor: discoveredEntry.anchors.insertAnchor,
        callAnchorPattern: discoveredEntry.anchors.callAnchorPattern,
        callAnchorCount: discoveredEntry.anchors.callAnchorCount,
      };
      upgrade.discovery = describeDiscovery('discovered', { ...anchors, insertAnchorCount: 1 });
      const candidate = buildAdaptivePatchedSource(ctx.text, anchors);
      const validation = validatePatchedCandidate(candidate, deps.runNodeCheck);
      upgrade.validation = validation;
      if (!validation.ok) {
        throw new PatchError(EXIT.ENSURE_SAFE_SKIP, `Candidate validation failed: ${validation.error ?? 'node --check failed'}`);
      }
      const applyReport = runApply(parsed, { ...deps, allowStaleState: true });
      upgrade.status = applyReport.result === 'already-applied' ? 'already-applied' : 'applied';
      upgrade.applied = true;
      upgrade.error = null;
      const cliReport = buildEnsureCliReport(parsed, upgrade, applyReport);
      writeUpgradeReport(parsed.stateDir, upgrade);
      return cliReport;
    }

    let discovery;
    try {
      discovery = discoverAnchors(ctx.text);
    } catch (error) {
      upgrade.discovery = describeDiscovery('adaptive', null, error.message);
      throw error;
    }
    upgrade.discovery = describeDiscovery('adaptive', discovery);
    const candidate = buildAdaptivePatchedSource(ctx.text);
    const validation = validatePatchedCandidate(candidate, deps.runNodeCheck);
    upgrade.validation = validation;
    if (!validation.ok) {
      throw new PatchError(EXIT.ENSURE_SAFE_SKIP, `Candidate validation failed: ${validation.error ?? 'node --check failed'}`);
    }
    const nextDiscovered = {
      ...discovered.data,
      [version]: {
        targetRelativePath: relativePath,
        sourceSha256: ctx.hash,
        anchors: {
          insertAnchor: discovery.insertAnchor,
          callAnchorPattern: discovery.callAnchorPattern,
          callAnchorCount: discovery.callAnchorCount,
        },
        discoveredAt: new Date().toISOString(),
      },
    };
    writeJsonAtomic(discovered.filePath, nextDiscovered, 'discovered-targets');
    const applyReport = runApply(parsed, { ...deps, allowStaleState: true });
    upgrade.status = applyReport.result === 'already-applied' ? 'already-applied' : 'applied';
    upgrade.applied = true;
    upgrade.error = null;
    const cliReport = buildEnsureCliReport(parsed, upgrade, applyReport);
    writeUpgradeReport(parsed.stateDir, upgrade);
    return cliReport;
  } catch (error) {
    const patchError = asPatchError(error, EXIT.ENSURE_SAFE_SKIP);
    upgrade.status = 'skipped';
    upgrade.applied = false;
    upgrade.error = patchError.message;
    if (!upgrade.targetPath && targetPath) upgrade.targetPath = targetPath;
    const report = buildEnsureCliReport(parsed, upgrade, null);
    report.ok = false;
    report.code = EXIT.ENSURE_SAFE_SKIP;
    report.result = 'skipped';
    report.error = patchError.message;
    report.message = patchError.message;
    try {
      writeUpgradeReport(parsed.stateDir, upgrade);
    } catch (reportError) {
      report.error = `${patchError.message}; cannot write upgrade report: ${reportError.message}`;
      report.message = report.error;
    }
    return report;
  }
}

function parseCli(argv, env) {
  const args = Array.isArray(argv) ? argv.slice() : [];
  let action = null;
  let installDir = null;
  let stateDir = null;
  let dryRun = false;
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--install-dir' || arg === '--state-dir') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new PatchError(EXIT.IO_ERROR, `Option ${arg} requires a path`);
      index += 1;
      if (arg === '--install-dir') installDir = value;
      else stateDir = value;
      continue;
    }
    if (arg.startsWith('--install-dir=')) {
      installDir = arg.slice('--install-dir='.length);
      if (!installDir) throw new PatchError(EXIT.IO_ERROR, '--install-dir requires a path');
      continue;
    }
    if (arg.startsWith('--state-dir=')) {
      stateDir = arg.slice('--state-dir='.length);
      if (!stateDir) throw new PatchError(EXIT.IO_ERROR, '--state-dir requires a path');
      continue;
    }
    if (arg.startsWith('-')) throw new PatchError(EXIT.IO_ERROR, `Unknown option: ${arg}`);
    if (action === null) {
      action = arg;
      continue;
    }
    throw new PatchError(EXIT.IO_ERROR, `Unexpected argument: ${arg}`);
  }
  if (!action) throw new PatchError(EXIT.IO_ERROR, 'Missing action: status, check, apply, rollback, or ensure');
  if (!['status', 'check', 'apply', 'rollback', 'ensure'].includes(action)) throw new PatchError(EXIT.IO_ERROR, `Unknown action: ${action}`);
  if (!installDir) throw new PatchError(EXIT.IO_ERROR, '--install-dir <path> is required');
  if (dryRun && action !== 'apply') throw new PatchError(EXIT.IO_ERROR, '--dry-run is only valid with apply');
  return {
    action,
    installDir: path.resolve(installDir),
    stateDir: stateDir ? path.resolve(stateDir) : defaultStateDir(env),
    dryRun,
    json,
  };
}

function formatHuman(report) {
  const lockState = !report.lock ? 'n/a' : report.lock.active ? 'active' : report.lock.stale ? 'stale' : 'none';
  return [
    `${report.action}: ${report.result}`,
    `stepcodeVersion: ${report.stepcodeVersion ?? 'unknown'}`,
    `targetPath: ${report.targetPath ?? 'n/a'}`,
    `targetSha256: ${report.targetSha256 ?? 'n/a'}`,
    `sourceSha256: ${report.sourceSha256 ?? 'n/a'}`,
    `patchedSha256: ${report.patchedSha256 ?? 'n/a'}`,
    `statePath: ${report.statePath}`,
    `backupPath: ${report.backupPath ?? 'n/a'} (${report.backupExists ? 'exists' : 'missing'})`,
    `lock: ${lockState}`,
    `message: ${report.message}`,
  ].join('\n');
}

function emitReport(report, parsed, stdout) {
  if (parsed.json) stdout(JSON.stringify(report, null, 2) + '\n');
  else stdout(formatHuman(report) + '\n');
}

export async function runCli(argv, options = {}) {
  const registry = options.registry ?? DEFAULT_TARGETS;
  const env = options.env ?? process.env;
  const lockStaleMs = options.lockStaleMs ?? DEFAULT_LOCK_STALE_MS;
  const stdout = options.stdout ?? ((chunk) => process.stdout.write(chunk));
  const stderr = options.stderr ?? ((chunk) => process.stderr.write(chunk));
  let parsed = null;
  try {
    parsed = parseCli(argv, env);
    const deps = { registry, lockStaleMs };
    let report;
    if (parsed.action === 'check' || parsed.action === 'status') {
      report = preflightApply(parsed, deps).report;
    } else if (parsed.action === 'apply') {
      report = runApply(parsed, deps);
    } else if (parsed.action === 'ensure') {
      report = runEnsure(parsed, { ...deps, runNodeCheck: options.runNodeCheck ?? defaultRunNodeCheck });
    } else {
      report = runRollback(parsed, deps);
    }
    emitReport(report, parsed, stdout);
    return report.code;
  } catch (error) {
    const patchError = asPatchError(error, EXIT.IO_ERROR);
    const details = patchError.details && typeof patchError.details === 'object' ? patchError.details : {};
    const payload = {
      ...details,
      ok: false,
      action: parsed?.action ?? null,
      result: 'error',
      code: patchError.code,
      error: patchError.message,
      message: patchError.message,
    };
    if (parsed?.json ?? argv.includes('--json')) stdout(JSON.stringify(payload, null, 2) + '\n');
    else stderr(`error: ${patchError.message}\n`);
    return patchError.code;
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath && samePath(invokedPath, fileURLToPath(import.meta.url))) {
  runCli(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      process.stderr.write(`error: ${error?.message ?? String(error)}\n`);
      process.exitCode = EXIT.IO_ERROR;
    });
}
