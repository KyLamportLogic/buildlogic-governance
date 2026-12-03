"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { evaluateDiffHygiene, matchStrayFiles, filesOutsideManifest } = require("../scripts/diff-hygiene.js");

const MANIFEST = ["src/", "specs/accessibility-enforcement/", "package.json"];

test("case (a): clean minimal diff passes", () => {
  const r = evaluateDiffHygiene({
    changedFiles: ["src/app.tsx", "specs/accessibility-enforcement/design.md"],
    manifest: MANIFEST,
    addedDeps: [],
    perFileChangedLines: { "src/app.tsx": 20 },
    lintPassed: true,
  });
  assert.equal(r.passed, true);
  assert.equal(r.blocking.length, 0);
});

test("case (b): stray debug.log blocks", () => {
  const r = evaluateDiffHygiene({
    changedFiles: ["src/app.tsx", "debug.log"],
    manifest: MANIFEST,
    addedDeps: [],
    perFileChangedLines: {},
    lintPassed: true,
  });
  assert.equal(r.passed, false);
  assert.match(r.blocking.join(" "), /stray files/);
});

test("case (c): undeclared new dependency blocks", () => {
  const r = evaluateDiffHygiene({
    changedFiles: ["package.json"],
    manifest: MANIFEST,
    addedDeps: ["left-pad"],
    perFileChangedLines: { "package.json": 3 },
    lintPassed: true,
  });
  assert.equal(r.passed, false);
  assert.match(r.blocking.join(" "), /undeclared new dependencies: left-pad/);
});

test("case (d): file outside declared manifest blocks", () => {
  const r = evaluateDiffHygiene({
    changedFiles: ["src/app.tsx", "unrelated/other.ts"],
    manifest: MANIFEST,
    addedDeps: [],
    perFileChangedLines: {},
    lintPassed: true,
  });
  assert.equal(r.passed, false);
  assert.match(r.blocking.join(" "), /outside declared manifest: unrelated\/other.ts/);
});

test("case (e): large hunk is advisory only, does NOT block", () => {
  const r = evaluateDiffHygiene({
    changedFiles: ["src/app.tsx"],
    manifest: MANIFEST,
    addedDeps: [],
    perFileChangedLines: { "src/app.tsx": 999 },
    lintPassed: true,
  });
  assert.equal(r.passed, true); // not blocked
  assert.match(r.advisory.join(" "), /large change in src\/app.tsx/);
});

test("lint failure blocks (deterministic)", () => {
  const r = evaluateDiffHygiene({
    changedFiles: ["src/app.tsx"],
    manifest: MANIFEST,
    addedDeps: [],
    perFileChangedLines: {},
    lintPassed: false,
  });
  assert.equal(r.passed, false);
  assert.match(r.blocking.join(" "), /lint\/format gate failed/);
});

test("declared dependency does not block", () => {
  const r = evaluateDiffHygiene({
    changedFiles: ["package.json"],
    manifest: ["package.json", "add dep: left-pad for padding"],
    addedDeps: ["left-pad"],
    perFileChangedLines: {},
    lintPassed: true,
  });
  assert.equal(r.passed, true);
});

test("prefix manifest entry covers nested files", () => {
  assert.equal(filesOutsideManifest(["src/a/b/c.ts"], ["src/"]).length, 0);
});

test("node_modules committed is a stray match", () => {
  assert.ok(matchStrayFiles(["node_modules/x/index.js"]).length > 0);
});

test("run-diff-hygiene does not invoke a shell on special filenames", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { execFileSync } = require("node:child_process");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dh-inj-"));
  try {
    const badName = "page$(touch injected).html";
    const marker = path.join(tmp, "injected");
    const script = path.resolve(__dirname, "../scripts/run-diff-hygiene.js");
    execFileSync("git", ["init", "-q"], { cwd: tmp });
    execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: tmp });
    execFileSync("git", ["config", "user.name", "T"], { cwd: tmp });
    fs.writeFileSync(path.join(tmp, "a.txt"), "1\n");
    execFileSync("git", ["add", "a.txt"], { cwd: tmp });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "base"], { cwd: tmp });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: tmp, encoding: "utf8" }).trim();
    fs.writeFileSync(path.join(tmp, badName), "x\n");
    execFileSync("git", ["add", badName], { cwd: tmp });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "head"], { cwd: tmp });
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: tmp, encoding: "utf8" }).trim();
    execFileSync("node", [script, "--changed", badName, "--base", base, "--head", head], {
      cwd: tmp,
      env: { ...process.env, PR_BODY: `## Files touched\n- ${badName}\n` },
    });
    assert.equal(fs.existsSync(marker), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
