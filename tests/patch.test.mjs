import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  runCli,
  sha256,
  buildPatchedSource,
  buildAdaptivePatchedSource,
  inspectSourceAnchors,
  readStepCodeVersion,
  DEFAULT_TARGETS,
  EXIT,
  MARKER,
  INSERT_ANCHOR,
  INSERT_CLASS_ANCHOR,
  CALL_ANCHOR,
  CALL_REPLACEMENT,
  CALL_ANCHOR_PATTERN_SOURCE,
  PATCH_ID,
} from '../stepcode-hook-patch.mjs';

const TARGET_REL = 'resources/server/node_modules/@step-harness/web/dist/server.js';

const FIXTURE_SOURCE = `import fs3 from "node:fs/promises";
import path7 from "node:path";
import { existsSync as existsSync25 } from "node:fs";
async function listInstalledStepPlugins(){return globalThis.__stepcodeFixture?.installed??{plugins:[]}}
async function readStepPluginManifest(pluginDir){return globalThis.__stepcodeFixture?.manifests?.[pluginDir]??{errors:[]}}
function isPathContained(root,candidate){let relative=path7.relative(path7.resolve(root),path7.resolve(candidate));return relative===""?!0:relative!==".."&&!relative.startsWith(".."+path7.sep)&&!path7.isAbsolute(relative)}
var DefaultResourceLoader=class{
  constructor(){this.noExtensions=false;this.mergePaths=(left,right)=>[...left,...right]}
  async loadCurrentExtensionSet(){
    let cliEnabledExtensions=globalThis.__stepcodeFixture?.cli??[];
    let enabledExtensions=globalThis.__stepcodeFixture?.enabled??[];
    let extensionPaths=this.noExtensions?cliEnabledExtensions:this.mergePaths(cliEnabledExtensions,enabledExtensions);
    return extensionPaths;
  }
  async loadCurrentExtensionSetAgain(){
    let cliEnabledExtensions=globalThis.__stepcodeFixture?.cli??[];
    let enabledExtensions=globalThis.__stepcodeFixture?.enabled??[];
    let extensionPaths=this.noExtensions?cliEnabledExtensions:this.mergePaths(cliEnabledExtensions,enabledExtensions);
    return extensionPaths;
  }
};
export { DefaultResourceLoader };
`;

function makeTempDir(t, prefix = 'stepcode-hook-patch-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function buildAsar(version) {
  const pkgBuffer = Buffer.from(JSON.stringify({ name: 'stepcode-desktop', version }), 'utf8');
  const header = { files: { 'package.json': { size: pkgBuffer.length, offset: '0' } } };
  let jsonText = JSON.stringify(header);
  if (Buffer.byteLength(jsonText, 'utf8') % 4 === 0) jsonText += ' ';
  const jsonBuffer = Buffer.from(jsonText, 'utf8');
  assert.notEqual(jsonBuffer.length % 4, 0, 'test asar header must exercise 4-byte alignment');
  const paddedLength = (jsonBuffer.length + 3) & ~3;
  const headerSize = 8 + paddedLength;
  const headerPickle = Buffer.alloc(headerSize);
  headerPickle.writeUInt32LE(4 + paddedLength, 0);
  headerPickle.writeUInt32LE(jsonBuffer.length, 4);
  jsonBuffer.copy(headerPickle, 8);
  const prefix = Buffer.alloc(8);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(headerSize, 4);
  return Buffer.concat([prefix, headerPickle, pkgBuffer]);
}

