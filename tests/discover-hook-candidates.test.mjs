import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverCandidateHooks } from "../scripts/foundry-hooks.mjs";

const tmpDirs = [];
const REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test.afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

test("discoverCandidateHooks mines imperatives from history texts", () => {
  const historyTexts = [
    "Always run tests before pushing to main.",
    "Always run tests before pushing changes.",
    "Always run tests before pushing to the remote.",
  ];
  const report = discoverCandidateHooks(
    { bundle_id: "test" },
    { historyTexts, toolTraceSessions: [] },
    { threshold: 2 },
  );

  assert.equal(report.bundle_id, "test");
  const testHook = report.candidates.find((c) => c.event === "PreToolUse" && /test/i.test(c.matcher));
  assert.ok(testHook, "expected a PreToolUse hook candidate for running tests");
  assert.ok(testHook.hits >= 2);
  assert.ok(testHook.evidence.length >= 1);
  assert.deepEqual(Object.keys(testHook.hook_config), ["PreToolUse"]);
});

test("discoverCandidateHooks mines tool-trace adjacencies into PostToolUse candidates", () => {
  const toolTraceSessions = [
    { session_id: "s1", actions: [{ tool: "Edit", status: "success" }, { tool: "Bash", status: "success" }] },
    { session_id: "s2", actions: [{ tool: "Edit", status: "success" }, { tool: "Bash", status: "success" }] },
    { session_id: "s3", actions: [{ tool: "Edit", status: "success" }, { tool: "Bash", status: "success" }] },
  ];
  const report = discoverCandidateHooks(
    { bundle_id: "test" },
    { historyTexts: [], toolTraceSessions },
    { threshold: 2 },
  );

  const edgeHook = report.candidates.find((c) => c.event === "PostToolUse" && c.matcher === "Edit");
  assert.ok(edgeHook, "expected a PostToolUse hook triggered by Edit");
  assert.equal(edgeHook.source, "tool-trace");
  assert.ok(edgeHook.hits >= 3);
});

test("discoverCandidateHooks drops candidates below the threshold", () => {
  const historyTexts = ["After editing markdown files, format them with prettier."];
  const report = discoverCandidateHooks(
    { bundle_id: "test" },
    { historyTexts, toolTraceSessions: [] },
    { threshold: 3 },
  );
  assert.equal(report.candidates.length, 0);
});

test("discover-hook-candidates CLI emits a candidate-hooks.json report end-to-end", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "foundry-hooks-home-"));
  const outFile = path.join(mkdtempSync(path.join(os.tmpdir(), "foundry-hooks-out-")), "candidate-hooks.json");
  tmpDirs.push(home, path.dirname(outFile));
  mkdirSync(path.join(home, ".codex"), { recursive: true });

  writeFileSync(path.join(home, ".codex", "history.jsonl"), [
    JSON.stringify({ text: "Always run tests before pushing to main." }),
    JSON.stringify({ text: "Always run tests before pushing to main." }),
    JSON.stringify({ text: "Always run tests before pushing changes." }),
    JSON.stringify({ text: "After editing markdown files, format them with prettier." }),
    JSON.stringify({ text: "After editing markdown files, format them." }),
    JSON.stringify({ text: "After editing markdown files, format them." }),
    "",
  ].join("\n"));
  writeFileSync(path.join(home, ".codex", "tool-traces.jsonl"), [
    JSON.stringify({
      session_id: "sess-1",
      actions: [
        { tool: "Edit", status: "success" },
        { tool: "Bash", status: "success" },
      ],
    }),
    JSON.stringify({
      session_id: "sess-2",
      actions: [
        { tool: "Edit", status: "success" },
        { tool: "Bash", status: "success" },
      ],
    }),
    JSON.stringify({
      session_id: "sess-3",
      actions: [
        { tool: "Edit", status: "success" },
        { tool: "Bash", status: "success" },
      ],
    }),
    "",
  ].join("\n"));

  const stdout = execFileSync(process.execPath, [
    "scripts/discover-hook-candidates.mjs",
    "--preset", "presets/unbrowse-workflows.json",
    "--out", outFile,
    "--threshold", "2",
  ], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  });

  const result = JSON.parse(stdout);
  const written = JSON.parse(readFileSync(outFile, "utf8"));

  assert.equal(result.bundle_id, "unbrowse-workflows");
  assert.ok(result.candidates.length >= 1);
  assert.deepEqual(written, result);

  const hasPreHook = result.candidates.some((c) => c.event === "PreToolUse");
  const hasToolTraceHook = result.candidates.some((c) => c.source === "tool-trace");
  assert.ok(hasPreHook, "expected at least one PreToolUse candidate from history imperatives");
  assert.ok(hasToolTraceHook, "expected at least one candidate sourced from tool-trace adjacencies");

  for (const candidate of result.candidates) {
    assert.ok(candidate.name);
    assert.ok(candidate.event);
    assert.ok(candidate.hook_config[candidate.event]);
  }
});
