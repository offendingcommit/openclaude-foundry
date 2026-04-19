import test from "node:test";
import assert from "node:assert/strict";
import {
  deriveHookMatcher,
  extractImperatives,
  fuzzyPhraseMatch,
  lemmatizeText,
  lemmatizeTokens,
  mapTriggerToEvent,
  posTag,
} from "../scripts/foundry-nlp.mjs";

test("lemmatizeText reduces plurals and inflected verbs to base forms", () => {
  const out = lemmatizeText("deploying services and builds investor dashboards");
  assert.match(out, /\bdeploy\b/);
  assert.match(out, /\bservice\b/);
  assert.match(out, /\bbuild\b/);
  assert.match(out, /\bdashboard\b/);
});

test("lemmatizeTokens filters stopwords, short tokens, and dedupes", () => {
  const tokens = lemmatizeTokens("deploys services and deployed the service again", {
    minLength: 4,
    stopwords: new Set(["and", "the", "again"]),
  });
  assert.ok(tokens.includes("deploy"));
  assert.ok(tokens.includes("service"));
  assert.equal(tokens.filter((t) => t === "deploy").length, 1);
  assert.ok(!tokens.includes("and"));
});

test("posTag returns normalized noun and verb lemmas", () => {
  const { nouns, verbs } = posTag("deploy services and build dashboards");
  assert.ok(verbs.some((v) => v.includes("deploy") || v.includes("build")), `verbs: ${JSON.stringify(verbs)}`);
  assert.ok(nouns.some((n) => n.includes("service") || n.includes("dashboard")), `nouns: ${JSON.stringify(nouns)}`);
});

test("fuzzyPhraseMatch matches inflected paraphrases that substring check would miss", () => {
  assert.equal(fuzzyPhraseMatch("the team deployed services last week", "deploy service"), true);
  assert.equal(fuzzyPhraseMatch("we are investigating the bug", "deploy service"), false);
});

test("extractImperatives captures trigger verb and object from a before-clause", () => {
  const imps = extractImperatives("Always run tests before pushing to main.");
  assert.ok(imps.length >= 1);
  const imp = imps[0];
  assert.equal(imp.trigger, "before");
  assert.match(imp.verb, /run/);
});

test("extractImperatives handles after-clause editing context", () => {
  const imps = extractImperatives("After editing markdown files, format them with prettier.");
  assert.ok(imps.length >= 1);
  assert.equal(imps[0].trigger, "after");
});

test("mapTriggerToEvent routes trigger words to Claude Code hook events", () => {
  assert.equal(mapTriggerToEvent("before", "run", "test"), "PreToolUse");
  assert.equal(mapTriggerToEvent("after", "format", "file"), "PostToolUse");
  assert.equal(mapTriggerToEvent("when", "start", "session"), "SessionStart");
  assert.equal(mapTriggerToEvent("when", "stop", "exit"), "Stop");
  assert.equal(mapTriggerToEvent("when", "submit", "prompt"), "UserPromptSubmit");
  assert.equal(mapTriggerToEvent("before", "compact", "context"), "PreCompact");
});

test("deriveHookMatcher recognizes known Claude Code tool names", () => {
  assert.equal(deriveHookMatcher("edit markdown"), "Edit");
  assert.equal(deriveHookMatcher("Bash"), "Bash");
  assert.equal(deriveHookMatcher("WebFetch"), "Webfetch");
  assert.equal(deriveHookMatcher(""), "*");
});