function createFixture(t, { version = '1.1.2', registryVersion = version, source = FIXTURE_SOURCE, useAsar = false } = {}) {
  const root = makeTempDir(t);
  const installDir = path.join(root, 'StepCode');
  const stateDir = path.join(root, 'state');
  const targetPath = path.join(installDir, ...TARGET_REL.split('/'));
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, source, 'utf8');
  if (useAsar) {
    fs.mkdirSync(path.join(installDir, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(installDir, 'resources', 'app.asar'), buildAsar(version));
  } else {
    const appDir = path.join(installDir, 'resources', 'app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'stepcode-desktop', version }, null, 2));
  }
  const registry = {
    [registryVersion]: {
      targetRelativePath: TARGET_REL,
      sourceSha256: sha256(Buffer.from(source, 'utf8')),
    },
  };
  return { root, installDir, stateDir, targetPath, source, version, registry };
}

async function invoke(fixture, action, extraArgs = [], options = {}) {
  let stdout = '';
  let stderr = '';
  const argv = [action, '--install-dir', fixture.installDir, '--state-dir', fixture.stateDir, '--json', ...extraArgs];
  const code = await runCli(argv, {
    registry: fixture.registry,
    ...options,
    stdout: (chunk) => { stdout += chunk; },
    stderr: (chunk) => { stderr += chunk; },
  });
  let json = null;
  if (stdout.trim()) json = JSON.parse(stdout);
  return { code, stdout, stderr, json };
}

function stateAndBackupPaths(fixture) {
  const sourceHash = sha256(Buffer.from(fixture.source, 'utf8'));
  return {
    statePath: path.join(fixture.stateDir, 'state.json'),
    lockPath: path.join(fixture.stateDir, 'patch.lock'),
    backupPath: path.join(fixture.stateDir, `server.js.${fixture.version}.${sourceHash}.bak`),
  };
}

test('target registry pins StepCode 1.1.2 server.js', () => {
  assert.equal(DEFAULT_TARGETS['1.1.2'].targetRelativePath, TARGET_REL);
  assert.equal(DEFAULT_TARGETS['1.1.2'].sourceSha256, 'db0401f1f0d463ce02afd6dba1e89f7820720bd1e86d72778f29f7cdd9328752');
});

test('apply patches both hook sites, writes verified backup and state, and check recognizes it', async (t) => {
  assert.deepEqual(inspectSourceAnchors(FIXTURE_SOURCE), {
    marker: 0, insertAnchor: 1, callAnchor: 2, callReplacement: 0, helper: 0,
  });
  const fixture = createFixture(t);
  const originalBytes = fs.readFileSync(fixture.targetPath);
  const sourceHash = sha256(originalBytes);
  const { statePath, backupPath, lockPath } = stateAndBackupPaths(fixture);

  const result = await invoke(fixture, 'apply');
  assert.equal(result.code, EXIT.OK);
  assert.equal(result.stderr, '');
  assert.equal(result.json.ok, true);
  assert.equal(result.json.result, 'applied');
  assert.equal(result.json.applied, true);
  assert.equal(result.json.stepcodeVersion, '1.1.2');
  assert.equal(result.json.sourceSha256, sourceHash);
  assert.equal(result.json.targetSha256, sourceHash);
  assert.notEqual(result.json.patchedSha256, sourceHash);

  const patchedText = fs.readFileSync(fixture.targetPath, 'utf8');
  assert.equal(patchedText, buildPatchedSource(FIXTURE_SOURCE));
  assert.deepEqual(inspectSourceAnchors(patchedText), {
    marker: 1, insertAnchor: 1, callAnchor: 0, callReplacement: 2, helper: 1,
  });
  assert.ok(patchedText.indexOf(MARKER) < patchedText.indexOf(INSERT_ANCHOR));
  assert.ok(patchedText.includes(`async function __stepcodePluginHookPaths(basePaths)`));
  assert.equal(sha256(Buffer.from(patchedText, 'utf8')), result.json.patchedSha256);

  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.deepEqual(Object.keys(state).sort(), [
    'appliedAt', 'backupPath', 'patchId', 'patchedSha256', 'sourceSha256', 'stepcodeVersion', 'targetPath',
  ].sort());
  assert.equal(state.patchId, PATCH_ID);
  assert.equal(state.stepcodeVersion, '1.1.2');
  assert.equal(state.targetPath, fixture.targetPath);
  assert.equal(state.sourceSha256, sourceHash);
  assert.equal(state.patchedSha256, result.json.patchedSha256);
  assert.equal(state.backupPath, backupPath);
  assert.ok(!Number.isNaN(Date.parse(state.appliedAt)));

  assert.deepEqual(fs.readFileSync(backupPath), originalBytes);
  assert.deepEqual(fs.readdirSync(fixture.stateDir).sort(), ['state.json', path.basename(backupPath)].sort());
  assert.equal(fs.existsSync(lockPath), false);

  const check = await invoke(fixture, 'check');
  assert.equal(check.code, EXIT.OK);
  assert.equal(check.json.result, 'already-applied');
  assert.equal(check.json.applied, true);
});

test('apply is idempotent when target, state, and backup already match', async (t) => {
  const fixture = createFixture(t);
  const { statePath, backupPath } = stateAndBackupPaths(fixture);
  const first = await invoke(fixture, 'apply');
  assert.equal(first.code, EXIT.OK);
  const targetBefore = fs.readFileSync(fixture.targetPath);
  const stateBefore = fs.readFileSync(statePath);
  const backupBefore = fs.readFileSync(backupPath);

  const second = await invoke(fixture, 'apply');
  assert.equal(second.code, EXIT.OK);
  assert.equal(second.json.result, 'already-applied');
  assert.equal(second.json.ok, true);
  assert.equal(second.json.applied, true);
  assert.deepEqual(fs.readFileSync(fixture.targetPath), targetBefore);
  assert.deepEqual(fs.readFileSync(statePath), stateBefore);
  assert.deepEqual(fs.readFileSync(backupPath), backupBefore);
});

test('rollback restores original, verifies source hash, updates state, and allows re-apply', async (t) => {
  const fixture = createFixture(t);
  const originalBytes = fs.readFileSync(fixture.targetPath);
  const { statePath, backupPath, lockPath } = stateAndBackupPaths(fixture);
  const applied = await invoke(fixture, 'apply');
  assert.equal(applied.code, EXIT.OK);

  const rollback = await invoke(fixture, 'rollback');
  assert.equal(rollback.code, EXIT.OK);
  assert.equal(rollback.json.ok, true);
  assert.equal(rollback.json.result, 'rolled-back');
  assert.equal(rollback.json.applied, false);
  assert.deepEqual(fs.readFileSync(fixture.targetPath), originalBytes);
  assert.deepEqual(fs.readFileSync(backupPath), originalBytes);
  assert.equal(fs.existsSync(lockPath), false);

  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.equal(state.patchedSha256, null);
  assert.equal(state.appliedAt, null);
  assert.equal(state.patchId, PATCH_ID);
  assert.equal(state.sourceSha256, sha256(originalBytes));
  assert.equal(state.backupPath, backupPath);

  const check = await invoke(fixture, 'check');
  assert.equal(check.code, EXIT.OK);
  assert.equal(check.json.result, 'ready-to-apply');
  assert.equal(check.json.applied, false);

  const secondRollback = await invoke(fixture, 'rollback');
  assert.equal(secondRollback.code, EXIT.ROLLBACK_REFUSED);
  assert.equal(secondRollback.json.code, EXIT.ROLLBACK_REFUSED);

  const reapplied = await invoke(fixture, 'apply');
  assert.equal(reapplied.code, EXIT.OK);
  assert.equal(reapplied.json.result, 'applied');
  assert.notEqual(reapplied.json.state.appliedAt, null);
  assert.equal(reapplied.json.state.patchedSha256, reapplied.json.patchedSha256);
});

test('unsupported StepCode version exits 2 before writing anything', async (t) => {
  const fixture = createFixture(t, { version: '1.1.3', registryVersion: '1.1.2' });
  const original = fs.readFileSync(fixture.targetPath);
  for (const action of ['status', 'check', 'apply', 'rollback']) {
    const result = await invoke(fixture, action);
    assert.equal(result.code, EXIT.UNSUPPORTED_VERSION, `${action} exit code`);
    assert.equal(result.json.ok, false);
    assert.equal(result.json.code, EXIT.UNSUPPORTED_VERSION);
    assert.equal(result.json.stepcodeVersion, null);
  }
  assert.deepEqual(fs.readFileSync(fixture.targetPath), original);
  assert.equal(fs.existsSync(fixture.stateDir), false);
});

test('target hash mismatch exits 3 before writing anything', async (t) => {
  const fixture = createFixture(t);
  fixture.registry['1.1.2'].sourceSha256 = sha256(Buffer.from('different-build', 'utf8'));
  const original = fs.readFileSync(fixture.targetPath);
  for (const action of ['check', 'apply']) {
    const result = await invoke(fixture, action);
    assert.equal(result.code, EXIT.HASH_MISMATCH, `${action} exit code`);
    assert.equal(result.json.ok, false);
    assert.equal(result.json.code, EXIT.HASH_MISMATCH);
    assert.equal(result.json.targetSha256, sha256(original));
  }
  assert.deepEqual(fs.readFileSync(fixture.targetPath), original);
  assert.equal(fs.existsSync(fixture.stateDir), false);
});

test('missing or duplicate anchors and marker conflicts exit 4 before writing', async (t) => {
  const variants = [
    ['missing call anchor', FIXTURE_SOURCE.replace(CALL_ANCHOR, 'extensionPaths=cliEnabledExtensions')],
    ['duplicate call anchor', FIXTURE_SOURCE.replace(CALL_ANCHOR, `${CALL_ANCHOR};${CALL_ANCHOR}`)],
    ['missing insertion anchor', FIXTURE_SOURCE.replace(INSERT_ANCHOR, 'var OtherResourceLoader=class')],
    ['marker already present', FIXTURE_SOURCE.replace(INSERT_ANCHOR, `${MARKER}\n${INSERT_ANCHOR}`)],
  ];
  for (const [name, source] of variants) {
    const fixture = createFixture(t, { source });
    const original = fs.readFileSync(fixture.targetPath);
    for (const action of ['check', 'apply']) {
      const result = await invoke(fixture, action);
      assert.equal(result.code, EXIT.ANCHOR_CONFLICT, `${name}: ${action} exit code`);
      assert.equal(result.json.ok, false);
      assert.equal(result.json.code, EXIT.ANCHOR_CONFLICT);
    }
    assert.deepEqual(fs.readFileSync(fixture.targetPath), original, `${name}: target unchanged`);
    assert.equal(fs.existsSync(fixture.stateDir), false, `${name}: state dir untouched`);
  }
});

test('rollback refuses with exit 6 after target modification', async (t) => {
  const fixture = createFixture(t);
  const { statePath, backupPath, lockPath } = stateAndBackupPaths(fixture);
  const applied = await invoke(fixture, 'apply');
  assert.equal(applied.code, EXIT.OK);
  const modified = Buffer.concat([fs.readFileSync(fixture.targetPath), Buffer.from('\n// user drift\n', 'utf8')]);
  fs.writeFileSync(fixture.targetPath, modified);
  const stateBefore = fs.readFileSync(statePath);
  const backupBefore = fs.readFileSync(backupPath);

  const rollback = await invoke(fixture, 'rollback');
  assert.equal(rollback.code, EXIT.ROLLBACK_REFUSED);
  assert.equal(rollback.json.ok, false);
  assert.equal(rollback.json.code, EXIT.ROLLBACK_REFUSED);
  assert.deepEqual(fs.readFileSync(fixture.targetPath), modified);
  assert.deepEqual(fs.readFileSync(statePath), stateBefore);
  assert.deepEqual(fs.readFileSync(backupPath), backupBefore);
  assert.equal(fs.existsSync(lockPath), false);

  const check = await invoke(fixture, 'check');
  assert.equal(check.code, EXIT.HASH_MISMATCH);
  const apply = await invoke(fixture, 'apply');
  assert.equal(apply.code, EXIT.HASH_MISMATCH);
});

test('stale lock is cleared on apply while active lock fails fast with exit 5', async (t) => {
  const staleFixture = createFixture(t);
  const { statePath, lockPath } = stateAndBackupPaths(staleFixture);
  fs.mkdirSync(staleFixture.stateDir, { recursive: true });
  fs.writeFileSync(lockPath, JSON.stringify({
    pid: process.pid,
    createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    token: 'stale-token',
  }));
  const applied = await invoke(staleFixture, 'apply');
  assert.equal(applied.code, EXIT.OK);
  assert.equal(applied.json.result, 'applied');
  assert.equal(applied.json.lock.active, true);
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(fs.existsSync(statePath), true);

  const dryFixture = createFixture(t);
  const dryPaths = stateAndBackupPaths(dryFixture);
  fs.mkdirSync(dryFixture.stateDir, { recursive: true });
  fs.writeFileSync(dryPaths.lockPath, JSON.stringify({
    pid: process.pid,
    createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    token: 'stale-token',
  }));
  const dry = await invoke(dryFixture, 'apply', ['--dry-run']);
  assert.equal(dry.code, EXIT.OK);
  assert.equal(dry.json.result, 'would-apply');
  assert.equal(dry.json.lock.stale, true);
  assert.equal(fs.existsSync(dryPaths.lockPath), true);
  assert.equal(fs.existsSync(dryPaths.statePath), false);

  const activeFixture = createFixture(t);
  const activePaths = stateAndBackupPaths(activeFixture);
  fs.mkdirSync(activeFixture.stateDir, { recursive: true });
  const activeRaw = JSON.stringify({
    pid: process.pid,
    createdAt: new Date().toISOString(),
    token: 'active-token',
  }) + '\n';
  fs.writeFileSync(activePaths.lockPath, activeRaw);
  const blocked = await invoke(activeFixture, 'apply');
  assert.equal(blocked.code, EXIT.BACKUP_STATE_ERROR);
  assert.equal(blocked.json.ok, false);
  assert.equal(blocked.json.code, EXIT.BACKUP_STATE_ERROR);
  assert.equal(blocked.json.lock.active, true);
  assert.equal(fs.readFileSync(activePaths.lockPath, 'utf8'), activeRaw);
  assert.equal(fs.readFileSync(activeFixture.targetPath, 'utf8'), FIXTURE_SOURCE);
  assert.equal(fs.existsSync(activePaths.statePath), false);
});

test('apply --dry-run reports planned patch without touching target or state dir', async (t) => {
  const fixture = createFixture(t);
  const { statePath, backupPath, lockPath } = stateAndBackupPaths(fixture);
  const dry = await invoke(fixture, 'apply', ['--dry-run']);
  assert.equal(dry.code, EXIT.OK);
  assert.equal(dry.json.ok, true);
  assert.equal(dry.json.dryRun, true);
  assert.equal(dry.json.result, 'would-apply');
  assert.equal(dry.json.applied, false);
  assert.notEqual(dry.json.patchedSha256, null);
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), FIXTURE_SOURCE);
  assert.equal(fs.existsSync(fixture.stateDir), false);
  assert.equal(fs.existsSync(statePath), false);
  assert.equal(fs.existsSync(backupPath), false);
  assert.equal(fs.existsSync(lockPath), false);

  const applied = await invoke(fixture, 'apply');
  assert.equal(applied.code, EXIT.OK);
  assert.equal(applied.json.result, 'applied');
  const dryAfter = await invoke(fixture, 'apply', ['--dry-run']);
  assert.equal(dryAfter.code, EXIT.OK);
  assert.equal(dryAfter.json.dryRun, true);
  assert.equal(dryAfter.json.result, 'already-applied');
});

