#!/usr/bin/env node
// Structural check over a backlog: the index, the detail files, and the link between them.
//
//   node validate.mjs <index.md>          e.g. node validate.mjs docs/backlog/index.md
//   node validate.mjs <dir>               shorthand for <dir>/index.md
//   node validate.mjs <index.md> --defects-only   exit 1 only on a structural defect (see STATES)
//
// The detail directory is the index's sibling named after its stem: `index.md` -> `index/`,
// `deferred-work.md` -> `deferred-work/`.
//
// Exit 0 = clean · 1 = findings (listed on stdout) · 2 = usage/IO.
//
// It does NOT judge content — whether a trigger is a good trigger is a person's call. It closes the
// drift that no reader would notice: a pointer to a file that is not there, a detail file nothing
// points at, a required field missing, and index entries a generator appended that grooming has not
// promoted yet.

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REQUIRED = ["id", "summary", "status"];
const DEFAULT_INDEX_NAME = "index.md";

// The closed vocabulary is CORPUS DATA, not a constant. The first real ledger documented two
// words in its own header and used six; assuming the header cost 7 items, which migrated `open`
// into the untriaged set. Widening `migrate.py` alone is half a fix — every consumer that decides
// "is this open?" shares this list, or the newly-closed items still read as open here.
// Any letter case: `status:` holds nothing but the status, so a hand-typed `done` closes an item too.
const CLOSED = /^(DONE|KILLED|CLOSED|SUPERSEDED|RETIRED|RESOLVED)\b/iu;

// Policies differ in what makes an item ACTIONABLE, and nothing else.
//   deferred-work — an open item must say when it becomes actionable (`trigger`). Parked work with
//                   no trigger is untriaged: no bucket applies to it, so it cannot be groomed.
//   (default)     — a plain backlog. Items are actionable when picked; `trigger` is optional.
// Declared in the index's own frontmatter, so the policy is visible where you already look and no
// second config file has to be found, parsed or kept in sync.
const POLICIES = new Set(["deferred-work"]);

// A finding is a DEFECT or a STATE. A defect is drift in the structure that no reader notices: an id
// two items share, a pointer to nothing, a file nothing points at. A build may fail on one. A state is
// backlog content waiting for a person: an open item with no trigger, or an entry that a tool appended and
// grooming did not promote yet. Failing a build on a state blocks ordinary work on a judgment that nobody
// made yet, so `--defects-only` prints states and fails only on defects. A code added to the scanner
// later counts as a defect until it is listed here, which is the direction that fails loudly.
export const STATES = new Set(["NO_TRIGGER", "RAW_APPEND", "UNPROMOTED_APPENDS"]);

// A YAML single-quoted scalar escapes one thing: a quote, doubled. Strip the wrapper and undo it,
// or the reader shows the escape — `Exception''s` reached every grooming pass because the writer
// was fixed and the round-trip was not. Only unwrap when the value is actually quoted: a bare
// scalar containing '' is not an escape.
const unquote = (v) => (/^'.*'$/su.test(v) ? v.slice(1, -1).replaceAll("''", "'")
  : /^".*"$/su.test(v) ? v.slice(1, -1) : v);

/** Frontmatter only — the body is never read, and a file without a fence has none. */
export const frontmatter = (text) => {
  const out = {};
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") {
    return null;
  }
  for (const line of lines.slice(1)) {
    if (line.trim() === "---") {
      break;
    }
    const m = /^(?<k>[a-z_]+):\s*(?<v>.*)$/u.exec(line);
    if (m) {
      out[m.groups.k] = unquote(m.groups.v.trim());
    }
  }
  return out;
};

/** Resolve `<dir>` or `<dir>/<index>.md` to the index file path. */
export const resolveIndex = (target) =>
  existsSync(target) && statSync(target).isDirectory() ? path.join(target, DEFAULT_INDEX_NAME) : target;

/**
 * @param {string} target the index file (`docs/backlog/index.md`), or its directory for `index.md`
 * @returns {{code: string, where: string, detail: string}[]} findings, empty when clean
 */
