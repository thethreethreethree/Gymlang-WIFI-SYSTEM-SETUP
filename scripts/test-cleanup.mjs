/**
 * Remove everything the box suites created, and PROVE it is gone.
 *
 * Until AMD-007 this could not exist. Every suite printed a `cleanup-org=` line
 * that nothing ever acted on, because deleting an organisation was impossible —
 * the append-only trigger refused the cascade. The lines were a note to a human
 * who was never going to read them, and the residue built up silently: eleven
 * suites had left nine gyms and thirteen accounts in the production database
 * before anyone counted.
 *
 * So this runs LAST in `test:box`, and it fails loudly if anything survives.
 * A cleanup that does not verify itself is the same note to the same human
 * (06-VERIFICATION §8).
 *
 * WHAT IT WILL NOT TOUCH. Only accounts at @luduzo.test, and only gyms whose
 * ENTIRE membership is such accounts. A gym with even one real member is left
 * alone. That predicate — not a slug pattern — is deliberate: slug matching has
 * already missed fixtures twice (`Docs Gym`, then `Erase A`), because it guesses
 * at a naming convention instead of asking who owns the thing.
 */
import pg from "pg";

const URL_ = process.env.DATABASE_URL;
if (!URL_) {
  console.error("DATABASE_URL is not set. It is written on the box, never copied from a laptop.");
  process.exit(1);
}

const TEST_EMAIL = "%@luduzo.test";
const pool = new pg.Pool({ connectionString: URL_, max: 3 });
const q = async (text, params) => (await pool.query(text, params)).rows;

try {
  const gyms = await q(
    `select o.id, o.name from organizations o
      where exists (select 1 from organization_members m join auth.users u on u.id = m.user_id
                     where m.organization_id = o.id and u.email like $1)
        and not exists (select 1 from organization_members m join auth.users u on u.id = m.user_id
                         where m.organization_id = o.id and u.email not like $1)`,
    [TEST_EMAIL],
  );

  for (const g of gyms) {
    await q("select erase_organization($1,$2)", [g.id, "automated test fixture"]);
    console.log(`  erased gym ${g.name}`);
  }

  const users = await q("select id, email from auth.users where email like $1", [TEST_EMAIL]);
  let kept = 0;
  for (const u of users) {
    try {
      await q("select erase_user($1,$2)", [u.id, "automated test fixture"]);
    } catch (err) {
      // One account that cannot go is reported, not swallowed, and does not stop
      // the rest — but it still fails the run below.
      kept++;
      console.log(`  KEPT ${u.email} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`  erased ${gyms.length} gym(s), ${users.length - kept} account(s)`);

  // The verification. Not "we ran the deletes" — "there is nothing left".
  const [{ n: orgsLeft }] = await q(
    `select count(*)::int n from organizations o
      where exists (select 1 from organization_members m join auth.users u on u.id = m.user_id
                     where m.organization_id = o.id and u.email like $1)`,
    [TEST_EMAIL],
  );
  const [{ n: usersLeft }] = await q("select count(*)::int n from auth.users where email like $1", [TEST_EMAIL]);

  if (orgsLeft > 0 || usersLeft > 0) {
    console.log(`\n✗ residue remains: ${orgsLeft} gym(s), ${usersLeft} account(s)`);
    process.exit(1);
  }
  console.log("\n✓ no test data remains — verified, not assumed");
} finally {
  await pool.end();
}