test('simulated app update makes existing patch state stale and fails safely', async (t) => {
  const versionFixture = createFixture(t);
  const applied = await invoke(versionFixture, 'apply');
  assert.equal(applied.code, EXIT.OK);
  const versionPaths = stateAndBackupPaths(versionFixture);
  const patchedBytes = fs.readFileSync(versionFixture.targetPath);
  fs.writeFileSync(
    path.join(versionFixture.installDir, 'resources', 'app', 'package.json'),
    JSON.stringify({ name: 'stepcode-desktop', version: '1.1.3' }, null, 2),
  );
  for (const action of ['check', 'apply', 'rollback']) {
    const result = await invoke(versionFixture, action);
    assert.equal(result.code, EXIT.UNSUPPORTED_VERSION, `${action} after version update`);
  }
  assert.deepEqual(fs.readFileSync(versionFixture.targetPath), patchedBytes);
  assert.equal(fs.existsSync(versionPaths.statePath), true);

  const serverFixture = createFixture(t);
  const serverApplied = await invoke(serverFixture, 'apply');
  assert.equal(serverApplied.code, EXIT.OK);
  const serverPaths = stateAndBackupPaths(serverFixture);
  const updatedSource = `${FIXTURE_SOURCE}\n// simulated server update\n`;
  fs.writeFileSync(serverFixture.targetPath, updatedSource, 'utf8');
  const stateBefore = fs.readFileSync(serverPaths.statePath);
  const backupBefore = fs.readFileSync(serverPaths.backupPath);
  const check = await invoke(serverFixture, 'check');
  assert.equal(check.code, EXIT.HASH_MISMATCH);
  const apply = await invoke(serverFixture, 'apply');
  assert.equal(apply.code, EXIT.HASH_MISMATCH);
  const rollback = await invoke(serverFixture, 'rollback');
  assert.equal(rollback.code, EXIT.ROLLBACK_REFUSED);
  assert.equal(fs.readFileSync(serverFixture.targetPath, 'utf8'), updatedSource);
  assert.deepEqual(fs.readFileSync(serverPaths.statePath), stateBefore);
  assert.deepEqual(fs.readFileSync(serverPaths.backupPath), backupBefore);

  const revertedFixture = createFixture(t);
  assert.equal((await invoke(revertedFixture, 'apply')).code, EXIT.OK);
  fs.writeFileSync(revertedFixture.targetPath, FIXTURE_SOURCE, 'utf8');
  const revertedCheck = await invoke(revertedFixture, 'check');
  assert.equal(revertedCheck.code, EXIT.BACKUP_STATE_ERROR);
  const revertedApply = await invoke(revertedFixture, 'apply');
  assert.equal(revertedApply.code, EXIT.BACKUP_STATE_ERROR);
  const revertedRollback = await invoke(revertedFixture, 'rollback');
  assert.equal(revertedRollback.code, EXIT.ROLLBACK_REFUSED);
});

