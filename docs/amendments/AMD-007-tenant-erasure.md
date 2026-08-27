# AMD-007 — Tenant erasure as a bounded exception to §3.1

- **Status:** RATIFIED
- **Proposed:** 2026-08-27
- **Ratified:** 2026-08-27 (founder decision, recorded in `.claude/decisions.json`)
- **Amends:** §3.1 (Data Architecture — Events Are Immutable)
- **Author:** agent, at founder instruction

> Per §7.3 this file is append-only. Status changes are recorded by appending a
> dated entry at the foot, never by editing what is above.

---

## 1. Triggered by evidence (§7.2.1)

On 2026-08-27, while installing webhook delivery, routine cleanup of two test
organisations failed:

```
ERROR:  events is append-only (CLAUDE.md §3.1): DELETE is not permitted
CONTEXT: SQL statement "DELETE FROM ONLY "public"."events" WHERE $1 = "organization_id""

ERROR:  events is append-only (CLAUDE.md §3.1): UPDATE is not permitted
CONTEXT: SQL statement "UPDATE ONLY "public"."events" SET "actor_id" = NULL WHERE $1 = "actor_id""
```

The trigger behaved exactly as designed. What the failure revealed is a
consequence nobody had traced: `events.organization_id` cascades from
`organizations`, and `events.actor_id` is `ON DELETE SET NULL` from `auth.users`.
Because the trigger refuses both the cascade DELETE and the SET NULL UPDATE,

> **no organization and no user in LUDUZO can be deleted, by any means, ever.**

Not through the application — there is no such action anywhere in the 130 server
actions. Not through SQL as the database owner. Not by an operator on the box.

This is not a test-hygiene problem. It is the product's answer to three ordinary
requests it currently cannot answer at all:

1. A gym cancels its subscription and asks to be removed.
2. A member exercises a right to erasure over their personal data.
3. An operator removes data created in error.

The immediate observable consequence: two test gyms (`Hook Gym`, `Other Gym`) and
two test users are permanently resident in the production database, and every
subsequent run of `test:webhooks` would add two more, without limit.

## 2. Diagnosed, not preferred (§7.2.2)

§3.1's stated purpose is specific:

> "Entity state (tasks, projects, people) is **derived by replaying events**,
> never edited directly. Full history must always be intact, because
> retrospective analysis and data-as-asset depend on it."

The harm §3.1 prevents is **rewriting the history of a team that is still being
reasoned about**. Every mechanism that depends on it — retrospective
identification (§1.2), the signal threshold behind the Understanding Gate
(§3.2), measurement across the month-1/month-2 boundary (§3.4) — operates on a
tenant whose history is still live.

Retiring an entire tenant is a categorically different act. After it completes
there is no state left to derive, no analysis left to run, and no team left to
reason about. The record that would have been corrupted does not exist to be
corrupted.

The existing rule produced wrong behaviour because it was written as a property
of a *table* ("never update or delete") when the property it was protecting
belongs to a *tenant's history*. Applied at table granularity, it forbids an act
its own rationale has no objection to — and forbids it so completely that the
product cannot honour a lawful erasure request.

This is a diagnosis of scope, not a preference for convenience. The evidence that
it is not convenience-seeking: the amendment makes UPDATE **more** strictly
forbidden than before (see §3), and adds an audit obligation that did not
previously exist.

## 3. The rule, precisely (§7.2.3 scope)

Deletion of `events` rows is permitted **only** when all of the following hold:

1. It occurs inside the `SECURITY DEFINER` function `erase_organization` or
   `erase_user` — the only two callers that may set the session flag the trigger
   checks.
2. The rows deleted belong to the tenant named in that call. A DELETE that would
   reach any other organisation's rows aborts the whole erasure.
3. An `erasures` audit row is written **outside** the organisation being removed,
   in a table with no foreign key to it, so the record of the act survives the
   act. It records who erased what, when, how many rows, and the stated reason.

Everything else is unchanged and, in one respect, tightened:

- `UPDATE` on `events` remains **absolutely forbidden**, with no exception path
  at all. The erasure functions cannot update an event; they can only remove a
  whole tenant's set. This is stricter than the prior state, in which the
  `ON DELETE SET NULL` cascade was a latent UPDATE the schema itself would have
  attempted.
- `DELETE` of an individual event, or of a subset of a live tenant's events,
  remains forbidden. There is no partial erasure. A tenant is retired whole or
  not at all — precisely so that "erasure" cannot become a euphemism for editing
  an inconvenient history.

## 4. Ripple trace (§7.2.3)

