import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/accessibility.reusable.yml');
const EVAL_SCRIPT_PATH = path.join(REPO_ROOT, 'specs/accessibility-enforcement/scripts/a11y-eval.js');

function extractRunAxeScript() {
  const raw = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  const start = raw.indexOf('- name: Run axe-core (UI only)');
  assert.ok(start >= 0, 'Run axe-core (UI only) step must exist');
  const runMatch = raw.slice(start).match(/run:\s*\|\n([\s\S]*?)(?:\n {6}- name:|\n*$)/);
  assert.ok(runMatch, 'Run axe-core (UI only) must have a run block');
  return runMatch[1]
    .split('\n')
    .map((l) => (l.startsWith('          ') ? l.slice(10) : l))
    .join('\n');
}

function createWorkspace({
  urls = ['http://127.0.0.1:4173/'],
  chromeVer = '158.0.8127.37',
  preinstalledDriverVer = '158.0.8127.37',
  puppeteerInstallVer = '158.0.8127',
  axeWritesOutput = true
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a11y-wf-test-'));
  const binDir = path.join(dir, 'bin');
  const govDir = path.join(dir, '.governance/specs/accessibility-enforcement/scripts');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(govDir, { recursive: true });
  fs.copyFileSync(EVAL_SCRIPT_PATH, path.join(govDir, 'a11y-eval.js'));

  fs.writeFileSync(
    path.join(dir, '.a11y.yml'),
    ['ui: true', 'build: "true"', 'preview: "true"', 'urls:', ...urls.map((u) => `  - "${u}"`)].join('\n')
  );

  fs.writeFileSync(path.join(binDir, 'google-chrome'), `#!/usr/bin/env bash\necho "Google Chrome ${chromeVer}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(binDir, 'chromedriver'), `#!/usr/bin/env bash\necho "ChromeDriver ${preinstalledDriverVer}"\n`, { mode: 0o755 });

  const installedDriverPath = path.join(dir, 'installed-chromedriver');
  fs.writeFileSync(installedDriverPath, `#!/usr/bin/env bash\necho "ChromeDriver ${chromeVer}"\n`, { mode: 0o755 });

  const logFile = path.join(dir, 'npx-calls.log');
  fs.writeFileSync(
    path.join(binDir, 'npx'),
    `#!/usr/bin/env bash
set -e
echo "$*" >> "${logFile}"
if [[ "$*" == *"@puppeteer/browsers@2.13.2 install chromedriver@"* ]]; then
  if [[ "$*" == *"chromedriver@${puppeteerInstallVer} "* ]]; then
    echo "${installedDriverPath}"
    exit 0
  fi
  exit 1
fi
if [[ "$*" == *"@axe-core/cli@4.10.1"* ]]; then
  if [[ "${axeWritesOutput ? '1' : '0'}" == "1" ]]; then
    echo '[{"violations":[{"id":"image-alt","impact":"critical"}]}]' > axe-url.json
    exit 0
  fi
  exit 1
fi
exit 1
`,
    { mode: 0o755 }
  );

  return { dir, binDir, installedDriverPath, logFile };
}

function runScript(script, { dir, binDir }) {
  return spawnSync('bash', ['-e', '-c', script], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${binDir}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      CHROMEWEBDRIVER: binDir,
      A11Y_CONFIG_PATH: '.a11y.yml'
    }
  });
}

test('REQ-A3 REQ-A5 REQ-B5: selects preinstalled chromedriver when exact version matches Chrome', () => {
  const ws = createWorkspace({ chromeVer: '158.0.8127.37', preinstalledDriverVer: '158.0.8127.37' });
  const res = runScript(extractRunAxeScript(), ws);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const npxLog = fs.readFileSync(ws.logFile, 'utf8');
  assert.ok(!npxLog.includes('@puppeteer/browsers'));
  assert.ok(npxLog.includes(`--chromedriver-path ${path.join(ws.binDir, 'chromedriver')}`), npxLog);
  const aggregated = JSON.parse(fs.readFileSync(path.join(ws.dir, 'axe.json'), 'utf8'));
  assert.equal(aggregated.length, 1);
  assert.equal(aggregated[0].id, 'image-alt');
});

test('REQ-A5 REQ-B5: falls back to major.minor.build via @puppeteer/browsers when preinstalled driver mismatches', () => {
  const ws = createWorkspace({
    chromeVer: '158.0.8127.37',
    preinstalledDriverVer: '157.0.8103.78',
    puppeteerInstallVer: '158.0.8127'
  });
  const res = runScript(extractRunAxeScript(), ws);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const npxLog = fs.readFileSync(ws.logFile, 'utf8');
  assert.ok(npxLog.includes('chromedriver@158.0.8127.37'));
  assert.ok(npxLog.includes('chromedriver@158.0.8127'));
  assert.ok(npxLog.includes(`--chromedriver-path ${ws.installedDriverPath}`), npxLog);
});

test('REQ-B1 REQ-B5: removes stale axe-url.json and fails closed when axe produces no output', () => {
  const ws = createWorkspace({ urls: ['http://127.0.0.1:4173/broken'], axeWritesOutput: false });
  fs.writeFileSync(path.join(ws.dir, 'axe-url.json'), '[{"violations":[]}]');
  const res = runScript(extractRunAxeScript(), ws);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /::error::axe-core did not produce axe-url\.json for http:\/\/127\.0\.0\.1:4173\/broken/);
  assert.equal(fs.existsSync(path.join(ws.dir, 'axe-url.json')), false);
});