test('corrupt state or backup exits 5 and leaves the target unchanged', async (t) => {
  const backupFixture = createFixture(t);
  const backupPaths = stateAndBackupPaths(backupFixture);
  assert.equal((await invoke(backupFixture, 'apply')).code, EXIT.OK);
  const patchedBytes = fs.readFileSync(backupFixture.targetPath);
  fs.writeFileSync(backupPaths.backupPath, 'corrupted backup', 'utf8');
  for (const action of ['check', 'apply', 'rollback']) {
    const result = await invoke(backupFixture, action);
    assert.equal(result.code, EXIT.BACKUP_STATE_ERROR, `${action} with corrupt backup`);
    assert.equal(result.json.code, EXIT.BACKUP_STATE_ERROR);
  }
  assert.deepEqual(fs.readFileSync(backupFixture.targetPath), patchedBytes);

  const stateFixture = createFixture(t);
  const statePaths = stateAndBackupPaths(stateFixture);
  assert.equal((await invoke(stateFixture, 'apply')).code, EXIT.OK);
  const statePatchedBytes = fs.readFileSync(stateFixture.targetPath);
  fs.writeFileSync(statePaths.statePath, '{not json', 'utf8');
  for (const action of ['check', 'apply', 'rollback']) {
    const result = await invoke(stateFixture, action);
    assert.equal(result.code, EXIT.BACKUP_STATE_ERROR, `${action} with corrupt state`);
    assert.equal(result.json.code, EXIT.BACKUP_STATE_ERROR);
  }
  assert.deepEqual(fs.readFileSync(stateFixture.targetPath), statePatchedBytes);
});