export const scanBacklog = (target) => {
  const findings = [];
  const add = (code, where, detail) => findings.push({ code, detail, where });

  const index = resolveIndex(target);
  const root = path.dirname(index);
  const indexName = path.basename(index);
  const stem = indexName.replace(/\.md$/u, "");
  const dir = path.join(root, stem);
  if (!existsSync(index)) {
    add("NO_INDEX", indexName, "the index does not exist");
    return findings;
  }
  const indexText = readFileSync(index, "utf-8");
  const policy = frontmatter(indexText)?.policy ?? "";
  if (policy && !POLICIES.has(policy)) {
    add("UNKNOWN_POLICY", indexName, `frontmatter declares \`policy: ${policy}\`, which this version does not implement`);
  }
  const requireTrigger = policy === "deferred-work";

  // The POINTER SET, not `indexText.includes(name)`: a substring of the whole index matches a file
  // name that merely appears in a summary or in prose, so an unreferenced detail file reads as
  // indexed. Basename-keyed, so a pointer written with a different prefix still resolves.
  const pointerList = [...indexText.matchAll(/^\s*detail:\s*`?(?<p>[^`\s]+)`?\s*$/gmu)].map((m) => m.groups.p);
  const pointerNames = new Set(pointerList.map((r) => r.split("/").pop()));
  // Duplicated pointers keep a naive entries-vs-pointers count balanced while an entry goes
  // unpointed, so they are named rather than silently absorbed.
  for (const dup of pointerList.filter((r, i) => pointerList.indexOf(r) !== i)) {
    add("DUPLICATE_POINTER", dup, "two index entries point at the same detail file");
  }

  // --- the detail files ---
  const seen = new Map();
  if (existsSync(dir) && statSync(dir).isDirectory()) {
    for (const name of readdirSync(dir).toSorted()) {
      const where = `${stem}/${name}`;
      if (!name.endsWith(".md")) {
        add("STRAY_FILE", where, "not a .md detail file");
        continue;
      }
      const fm = frontmatter(readFileSync(path.join(dir, name), "utf-8"));
      if (fm === null) {
        add("NO_FRONTMATTER", where, "no `---` frontmatter block — nothing can classify it");
        continue;
      }
      for (const key of REQUIRED) {
        if (!fm[key]) {
          add("MISSING_FIELD", where, `frontmatter has no \`${key}\``);
        }
      }
      if (fm.id && seen.has(fm.id)) {
        add("DUPLICATE_ID", where, `id \`${fm.id}\` is also used by ${seen.get(fm.id)}`);
      }
      if (fm.id) {
        seen.set(fm.id, name);
      }
      const open = !CLOSED.test(fm.status ?? "");
      if (requireTrigger && open && !fm.trigger) {
        add("NO_TRIGGER", where, "open with no `trigger` — untriaged, and no bucket applies to it");
      }
      if (!pointerNames.has(name)) {
        add("UNINDEXED", where, "no `detail:` entry points at this file — invisible to the classifier");
      }
    }
  }

  // --- the index's own pointers ---
  for (const rel of pointerList) {
    if (!existsSync(path.join(root, rel))) {
      add("DANGLING_DETAIL", rel, "the index points at a detail file that does not exist");
    }
  }

  // --- generator appends that grooming has not promoted ---
  // Not a defect — a state. An entry appended by a tool has no detail file, so no trigger and no
  // status, and it stays untriaged until someone promotes it. Reported so it cannot be forgotten.
  //
  // TWO shapes, because generators differ (and change between versions — check which version the
  // repo actually runs, do not assume the newest). Keying only on the keyed shape was blind to a
  // generator that writes bare bullets: a review deferral landed in the index and NOTHING reported
  // it — not this, not the reader.
  //   keyed   `- source_spec: … / summary: … / evidence: …`
  //   bare    `- <one bullet per finding, with description>`   (no key at all)
  const entries = [...indexText.matchAll(/^\s*-\s+(?:id|source_spec):/gmu)].length;
  const pointers = [...indexText.matchAll(/^\s*detail:/gmu)].length;
  if (entries > pointers) {
    add("UNPROMOTED_APPENDS", indexName, `${entries - pointers} index entr(ies) have no \`detail:\` — appended by a tool, not yet triaged`);
  }
  const bare = [...indexText.matchAll(/^-[ \t]+(?!id:|source_spec:)(?<text>\S.*)$/gmu)];
  for (const m of bare) {
    add("RAW_APPEND", indexName, `a bare bullet with no \`id:\` — a generator append awaiting promotion: ${m.groups.text.slice(0, 60)}`);
  }

  return findings;
};

// `import.meta.url` is the REAL path; `process.argv[1]` is whatever the caller typed. Compare them
// raw and the guard fails whenever any directory on the way in is a symlink — and this script's own
// install path routinely is: a plugin cache under `~/.claude` that points elsewhere. It then exits
// 0 having validated nothing, which is worse than a crash, because a gate that cannot fail reads as
// a pass. Measured: `node ~/.claude/plugins/.../validate.mjs <index>` printed nothing and exited 0
// on a backlog with 633 untriaged items; the same file via `realpath` printed all 633.
const invokedAs = process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href : "";
if (invokedAs && import.meta.url === invokedAs) {
  const [target, ...flags] = process.argv.slice(2);
  const unknown = flags.filter((flag) => flag !== "--defects-only");
  if (!target || target.startsWith("--") || unknown.length > 0) {
    console.error("usage: validate.mjs <index.md | dir> [--defects-only]");
    process.exit(2);
  }
  const defectsOnly = flags.includes("--defects-only");
  let findings;
  try {
    findings = scanBacklog(target);
  } catch (error) {
    console.error(`validate: ${error.message}`);
    process.exit(2);
  }
  for (const f of findings) {
    console.log(`${f.code}  ${f.where}: ${f.detail}`);
  }
  const defects = findings.filter((f) => !STATES.has(f.code)).length;
  console.log(findings.length === 0
    ? "backlog: index and detail files are consistent"
    : `backlog: ${findings.length} finding(s): ${defects} defect(s), ${findings.length - defects} state(s)`);
  const failing = defectsOnly ? defects : findings.length;
  process.exit(failing === 0 ? 0 : 1);
}
