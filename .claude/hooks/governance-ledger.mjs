#!/usr/bin/env node
/**
 * Governance ledger — records every decision the owner makes, and closes them.
 *
 * PostToolUse on AskUserQuestion. Each answer becomes an OPEN item in
 * .claude/decisions.json, which governance-anchor.mjs replays into context every
 * turn until it is closed with evidence.
 *
 * This is the control for the failure that cost the most on 2026-08-27: the owner
 * chose a ground-up §1.7 audit, the subject changed to a platform migration, and
 * the commitment evaporated with nobody noticing for hours. Nothing in the build
 * tracked owner decisions as commitments, so a decision and a passing remark
 * decayed at exactly the same rate.
 *
 * Read-coverage tracking also lived here and was REMOVED the same day, on founder
 * decision, after over-crediting three times in twenty minutes. governance-gate.mjs
 * carries the reasoning.
 *
 * Fails open, always. A recorder that breaks must never stop the build.
 *
 * CLI:  node .claude/hooks/governance-ledger.mjs close <id> "<evidence>"
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const DECISIONS = path.join(ROOT, ".claude", "decisions.json");

const load = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const save = (f, v) => { try { fs.writeFileSync(f, JSON.stringify(v, null, 2) + "\n"); } catch { /* fail open */ } };

/* ------------------------------------------------------------------ CLI */

if (process.argv[2] === "close") {
  const id = process.argv[3];
  const evidence = process.argv.slice(4).join(" ");
  if (!id || !evidence) {
    console.error('usage: governance-ledger.mjs close <id> "<evidence>"');
    process.exit(1);
  }
  const d = load(DECISIONS, { decisions: [] });
  const item = d.decisions.find((x) => x.id === id);
  if (!item) { console.error(`no open decision with id ${id}`); process.exit(1); }
  item.status = "closed";
  item.closedEvidence = evidence;
  save(DECISIONS, d);
  console.log(`closed ${id}: ${evidence}`);
  process.exit(0);
}

/* --------------------------------------------------------------- hook */

let payload = {};
try { payload = JSON.parse(fs.readFileSync(0, "utf8") || "{}") || {}; } catch { process.exit(0); }
const tool = String(payload.tool_name || "");
const input = payload.tool_input || {};

// Read-coverage tracking removed 2026-08-27 (founder decision). See
// governance-gate.mjs for why: it measured intent, not reading.


/* --------------------------------------------- record owner decisions */

if (tool === "AskUserQuestion") {
  const d = load(DECISIONS, { decisions: [] });
  const answers = payload.tool_response?.answers || payload.tool_input?.answers || {};
  let n = d.decisions.length;
  for (const [question, answer] of Object.entries(answers)) {
    n += 1;
    d.decisions.push({
      id: `D${String(n).padStart(3, "0")}`,
      question: String(question).slice(0, 220),
      answer: String(answer).slice(0, 220),
      status: "open",
    });
  }
  save(DECISIONS, d);
}

process.exit(0);