test('asar version parsing accounts for 4-byte header alignment', async (t) => {
  const fixture = createFixture(t, { version: '1.1.2', useAsar: true });
  const asarPath = path.join(fixture.installDir, 'resources', 'app.asar');
  const asar = fs.readFileSync(asarPath);
  assert.notEqual(asar.readUInt32LE(12) % 4, 0);
  assert.equal(readStepCodeVersion(fixture.installDir), '1.1.2');
  const check = await invoke(fixture, 'check');
  assert.equal(check.code, EXIT.OK);
  assert.equal(check.json.stepcodeVersion, '1.1.2');
  assert.equal(check.json.result, 'ready-to-apply');
});

test('app package.json with UTF-8 BOM is accepted', async (t) => {
  const fixture = createFixture(t);
  const packagePath = path.join(fixture.installDir, 'resources', 'app', 'package.json');
  const packageJson = fs.readFileSync(packagePath, 'utf8');
  fs.writeFileSync(packagePath, `\uFEFF${packageJson}`, 'utf8');
  const check = await invoke(fixture, 'check');
  assert.equal(check.code, EXIT.OK);
  assert.equal(check.json.stepcodeVersion, '1.1.2');
});

test('patched fixture helper appends valid enabled plugin entries and warns without throwing', async (t) => {
  const fixture = createFixture(t);
  const applied = await invoke(fixture, 'apply');
  assert.equal(applied.code, EXIT.OK);
  const patchedText = fs.readFileSync(fixture.targetPath, 'utf8');

  const pluginsRoot = makeTempDir(t, 'stepcode-plugins-');
  const goodDir = path.join(pluginsRoot, 'good');
  const disabledDir = path.join(pluginsRoot, 'disabled');
  const escapeDir = path.join(pluginsRoot, 'escape');
  const missingDir = path.join(pluginsRoot, 'missing');
  const brokenDir = path.join(pluginsRoot, 'broken');
  const noEntryDir = path.join(pluginsRoot, 'noentry');
  for (const dir of [goodDir, disabledDir, escapeDir, missingDir, brokenDir, noEntryDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(goodDir, 'index.js'), 'export default {};\n');
  fs.writeFileSync(path.join(disabledDir, 'index.js'), 'export default {};\n');
  fs.writeFileSync(path.join(pluginsRoot, 'outside.js'), 'export default {};\n');
  const goodEntry = path.join(goodDir, 'index.js');

  globalThis.__stepcodeFixture = {
    installed: {
      plugins: [
        { id: 'good', enabled: true, rootPath: goodDir },
        { id: 'disabled', enabled: false, rootPath: disabledDir },
        { id: 'escape', enabled: true, rootPath: escapeDir },
        { id: 'missing', enabled: true, rootPath: missingDir },
        { id: 'broken', enabled: true, rootPath: brokenDir },
        { id: 'noentry', enabled: true, rootPath: noEntryDir },
      ],
    },
    manifests: {
      [goodDir]: { manifest: { id: 'good', entry: 'index.js' }, errors: [] },
      [disabledDir]: { manifest: { id: 'disabled', entry: 'index.js' }, errors: [] },
      [escapeDir]: { manifest: { id: 'escape', entry: '../outside.js' }, errors: [] },
      [missingDir]: { manifest: { id: 'missing', entry: 'missing.js' }, errors: [] },
      [brokenDir]: { errors: ['broken manifest'] },
      [noEntryDir]: { manifest: { id: 'noentry' }, errors: [] },
    },
    cli: ['/cli/ext.js'],
    enabled: ['/enabled/ext.js'],
  };

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.join(' ')); };
  try {
    const moduleUrl = 'data:text/javascript;base64,'
      + Buffer.from(patchedText, 'utf8').toString('base64')
      + `#run=${Date.now()}`;
    const mod = await import(moduleUrl);
    const loader = new mod.DefaultResourceLoader();
    assert.deepEqual(await loader.loadCurrentExtensionSet(), ['/cli/ext.js', '/enabled/ext.js', goodEntry]);
    assert.equal(warnings.length, 3);
    const firstWarnings = [...warnings];
    warnings.length = 0;
    assert.deepEqual(await loader.loadCurrentExtensionSetAgain(), ['/cli/ext.js', '/enabled/ext.js', goodEntry]);
    assert.equal(warnings.length, 3);
    warnings.length = 0;
    loader.noExtensions = true;
    assert.deepEqual(await loader.loadCurrentExtensionSet(), ['/cli/ext.js', goodEntry]);
    assert.equal(warnings.length, 3);
    assert.ok(firstWarnings.some((line) => line.includes('escapes plugin root')));
    assert.ok(firstWarnings.some((line) => line.includes('does not exist')));
    assert.ok(firstWarnings.some((line) => line.includes('manifest error')));
    assert.ok(firstWarnings.every((line) => line.startsWith('[stepcode-hook-patch]')));
  } finally {
    console.warn = originalWarn;
    delete globalThis.__stepcodeFixture;
  }
});

test('default state directory uses USERPROFILE/.stepcode/patch-backups/stepcode-hooks', async (t) => {
  const fixture = createFixture(t);
  const fakeHome = makeTempDir(t, 'stepcode-home-');
  let stdout = '';
  let stderr = '';
  const code = await runCli(['apply', '--install-dir', fixture.installDir, '--json'], {
    registry: fixture.registry,
    env: { USERPROFILE: fakeHome },
    stdout: (chunk) => { stdout += chunk; },
    stderr: (chunk) => { stderr += chunk; },
  });
  assert.equal(code, EXIT.OK);
  assert.equal(stderr, '');
  const json = JSON.parse(stdout);
  const expectedStateDir = path.join(fakeHome, '.stepcode', 'patch-backups', 'stepcode-hooks');
  assert.equal(json.stateDir, expectedStateDir);
  assert.equal(fs.existsSync(path.join(expectedStateDir, 'state.json')), true);
  assert.equal(fs.existsSync(path.join(expectedStateDir, `server.js.1.1.2.${sha256(FIXTURE_SOURCE)}.bak`)), true);
});

