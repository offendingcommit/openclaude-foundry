import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  compactSourceText,
  sanitizeEvidenceText,
} from "./foundry-candidates.mjs";
import {
  deriveHookMatcher,
  extractImperatives,
  mapTriggerToEvent,
} from "./foundry-nlp.mjs";

function slugify(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "hook";
}

function buildCommandPlaceholder(entry) {
  const verb = entry.verb ? entry.verb : "run";
  const object = entry.object ? entry.object : entry.matcher;
  return `# candidate: ${verb} ${object} (review before enabling)`;
}

function buildHookConfig(entry) {
  return {
    [entry.event]: [
      {
        matcher: entry.matcher,
        hooks: [
          {
            type: "command",
            command: buildCommandPlaceholder(entry),
          },
        ],
      },
    ],
  };
}

function mergeEntry(map, key, seed, evidence) {
  const entry = map.get(key) ?? { ...seed, hits: 0, evidence: [] };
  entry.hits += 1;
  if (evidence && entry.evidence.length < 6) entry.evidence.push(evidence);
  map.set(key, entry);
}

function mineHistoryHooks(historyTexts, occurrences) {
  for (const rawText of historyTexts) {
    const text = compactSourceText(rawText);
    if (!text) continue;
    const imperatives = extractImperatives(text);
    for (const imp of imperatives) {
      const event = mapTriggerToEvent(imp.trigger, imp.verb, imp.object);
      const matcher = deriveHookMatcher(imp.object || imp.clause);
      const verb = imp.verb || "run";
      const key = `${event}|${verb}|${matcher}`;
      const snippet = sanitizeEvidenceText(imp.sentence);
      mergeEntry(occurrences, key, {
        event,
        matcher,
        verb,
        object: imp.object || imp.clause,
        trigger: imp.trigger,
        source: "history",
      }, snippet);
    }
  }
}

function mineToolTraceHooks(sessions, occurrences, threshold) {
  if (!Array.isArray(sessions) || sessions.length === 0) return;
  const edgeMap = new Map();
  for (const session of sessions) {
    const actions = Array.isArray(session?.actions) ? session.actions : [];
    for (let i = 0; i < actions.length - 1; i += 1) {
      const from = actions[i];
      const to = actions[i + 1];
      if (!from?.tool || !to?.tool) continue;
      const key = `${from.tool}=>${to.tool}`;
      const entry = edgeMap.get(key) ?? {
        from: String(from.tool),
        to: String(to.tool),
        count: 0,
        success_count: 0,
      };
      entry.count += 1;
      if (to.status === "success") entry.success_count += 1;
      edgeMap.set(key, entry);
    }
  }

  for (const edge of edgeMap.values()) {
    if (edge.count < threshold) continue;
    const event = "PostToolUse";
    const matcher = deriveHookMatcher(edge.from);
    const key = `${event}|${edge.to}|${matcher}`;
    const snippet = `tool-trace: ${edge.from} -> ${edge.to} (${edge.count} adjacent calls, ${edge.success_count} successes)`;
    const seedEntry = occurrences.get(key) ?? {
      event,
      matcher,
      verb: edge.to,
      object: edge.from,
      trigger: "after",
      source: "tool-trace",
      hits: 0,
      evidence: [],
    };
    seedEntry.hits += edge.count;
    if (seedEntry.evidence.length < 6) seedEntry.evidence.push(snippet);
    occurrences.set(key, seedEntry);
  }
}

export function discoverCandidateHooks(preset, { historyTexts = [], toolTraceSessions = [] } = {}, options = {}) {
  const threshold = Number(options.threshold ?? preset?.hooks?.min_hits ?? 3);
  const maxCandidates = Number(options.maxCandidates ?? 8);

  const occurrences = new Map();
  mineHistoryHooks(historyTexts, occurrences);
  mineToolTraceHooks(toolTraceSessions, occurrences, threshold);

  const raw = Array.from(occurrences.values())
    .filter((entry) => entry.hits >= threshold)
    .sort((a, b) => b.hits - a.hits);

  const candidates = [];
  const used = new Set();
  for (const entry of raw) {
    const slug = slugify(`${entry.event}-${entry.verb}-${entry.matcher}`);
    if (used.has(slug)) continue;
    used.add(slug);

    candidates.push({
      name: slug,
      event: entry.event,
      matcher: entry.matcher,
      verb: entry.verb,
      object: entry.object,
      trigger: entry.trigger,
      source: entry.source,
      hits: entry.hits,
      evidence: entry.evidence,
      hook_config: buildHookConfig(entry),
    });

    if (candidates.length >= maxCandidates) break;
  }

  return {
    bundle_id: preset?.bundle_id,
    generated_at: new Date().toISOString(),
    threshold,
    candidates,
  };
}

function renderHookEvidence(candidate) {
  const lines = [
    `# Hook Candidate: ${candidate.name}`,
    "",
    `- event: \`${candidate.event}\``,
    `- matcher: \`${candidate.matcher}\``,
    `- verb: \`${candidate.verb}\``,
    `- trigger: \`${candidate.trigger}\``,
    `- source: \`${candidate.source}\``,
    `- hits: ${candidate.hits}`,
    "",
    "## Suggested hook configuration",
    "",
    "Add the block below to your Claude Code `settings.json` under `hooks`, then replace the placeholder `command` with the script you want to run.",
    "",
    "```json",
    JSON.stringify(candidate.hook_config, null, 2),
    "```",
    "",
    "## Evidence",
    "",
    ...(candidate.evidence.length > 0
      ? candidate.evidence.map((snippet, i) => `${i + 1}. ${snippet}`)
      : ["- (no evidence snippets captured)"]),
    "",
    "## Review checklist",
    "",
    "- hooks run arbitrary shell commands — review before installing",
    "- replace the placeholder `command` with the script you actually want to run",
    "- confirm the `matcher` targets the correct tool name or pattern",
    "- do not bake secrets into the command; read them from env or secret stores at runtime",
    "- start with a dry-run / echo before wiring in destructive actions",
  ];
  return lines.join("\n");
}

function writeText(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, value.endsWith("\n") ? value : `${value}\n`);
}

function writeJson(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export function writeCandidateHookScaffold(baseDir, candidate) {
  writeJson(path.join(baseDir, "hook.json"), candidate.hook_config);
  writeText(path.join(baseDir, "EVIDENCE.md"), renderHookEvidence(candidate));
}
