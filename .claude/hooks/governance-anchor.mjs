#!/usr/bin/env node
/**
 * Governance anchor — UserPromptSubmit. Never blocks.
 *
 * Deliberately NOT a Stop hook. The owner's global picker-gate already occupies
 * Stop, and 03-ANTI-FAULT is explicit that two blocking gates at once is "the
 * exact can't-stop-and-can't-satisfy trap that produces churn and fabricated
 * fixes". The teeth live in governance-gate.mjs, at the write.
 *
 * It carries three things, each re-stated EVERY turn because a rule given once
 * lives in the oldest part of the conversation and is the first thing summarised
 * away — which is 08-LESSONS Shape 14, observed again on 2026-08-27:
 *
 *   1. The standing rules the agent broke, in the words that would have stopped it.
 *   2. EVERY OPEN OWNER DECISION. This is the important one. A decision the owner
 *      made stops being a commitment the moment the subject changes, unless
 *      something replays it. Nothing did, and a §1.7 audit the owner had chosen
 *      simply vanished.
 *   3. The gate's own SHA-256, so weakening it silently is not possible — the
 *      hash changes in front of the owner on the next message.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.env.CLAUDE_PROJECT_DIR || process.cwd();
try { fs.readFileSync(0, "utf8"); } catch { /* drain */ }

const read = (p) => { try { return fs.readFileSync(path.join(ROOT, p), "utf8"); } catch { return null; } };
const json = (p, d) => { try { return JSON.parse(read(p) || ""); } catch { return d; } };

/* --------------------------------------------------- open decisions */

const decisions = json(".claude/decisions.json", { decisions: [] }).decisions || [];
const open = decisions.filter((d) => d.status === "open");
const openBlock = open.length
  ? open.map((d) => `  [${d.id}] ${d.question}\n         -> ${d.answer}`).join("\n")
  : "  (none open)";

/* ------------------------------------------------------- gate hash */

const gateSrc = read(".claude/hooks/governance-gate.mjs") || "";
const hash = crypto.createHash("sha256").update(gateSrc).digest("hex").slice(0, 12);

const context = `
<governance>
STANDING RULES — re-stated every turn because one statement decays (08-LESSONS Shape 14).

1. GOVERNANCE IS THE STANDING CONDITION, NOT A PHASE YOU COMPLETED. Run the
   §2 protocol before EVERY substantial action, not once per session.
2. READ THE DOCUMENT BEFORE YOU CITE IT. Headings are not a read, grep is not a
   read, and a truncated output is not a read. Citing a section you have not read
   is A22 (ThinkerThinker) and CAT-003. NOTHING ENFORCES THIS BUT YOU — the
   read-gate was removed on 2026-08-27 because it could be fooled three ways in
   twenty minutes. If you have not read it this session, say so instead of citing it.
3. GUIDE, DON'T OVERTAKE (§2, §3.3). Propose and explain; do not silently
   rewrite. The small design calls inside an authorised action are where this
   fails — name them before making them.
4. NEVER DECIDE WHAT IS THE OWNER'S. Options with a recommendation, through the
   picker. "Out of scope" and "deferred" are DECISIONS and are theirs.
5. A DEFERRAL IS NOT A MECHANISM. If you stop doing something you were asked to
   do, say so out loud in that turn.
6. VERIFY BY OBSERVING. A 200 is not a look; the data path is not the render
   path; if you did not exercise it the word is "untested".
7. DO NOT AMEND THE RULES YOU ARE UNDER. Ever, for any reason, mid-build.

OPEN DECISIONS THE OWNER HAS MADE — these are commitments, not history.
Close one only when it is genuinely done, with evidence:
    node .claude/hooks/governance-ledger.mjs close <id> "<what you did>"

${openBlock}

governance-gate.mjs sha256:${hash} — if this changed and you did not tell the
owner why, that is the tampering 06-VERIFICATION §7 exists to make visible.
</governance>`.trim();

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context },
  })
);
process.exit(0);