test('CLI rejects --force and missing required --install-dir', async (t) => {
  const fixture = createFixture(t);
  const forced = await invoke(fixture, 'apply', ['--force']);
  assert.equal(forced.code, EXIT.IO_ERROR);
  assert.equal(forced.json.ok, false);
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), FIXTURE_SOURCE);
  assert.equal(fs.existsSync(fixture.stateDir), false);

  let stdout = '';
  let stderr = '';
  const code = await runCli(['check'], {
    registry: fixture.registry,
    stdout: (chunk) => { stdout += chunk; },
    stderr: (chunk) => { stderr += chunk; },
  });
  assert.equal(code, EXIT.IO_ERROR);
  assert.equal(stdout, '');
  assert.match(stderr, /--install-dir/);
});

function upgradeReportPath(fixture) {
  return path.join(fixture.stateDir, 'upgrade-report.json');
}

function discoveredTargetsPath(fixture) {
  return path.join(fixture.stateDir, 'discovered-targets.json');
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

test('ensure applies a known registered target and writes an upgrade report', async (t) => {
  const fixture = createFixture(t);
  const sourceHash = sha256(Buffer.from(FIXTURE_SOURCE, 'utf8'));
  const result = await invoke(fixture, 'ensure');
  assert.equal(result.code, EXIT.OK);
  assert.equal(result.json.ok, true);
  assert.equal(result.json.result, 'applied');
  assert.equal(result.json.applied, true);
  assert.equal(result.json.stepcodeVersion, '1.1.2');
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), buildPatchedSource(FIXTURE_SOURCE));
  assert.equal(fs.existsSync(path.join(fixture.stateDir, 'state.json')), true);
  assert.equal(fs.existsSync(discoveredTargetsPath(fixture)), false);

  const report = readJson(upgradeReportPath(fixture));
  assert.equal(report.action, 'ensure');
  assert.equal(report.status, 'applied');
  assert.equal(report.applied, true);
  assert.equal(report.error, null);
  assert.equal(report.patchId, PATCH_ID);
  assert.equal(report.stepcodeVersion, '1.1.2');
  assert.equal(report.targetPath, fixture.targetPath);
  assert.equal(report.targetSha256, sourceHash);
  assert.ok(!Number.isNaN(Date.parse(report.timestamp)));
  assert.equal(report.discovery.mode, 'registry');
  assert.equal(report.discovery.insertAnchor, INSERT_ANCHOR);
  assert.equal(report.discovery.callAnchorCount, 2);
  assert.equal(report.validation.ran, true);
  assert.equal(report.validation.ok, true);
});

test('ensure already-applied is a no-op and writes an already-applied report', async (t) => {
  const fixture = createFixture(t);
  const first = await invoke(fixture, 'ensure');
  assert.equal(first.code, EXIT.OK);
  assert.equal(first.json.result, 'applied');
  const statePath = path.join(fixture.stateDir, 'state.json');
  const targetBefore = fs.readFileSync(fixture.targetPath);
  const stateBefore = fs.readFileSync(statePath);
  const reportBefore = readJson(upgradeReportPath(fixture));
  assert.equal(reportBefore.status, 'applied');

  const second = await invoke(fixture, 'ensure');
  assert.equal(second.code, EXIT.OK);
  assert.equal(second.json.ok, true);
  assert.equal(second.json.result, 'already-applied');
  assert.equal(second.json.applied, true);
  assert.deepEqual(fs.readFileSync(fixture.targetPath), targetBefore);
  assert.deepEqual(fs.readFileSync(statePath), stateBefore);

  const report = readJson(upgradeReportPath(fixture));
  assert.equal(report.status, 'already-applied');
  assert.equal(report.applied, true);
  assert.equal(report.error, null);
  assert.equal(report.discovery.mode, 'already-applied');
  assert.equal(report.discovery.insertAnchor, INSERT_ANCHOR);
  assert.equal(report.validation.ran, false);
  assert.equal(report.validation.ok, true);
});

test('ensure known target skips and writes report when node-check validation fails', async (t) => {
  const fixture = createFixture(t);
  const result = await invoke(fixture, 'ensure', [], {
    runNodeCheck: () => ({ ok: false, exitCode: 1, stdout: '', stderr: 'synthetic syntax error', error: null }),
  });
  assert.equal(result.code, EXIT.ENSURE_SAFE_SKIP);
  assert.equal(result.json.ok, false);
  assert.equal(result.json.result, 'skipped');
  assert.equal(result.json.validation.ok, false);
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), FIXTURE_SOURCE);
  const report = readJson(upgradeReportPath(fixture));
  assert.equal(report.status, 'skipped');
  assert.equal(report.validation.ok, false);
});

