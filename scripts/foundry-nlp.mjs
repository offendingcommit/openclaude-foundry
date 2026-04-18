import nlp from "compromise";

const KNOWN_CLAUDE_TOOLS = new Set([
  "bash", "read", "write", "edit", "glob", "grep",
  "webfetch", "websearch", "task", "todowrite", "notebookedit",
]);

const TRIGGER_EVENT_MAP = {
  before: "PreToolUse",
  after: "PostToolUse",
  when: "PostToolUse",
  whenever: "PostToolUse",
  on: "PostToolUse",
};

const SENTENCE_SPLIT = /(?<=[.!?])\s+|\n+/g;

function safeDoc(text) {
  return nlp(String(text ?? ""));
}

export function lemmatizeText(text) {
  const doc = safeDoc(text);
  doc.nouns().toSingular();
  doc.verbs().toInfinitive();
  return doc.out("normal");
}

export function lemmatizeTokens(text, { minLength = 4, stopwords } = {}) {
  const stopSet = stopwords instanceof Set ? stopwords : new Set(stopwords || []);
  const lemmatized = lemmatizeText(text).toLowerCase();
  return Array.from(new Set(
    lemmatized
      .split(/[^a-z0-9]+/g)
      .filter((token) => token.length >= minLength && !stopSet.has(token)),
  ));
}

export function posTag(text) {
  const doc = safeDoc(text);
  doc.nouns().toSingular();
  doc.verbs().toInfinitive();
  const clean = (arr) => Array.from(new Set(
    (arr || [])
      .map((value) => String(value || "").toLowerCase().trim())
      .filter(Boolean),
  ));
  return {
    nouns: clean(doc.nouns().out("array")),
    verbs: clean(doc.verbs().out("array")),
    entities: clean([
      ...doc.people().out("array"),
      ...doc.organizations().out("array"),
      ...doc.places().out("array"),
    ]),
  };
}

export function fuzzyPhraseMatch(text, phrase) {
  if (!text || !phrase) return false;
  const haystack = lemmatizeText(text).toLowerCase();
  const needle = lemmatizeText(phrase).toLowerCase().trim();
  if (!needle) return false;
  return haystack.includes(needle);
}

function splitSentences(text) {
  return String(text ?? "")
    .split(SENTENCE_SPLIT)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);
}

function firstVerbLemma(sentence) {
  const doc = safeDoc(sentence);
  doc.verbs().toInfinitive();
  const verbs = doc.verbs().out("array");
  if (verbs.length === 0) return null;
  const tokens = String(verbs[0]).toLowerCase().split(/\s+/).filter(Boolean);
  return tokens[tokens.length - 1] || null;
}

function firstNounLemma(sentence) {
  const doc = safeDoc(sentence);
  doc.nouns().toSingular();
  const nouns = doc.nouns().out("array");
  if (nouns.length === 0) return null;
  return String(nouns[0]).toLowerCase().trim() || null;
}

function splitAroundTrigger(sentence) {
  const match = sentence.match(/\b(before|after|whenever|when|on)\b/i);
  if (!match) return null;
  const trigger = match[1].toLowerCase();
  const idx = match.index;
  const left = sentence.slice(0, idx).trim();
  const right = sentence.slice(idx + match[0].length).trim();

  const leftTokens = left.split(/\s+/).filter(Boolean);
  const leftIsLight = leftTokens.length <= 1 || /^(always|first|then|also|so)$/i.test(leftTokens.join(" "));

  if (leftIsLight) {
    const splitIdx = right.search(/[,;]/);
    if (splitIdx >= 0) {
      return {
        trigger,
        mainClause: right.slice(splitIdx + 1).trim(),
        triggerClause: right.slice(0, splitIdx).trim(),
      };
    }
    return { trigger, mainClause: right, triggerClause: right };
  }

  return { trigger, mainClause: left, triggerClause: right };
}

export function extractImperatives(text) {
  const out = [];
  for (const sentence of splitSentences(text)) {
    const parts = splitAroundTrigger(sentence);
    if (!parts) continue;

    const verb = firstVerbLemma(parts.mainClause) || firstVerbLemma(sentence);
    const noun = firstNounLemma(parts.mainClause) || firstNounLemma(sentence);
    if (!verb && !noun) continue;

    out.push({
      trigger: parts.trigger,
      verb: verb || "",
      object: noun || parts.triggerClause.split(/\s+/)[0] || "",
      clause: parts.triggerClause,
      sentence,
    });
  }
  return out;
}

export function mapTriggerToEvent(trigger, verb = "", object = "") {
  const bag = `${verb} ${object}`.toLowerCase();
  if (trigger === "before") {
    if (/\b(stop|exit|quit|end|finish)\b/.test(bag)) return "Stop";
    if (/\bcompact/.test(bag)) return "PreCompact";
    return "PreToolUse";
  }
  if (trigger === "when" || trigger === "whenever" || trigger === "on") {
    if (/\b(start|begin|open|launch|boot)\b/.test(bag)) return "SessionStart";
    if (/\b(stop|exit|quit|end|finish)\b/.test(bag)) return "Stop";
    if (/\b(prompt|message|ask|input)\b/.test(bag)) return "UserPromptSubmit";
  }
  return TRIGGER_EVENT_MAP[trigger] || "PreToolUse";
}

export function deriveHookMatcher(object) {
  const cleaned = String(object || "").trim();
  if (!cleaned) return "*";
  const firstWord = cleaned.split(/\s+/)[0].toLowerCase();
  for (const tool of KNOWN_CLAUDE_TOOLS) {
    if (firstWord === tool) return tool.charAt(0).toUpperCase() + tool.slice(1);
  }
  return firstWord.replace(/[^a-z0-9*_-]+/gi, "") || "*";
}