| Section | Effect | Assessment |
|---|---|---|
| §3.1 | Directly amended — text updated to state the bounded exception. | Intended. |
| §1.1 Data-as-Asset | An erased tenant's data ceases to be an asset. | Consistent: the tenant has withdrawn. Data-as-asset governs what we keep *for a team we serve*, not what we retain over their objection. The `erasures` row remains an asset. |
| §1.2 Retrospective Identification | Cannot look back at an erased tenant. | Accepted and intended. Cross-tenant pattern detection over a departed customer's data is the thing erasure exists to stop. |
| §3.2 Understanding Gate | Unaffected — operates within a live tenant. | No conflict. |
| §3.4 Month-1/month-2 measurement | An erased tenant leaves the measurement set. | Correct. A departed customer's baseline is not evidence about the method. |
| §3.5 Measurement Rules | Aggregate metrics lose an erased tenant's contribution. | Honest: reporting a number that includes a customer who demanded removal would be the dishonesty §5 warns about. |
| §7.5 | This amendment is itself subject to counter-amendment if it produces worse outcomes. | Acknowledged. |

No silent contradictions found. The one live tension — §1.1 versus erasure — is
resolved above on the record rather than left implicit.

## 5. Alternative-tested (§7.2.4)

Four options were put to the founder on 2026-08-27, with costs stated:

| Option | Outcome on the triggering incident |
|---|---|
| **Sanctioned erasure path** (adopted) | Test gyms removable; erasure request answerable; §3.1's actual purpose intact. |
| Erasure **plus** scratch-database tests | Same, plus tests never touch production. Rejected as materially more work for a benefit erasure already delivers on this incident. |
| Scratch database only | Test pollution fixed; **erasure request still unanswerable**. Fails the incident's substance and addresses only its symptom. |
| Change nothing | Two test gyms permanent, suite unrunnable, no erasure answer. Fails outright. |

The adopted rule strictly outperforms the existing rule on the triggering
incident, and the third option is the clearest demonstration that the incident's
substance is erasure rather than cleanup.

## 6. Outside-view check (§7.2.5)

Read by a stance with no investment in adopting it, the strongest objection is:
*"an append-only store with a delete path is not append-only, and the exception
will widen."*

That objection is taken seriously and answered structurally, not by assurance:

- The exception is reachable only through two named functions. Widening it
  requires a migration, which is a reviewed artefact on the record — not a line
  of application code.
- The exception cannot express a partial deletion. There is no shape of this
  API that removes one inconvenient event, which is the abuse the objection
  actually fears.
- `UPDATE` gains no exception whatsoever, so no event can be silently altered.
- Every use writes a durable audit row that outlives the data, so an erasure
  cannot be performed without leaving a trace.

A second objection: *"this was proposed by the agent that was blocked by the
rule, while trying to clean up its own test data."* That is accurate and is the
reason §7.2.6 is answered explicitly below rather than waved through.

## 7. Does not soften under pressure (§7.2.6)

The honest test is whether this reduces friction for the builder without
improving outcomes for the System. It does reduce friction for the builder — the
test gyms become removable. That alone would not justify it, and if that were
the only effect this proposal should be denied.

It is not the only effect. The rule as it stood made LUDUZO unable to honour a
lawful erasure request from a real person, and unable to offboard a real
customer. That is a user-facing defect independent of any test, and it would have
been discovered by a paying customer rather than by a cleanup script had this
incident not surfaced it first.

Two further checks that this is not softening:

- The amendment makes UPDATE strictly more forbidden than before.
- It adds an audit obligation (`erasures`) that did not previously exist, so the
  System is now on the record about deletions it previously could not perform at
  all. Net, there is *more* accountability after this amendment than before it.

A softening amendment removes a constraint. This one relocates a constraint from
the wrong granularity to the right one, and adds two.

---

## Appendix A — related finding, not part of this amendment

While preparing this proposal it was observed that `docs/amendments/` did not
exist in the working tree, although CLAUDE.md links to AMD-001 through AMD-006.
This file is the directory's first inhabitant. Per §0.1 and CAT-001, citing an
amendment whose text is not in the tree is the failure mode the precondition gate
exists to prevent; the six referenced amendments should be restored to the tree.
Raised with the founder on 2026-08-27. It is recorded here because it was found
here, and discarded evidence is not the practice (§1.1).

---

## Append log

- **2026-08-27** — Proposed and ratified same day. Founder selected "Add a
  sanctioned erasure path" from four options with costs stated. Implemented in
  `supabase/migrations/0069_tenant_erasure.sql`; §3.1 text updated in the same
  commit, referencing this amendment ID per §7.4.