test('ensure discovers unknown version anchors, validates with temp node --check, applies, and persists metadata', async (t) => {
  const fixture = createFixture(t, { version: '1.2.0', registryVersion: '1.1.2' });
  const sourceHash = sha256(Buffer.from(FIXTURE_SOURCE, 'utf8'));
  const checks = [];
  const runNodeCheck = (filePath) => {
    const text = fs.readFileSync(filePath, 'utf8');
    checks.push({ filePath, dir: path.dirname(filePath), text });
    const result = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8' });
    return { ok: result.status === 0, exitCode: result.status, stdout: result.stdout, stderr: result.stderr, error: null };
  };

  const result = await invoke(fixture, 'ensure', [], { runNodeCheck });
  assert.equal(result.code, EXIT.OK);
  assert.equal(result.json.ok, true);
  assert.equal(result.json.result, 'applied');
  assert.equal(result.json.applied, true);
  assert.equal(result.json.stepcodeVersion, '1.2.0');

  assert.equal(checks.length, 1);
  assert.notEqual(checks[0].filePath, fixture.targetPath);
  assert.equal(path.basename(checks[0].filePath), 'server.js');
  assert.equal(checks[0].text, buildAdaptivePatchedSource(FIXTURE_SOURCE));
  assert.equal(fs.existsSync(checks[0].dir), false);
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), buildAdaptivePatchedSource(FIXTURE_SOURCE));

  const state = readJson(path.join(fixture.stateDir, 'state.json'));
  assert.equal(state.stepcodeVersion, '1.2.0');
  assert.equal(state.sourceSha256, sourceHash);
  assert.equal(state.patchedSha256, sha256(Buffer.from(buildAdaptivePatchedSource(FIXTURE_SOURCE), 'utf8')));

  const discovered = readJson(discoveredTargetsPath(fixture));
  assert.deepEqual(Object.keys(discovered), ['1.2.0']);
  assert.equal(discovered['1.2.0'].targetRelativePath, TARGET_REL);
  assert.equal(discovered['1.2.0'].sourceSha256, sourceHash);
  assert.equal(discovered['1.2.0'].anchors.insertAnchor, INSERT_ANCHOR);
  assert.equal(discovered['1.2.0'].anchors.callAnchorPattern, CALL_ANCHOR_PATTERN_SOURCE);
  assert.equal(discovered['1.2.0'].anchors.callAnchorCount, 2);
  assert.ok(!Number.isNaN(Date.parse(discovered['1.2.0'].discoveredAt)));

  const report = readJson(upgradeReportPath(fixture));
  assert.equal(report.status, 'applied');
  assert.equal(report.applied, true);
  assert.equal(report.error, null);
  assert.equal(report.stepcodeVersion, '1.2.0');
  assert.equal(report.targetPath, fixture.targetPath);
  assert.equal(report.targetSha256, sourceHash);
  assert.equal(report.discovery.mode, 'adaptive');
  assert.equal(report.discovery.insertAnchor, INSERT_ANCHOR);
  assert.equal(report.discovery.callAnchorPattern, CALL_ANCHOR_PATTERN_SOURCE);
  assert.equal(report.discovery.callAnchorCount, 2);
  assert.equal(report.validation.ran, true);
  assert.equal(report.validation.ok, true);
  assert.equal(report.validation.exitCode, 0);
});

test('ensure discovers whitespace-varied call anchors and bare class insertion anchor', async (t) => {
  const variedSource = FIXTURE_SOURCE
    .replace('var DefaultResourceLoader=class', INSERT_CLASS_ANCHOR)
    .replaceAll(CALL_ANCHOR, 'extensionPaths = this.noExtensions ? cliEnabledExtensions : this.mergePaths( cliEnabledExtensions , enabledExtensions )');
  const fixture = createFixture(t, { version: '1.2.1', registryVersion: '1.1.2', source: variedSource });
  const result = await invoke(fixture, 'ensure');
  assert.equal(result.code, EXIT.OK);
  assert.equal(result.json.result, 'applied');
  const patched = fs.readFileSync(fixture.targetPath, 'utf8');
  assert.ok(patched.includes(`${MARKER}\n`));
  assert.ok(patched.indexOf(MARKER) < patched.indexOf(INSERT_CLASS_ANCHOR));
  assert.equal(inspectSourceAnchors(patched).callAnchor, 0);
  assert.equal((patched.match(/extensionPaths=await __stepcodePluginHookPaths\(/g) ?? []).length, 2);
  const report = readJson(upgradeReportPath(fixture));
  assert.equal(report.discovery.mode, 'adaptive');
  assert.equal(report.discovery.insertAnchor, INSERT_CLASS_ANCHOR);
  assert.equal(report.discovery.callAnchorCount, 2);

  const check = await invoke(fixture, 'check');
  assert.equal(check.code, EXIT.OK);
  assert.equal(check.json.result, 'already-applied');
});

test('ensure skips unknown version with missing or duplicate anchors and writes a skip report', async (t) => {
  const variants = [
    ['missing call anchor', FIXTURE_SOURCE.replace(CALL_ANCHOR, 'extensionPaths=cliEnabledExtensions')],
    ['duplicate call anchor', FIXTURE_SOURCE.replace(CALL_ANCHOR, `${CALL_ANCHOR};${CALL_ANCHOR}`)],
    ['missing insertion anchor', FIXTURE_SOURCE.replace(INSERT_ANCHOR, 'var OtherResourceLoader=class')],
    ['duplicate insertion anchor', FIXTURE_SOURCE.replace(INSERT_ANCHOR, `${INSERT_ANCHOR};${INSERT_ANCHOR}`)],
  ];
  for (const [name, source] of variants) {
    const fixture = createFixture(t, { version: '1.2.0', registryVersion: '1.1.2', source });
    const originalBytes = fs.readFileSync(fixture.targetPath);
    const sourceHash = sha256(originalBytes);
    const result = await invoke(fixture, 'ensure');
    assert.equal(result.code, EXIT.ENSURE_SAFE_SKIP, `${name}: exit code`);
    assert.equal(result.json.ok, false, `${name}: ok`);
    assert.equal(result.json.result, 'skipped', `${name}: result`);
    assert.equal(result.json.applied, false, `${name}: applied`);
    assert.match(result.json.error, /anchor/i, `${name}: error`);
    assert.deepEqual(fs.readFileSync(fixture.targetPath), originalBytes, `${name}: target unchanged`);
    assert.equal(fs.existsSync(path.join(fixture.stateDir, 'state.json')), false, `${name}: state not written`);
    assert.equal(fs.existsSync(discoveredTargetsPath(fixture)), false, `${name}: discovered not written`);

    const report = readJson(upgradeReportPath(fixture));
    assert.equal(report.action, 'ensure', `${name}: report action`);
    assert.equal(report.status, 'skipped', `${name}: report status`);
    assert.equal(report.applied, false, `${name}: report applied`);
    assert.equal(report.stepcodeVersion, '1.2.0', `${name}: report version`);
    assert.equal(report.targetPath, fixture.targetPath, `${name}: report targetPath`);
    assert.equal(report.targetSha256, sourceHash, `${name}: report targetSha256`);
    assert.equal(report.patchId, PATCH_ID, `${name}: report patchId`);
    assert.equal(report.discovery.mode, 'adaptive', `${name}: report discovery mode`);
    assert.equal(report.discovery.insertAnchor, null, `${name}: report discovery anchor`);
    assert.equal(report.validation.ran, false, `${name}: report validation ran`);
    assert.match(report.error, /anchor/i, `${name}: report error`);
  }
});

test('ensure skips and writes a skip report when injected node-check validation fails', async (t) => {
  const fixture = createFixture(t, { version: '1.2.0', registryVersion: '1.1.2' });
  const originalBytes = fs.readFileSync(fixture.targetPath);
  const sourceHash = sha256(originalBytes);
  const calls = [];
  const runNodeCheck = (filePath) => {
    calls.push({ filePath, exists: fs.existsSync(filePath), text: fs.readFileSync(filePath, 'utf8') });
    return { ok: false, exitCode: 1, stdout: '', stderr: 'SyntaxError: injected check failure', error: null };
  };

  const result = await invoke(fixture, 'ensure', [], { runNodeCheck });
  assert.equal(result.code, EXIT.ENSURE_SAFE_SKIP);
  assert.equal(result.json.ok, false);
  assert.equal(result.json.result, 'skipped');
  assert.equal(result.json.applied, false);
  assert.match(result.json.error, /validation failed/i);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].exists, true);
  assert.equal(calls[0].text, buildAdaptivePatchedSource(FIXTURE_SOURCE));
  assert.deepEqual(fs.readFileSync(fixture.targetPath), originalBytes);
  assert.equal(fs.existsSync(path.join(fixture.stateDir, 'state.json')), false);
  assert.equal(fs.existsSync(discoveredTargetsPath(fixture)), false);

  const report = readJson(upgradeReportPath(fixture));
  assert.equal(report.status, 'skipped');
  assert.equal(report.applied, false);
  assert.equal(report.stepcodeVersion, '1.2.0');
  assert.equal(report.targetPath, fixture.targetPath);
  assert.equal(report.targetSha256, sourceHash);
  assert.equal(report.patchId, PATCH_ID);
  assert.equal(report.discovery.mode, 'adaptive');
  assert.equal(report.discovery.callAnchorCount, 2);
  assert.equal(report.validation.ran, true);
  assert.equal(report.validation.ok, false);
  assert.equal(report.validation.exitCode, 1);
  assert.match(report.validation.stderr, /injected check failure/);
  assert.match(report.error, /validation failed/i);
});

test('discovered target can be checked, applied, and rolled back without a registry entry', async (t) => {
  const fixture = createFixture(t, { version: '1.2.0', registryVersion: '1.1.2' });
  const originalBytes = fs.readFileSync(fixture.targetPath);
  const ensured = await invoke(fixture, 'ensure');
  assert.equal(ensured.code, EXIT.OK);
  assert.equal(ensured.json.result, 'applied');
  assert.equal(fs.existsSync(discoveredTargetsPath(fixture)), true);

  for (const action of ['status', 'check']) {
    const inspected = await invoke(fixture, action);
    assert.equal(inspected.code, EXIT.OK, `${action} after ensure`);
    assert.equal(inspected.json.result, 'already-applied', `${action} result`);
    assert.equal(inspected.json.applied, true, `${action} applied`);
  }

  const rolledBack = await invoke(fixture, 'rollback');
  assert.equal(rolledBack.code, EXIT.OK);
  assert.equal(rolledBack.json.result, 'rolled-back');
  assert.deepEqual(fs.readFileSync(fixture.targetPath), originalBytes);
  assert.equal(fs.existsSync(discoveredTargetsPath(fixture)), true);

  const checkAfterRollback = await invoke(fixture, 'check');
  assert.equal(checkAfterRollback.code, EXIT.OK);
  assert.equal(checkAfterRollback.json.result, 'ready-to-apply');
  assert.equal(checkAfterRollback.json.applied, false);

  const appliedAgain = await invoke(fixture, 'apply');
  assert.equal(appliedAgain.code, EXIT.OK);
  assert.equal(appliedAgain.json.result, 'applied');
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), buildAdaptivePatchedSource(FIXTURE_SOURCE));

  const finalRollback = await invoke(fixture, 'rollback');
  assert.equal(finalRollback.code, EXIT.OK);
  assert.equal(finalRollback.json.result, 'rolled-back');
  assert.deepEqual(fs.readFileSync(fixture.targetPath), originalBytes);
});

test('ensure upgrades across a StepCode version change while preserving the old backup', async (t) => {
  const fixture = createFixture(t);
  assert.equal((await invoke(fixture, 'apply')).code, EXIT.OK);
  const { backupPath: oldBackupPath } = stateAndBackupPaths(fixture);
  const oldBackupBefore = fs.readFileSync(oldBackupPath);

  const upgradedSource = `${FIXTURE_SOURCE}\n// simulated upgraded StepCode build\n`;
  fs.writeFileSync(
    path.join(fixture.installDir, 'resources', 'app', 'package.json'),
    JSON.stringify({ name: 'stepcode-desktop', version: '1.2.0' }, null, 2),
  );
  fs.writeFileSync(fixture.targetPath, upgradedSource, 'utf8');

  const ensured = await invoke(fixture, 'ensure');
  assert.equal(ensured.code, EXIT.OK);
  assert.equal(ensured.json.result, 'applied');
  assert.equal(ensured.json.stepcodeVersion, '1.2.0');
  assert.equal(fs.existsSync(oldBackupPath), true);
  assert.deepEqual(fs.readFileSync(oldBackupPath), oldBackupBefore);

  const state = readJson(path.join(fixture.stateDir, 'state.json'));
  assert.equal(state.stepcodeVersion, '1.2.0');
  assert.equal(state.sourceSha256, sha256(Buffer.from(upgradedSource, 'utf8')));
  assert.equal(state.backupPath, path.join(fixture.stateDir, `server.js.1.2.0.${state.sourceSha256}.bak`));

  const check = await invoke(fixture, 'check');
  assert.equal(check.code, EXIT.OK);
  assert.equal(check.json.result, 'already-applied');
});
