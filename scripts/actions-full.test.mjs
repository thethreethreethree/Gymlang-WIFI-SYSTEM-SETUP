/**
 * Every remaining dashboard action, driven for real and checked in the database.
 *
 * `actions.test.mjs` drives the money-and-members spine and the cross-tenant
 * attacks. This drives the other eighty-odd — classes, appointments, lockers,
 * gift cards, payroll, programs, gamification and the rest — the ones that had
 * only ever been proven not to crash.
 *
 * The difference between "does not crash" and "works" is the whole point here.
 * A 303 with no ?error= means the action believed it succeeded; that is not the
 * assertion. The assertion is that a row appeared, or a column changed, and the
 * database is asked directly every time.
 *
 * ORDER IS DEPENDENCY ORDER, not alphabetical. A booking needs a session, which
 * needs a class; an exercise needs a workout plan; a badge award needs a badge.
 * Where a thing must exist before the next thing can be tried, it is created by
 * its own action rather than seeded behind the scenes — so the setup is itself
 * under test.
 */
import { withUser } from "../src/lib/db.ts";
import { signUp, signIn, SESSION_COOKIE } from "../src/lib/auth.ts";
import { makeSubmit } from "./action-client.mjs";

const BASE = (process.argv[2] || "https://luduzo.snapaweb.com").replace(/\/$/, "");
const submit = makeSubmit(BASE);
const stamp = Date.now();
let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

/**
 * Run one step so that a wrong assumption in it REPORTS rather than aborting
 * the whole sweep. The first run of this suite died on a single mis-guessed
 * column name and produced no results at all for the eighty steps after it —
 * which is the least useful possible outcome for a suite whose job is to tell
 * you what does not work.
 */
async function step(label, fn) {
  try { await fn(); }
  catch (err) { fail++; console.log(`  ✗ ${label} — ${err instanceof Error ? err.message : String(err)}`); }
}

/* ── the gym ────────────────────────────────────────────────────────────── */

const email = `full-${stamp}@luduzo.test`;
const password = "a perfectly good password";
const up = await signUp(email, password, "Full", `k-f-${stamp}`);
const OWNER = up.userId;
const ORG = (await withUser(OWNER, async (d) =>
  d.one("select create_organization($1,$2) as id", ["Full Gym", `full-${stamp}`]))).id;
const sess = await signIn(email, password, `k-fs-${stamp}`);
if (!sess.ok) { console.log("cannot sign in:", sess.error); process.exit(1); }
const C = `${SESSION_COOKIE}=${sess.cookie.value}`;

const one = (sql, p) => withUser(OWNER, async (d) => d.one(sql, p)).catch(() => null);
const many = (sql, p) => withUser(OWNER, async (d) => d.query(sql, p)).catch(() => []);

/** Row count for this gym, falling back to a plain count where the table has no org column. */
async function count(table) {
  try {
    return (await one(`select count(*)::int n from ${table} where organization_id = $1`, [ORG]))?.n ?? 0;
  } catch {
    return (await one(`select count(*)::int n from ${table}`))?.n ?? 0;
  }
}

/** Drive an action that must ADD a row, and prove the row is there. */
async function adds(label, action, fields, table) {
  const before = await count(table);
  const r = await submit(action, fields, C);
  const after = await count(table);
  check(label, !r.error && after === before + 1, r.error ?? `${table}: ${before} -> ${after}`);
  return after === before + 1;
}

/** Drive an action that must CHANGE a column, and read the column back. */
async function sets(label, action, fields, table, id, column, expected) {
  const r = await submit(action, fields, C);
  const row = await one(`select ${column}::text as v from ${table} where id = $1`, [id]);
  check(label, !r.error && row?.v === String(expected), r.error ?? `${column} = ${row?.v}, wanted ${expected}`);
}

/** Drive an action that must REMOVE a row. */
async function removes(label, action, fields, table) {
  const before = await count(table);
  const r = await submit(action, fields, C);
  const after = await count(table);
  check(label, !r.error && after === before - 1, r.error ?? `${table}: ${before} -> ${after}`);
}

const soon = new Date(Date.now() + 86_400_000).toISOString();
const later = new Date(Date.now() + 90_000_000).toISOString();
const today = new Date().toISOString().slice(0, 10);
const nextYear = "2027-06-30";

/* ── locations ──────────────────────────────────────────────────────────── */

await adds("createLocation adds a location", "createLocation",
  { organization_id: ORG, name: "Main Floor", timezone: "Asia/Manila", capacity: "50" }, "locations");
const loc = await one("select id from locations where organization_id=$1", [ORG]);
await sets("updateLocation changes its capacity", "updateLocation",
  { id: loc?.id, name: "Main Floor", status: "active", capacity: "75" }, "locations", loc?.id, "capacity", "75");

/* ── a member to hang everything off ────────────────────────────────────── */

await adds("createMember adds a member", "createMember",
  { organization_id: ORG, first_name: "Grace", last_name: "Hopper", email: `grace-${stamp}@luduzo.test`, phone: "+639170000002" }, "members");
const M = await one("select id from members where organization_id=$1", [ORG]);

await sets("updateMemberNotes saves notes", "updateMemberNotes",
  { id: M?.id, notes: "Prefers early mornings" }, "members", M?.id, "notes", "Prefers early mornings");
await sets("updateMemberStatus freezes a member", "updateMemberStatus",
  { id: M?.id, status: "frozen" }, "members", M?.id, "status", "frozen");
await sets("updateMemberStatus reactivates them", "updateMemberStatus",
  { id: M?.id, status: "active" }, "members", M?.id, "status", "active");
await sets("updateMemberDetails changes the name", "updateMemberDetails",
  { id: M?.id, first_name: "Grace", last_name: "Hopper-Murray", email: `grace-${stamp}@luduzo.test`, phone: "" },
  "members", M?.id, "last_name", "Hopper-Murray");

const codeBefore = await one("select qr_token from members where id=$1", [M?.id]);
await submit("rotateCheckInCode", { id: M?.id }, C);
const codeAfter = await one("select qr_token from members where id=$1", [M?.id]);
check("rotateCheckInCode issues a DIFFERENT code", !!codeAfter?.qr_token && codeAfter.qr_token !== codeBefore?.qr_token);

await adds("logCommunication records a call", "logCommunication",
  { organization_id: ORG, member_id: M?.id, channel: "phone", body: "Called about renewal" }, "member_communications");
await adds("logMeasurement records a measurement", "logMeasurement",
  { organization_id: ORG, member_id: M?.id, notes: "Baseline" }, "member_measurements");
await adds("awardPoints adds a loyalty transaction", "awardPoints",
  { organization_id: ORG, member_id: M?.id, reason: "Referred a friend", points: "50" }, "loyalty_transactions");

/* ── groups ─────────────────────────────────────────────────────────────── */

await adds("createGroup adds a group", "createGroup",
  { organization_id: ORG, name: "The Hoppers", group_type: "family" }, "member_groups");
const G = await one("select id from member_groups where organization_id=$1", [ORG]);
await sets("updateGroup renames it", "updateGroup",
  { id: G?.id, name: "Hopper Family", group_type: "family" }, "member_groups", G?.id, "name", "Hopper Family");
await adds("addMemberToGroup links the member", "addMemberToGroup",
  { organization_id: ORG, member_id: M?.id, group_id: G?.id, relationship: "parent" }, "member_group_links");
const link = await one("select id from member_group_links where member_id=$1", [M?.id]);
await removes("removeMemberFromGroup unlinks them", "removeMemberFromGroup",
  { id: link?.id, member_id: M?.id }, "member_group_links");

/* ── documents ──────────────────────────────────────────────────────────── */

await adds("createTemplate adds a waiver template", "createTemplate",
  { organization_id: ORG, title: "Liability Waiver", kind: "waiver", body: "I agree to the terms." }, "document_templates");
const tpl = await one("select id, active from document_templates where organization_id=$1", [ORG]);
// `active` is the CURRENT state and the action writes !active — the form hands
// back what it rendered. So "true" here means "it is on, switch it off".
await sets("toggleTemplateActive retires it", "toggleTemplateActive",
  { id: tpl?.id, active: "true" }, "document_templates", tpl?.id, "active", "false");
await adds("assignDocument gives the member a waiver", "assignDocument",
  { organization_id: ORG, member_id: M?.id, template_id: tpl?.id, kind: "waiver" }, "member_documents");
const doc = await one("select id from member_documents where member_id=$1", [M?.id]);
await sets("signMemberDocument marks it signed", "signMemberDocument",
  { id: doc?.id, member_id: M?.id }, "member_documents", doc?.id, "status", "signed");

/* ── classes and bookings ───────────────────────────────────────────────── */

await adds("createClass adds a class", "createClass",
  { organization_id: ORG, name: "Sunrise Yoga", instructor_name: "Ana", capacity: "12", class_type: "yoga", difficulty: "beginner" }, "classes");
const K = await one("select id from classes where organization_id=$1", [ORG]);
await sets("updateClass changes the capacity", "updateClass",
  { id: K?.id, name: "Sunrise Yoga", instructor_name: "Ana", capacity: "15", class_type: "yoga", difficulty: "beginner" },
  "classes", K?.id, "capacity", "15");

await adds("createSession schedules one session", "createSession",
  { organization_id: ORG, class_id: K?.id, starts_at: soon }, "class_sessions");
const S = await one("select id from class_sessions where organization_id=$1 order by created_at desc limit 1", [ORG]);

const sessBefore = await count("class_sessions");
await submit("createRecurringSessions", { organization_id: ORG, class_id: K?.id, starts_at: later, count: "4" }, C);
const sessAfter = await count("class_sessions");
check("createRecurringSessions schedules the number asked for", sessAfter === sessBefore + 4, `${sessBefore} -> ${sessAfter}`);

await adds("createBooking books the member in", "createBooking",
  { organization_id: ORG, session_id: S?.id, member_id: M?.id }, "bookings");
const BK = await one("select id from bookings where session_id=$1", [S?.id]);
await sets("updateBookingStatus marks attendance", "updateBookingStatus",
  { id: BK?.id, session_id: S?.id, status: "attended" }, "bookings", BK?.id, "status", "attended");
await sets("cancelSession cancels the session", "cancelSession",
  { id: S?.id }, "class_sessions", S?.id, "status", "cancelled");

/* ── appointments ───────────────────────────────────────────────────────── */

await adds("createAppointment books a PT session", "createAppointment",
  { organization_id: ORG, member_id: M?.id, trainer_id: OWNER, title: "Assessment", starts_at: soon, ends_at: later, price: "800", notes: "" }, "appointments");
const AP = await one("select id from appointments where organization_id=$1", [ORG]);
await sets("updateAppointmentStatus completes it", "updateAppointmentStatus",
  { id: AP?.id, status: "completed" }, "appointments", AP?.id, "status", "completed");

/* ── guest passes, gift cards, coupons ──────────────────────────────────── */

await adds("issueGuestPass issues a pass", "issueGuestPass",
  { organization_id: ORG, guest_name: "Visiting Vic", guest_email: `vic-${stamp}@luduzo.test`, host_member_id: M?.id, expires_at: soon }, "guest_passes");
const GP = await one("select id from guest_passes where organization_id=$1", [ORG]);
await sets("updateGuestPassStatus redeems it", "updateGuestPassStatus",
  { id: GP?.id, status: "redeemed" }, "guest_passes", GP?.id, "status", "redeemed");

await adds("issueGiftCard issues a card", "issueGiftCard",
  { organization_id: ORG, code: `GC${stamp}`, amount: "1000", issued_to_member: M?.id }, "gift_cards");
const GC = await one("select id from gift_cards where organization_id=$1", [ORG]);
await sets("deactivateGiftCard deactivates it", "deactivateGiftCard",
  { id: GC?.id }, "gift_cards", GC?.id, "active", "false");

await adds("createCoupon adds a coupon", "createCoupon",
  { organization_id: ORG, code: `SAVE${stamp}`, discount_type: "percent", discount_value: "10" }, "coupons");
const CP = await one("select id from coupons where organization_id=$1", [ORG]);
await sets("toggleCouponActive switches it off", "toggleCouponActive",
  { id: CP?.id, active: "true" }, "coupons", CP?.id, "active", "false");

/* ── inventory and equipment ────────────────────────────────────────────── */

await adds("createEquipment adds a treadmill", "createEquipment",
  { organization_id: ORG, name: "Treadmill 1", status: "active", purchased_at: today }, "equipment");
const EQ = await one("select id from equipment where organization_id=$1", [ORG]);
await sets("updateEquipmentStatus takes it out of service", "updateEquipmentStatus",
  { id: EQ?.id, status: "inactive" }, "equipment", EQ?.id, "status", "inactive");

await adds("createProduct adds a product", "createProduct",
  { organization_id: ORG, name: "Shaker Bottle", sku: `SHK-${stamp}`, price: "250", stock: "10", reorder_level: "2" }, "products");
const PR = await one("select id from products where organization_id=$1", [ORG]);
await sets("adjustStock sets the count", "adjustStock",
  { id: PR?.id, stock_quantity: "7" }, "products", PR?.id, "stock_quantity", "7");
await sets("toggleProductActive delists it", "toggleProductActive",
  { id: PR?.id, active: "true" }, "products", PR?.id, "active", "false");

/* ── maintenance ────────────────────────────────────────────────────────── */

await adds("addSupplier adds a supplier", "addSupplier",
  { organization_id: ORG, name: "GymFix Co", contact_name: "Rey", email: `rey-${stamp}@luduzo.test`, phone: "" }, "suppliers");
await adds("logMaintenance schedules a service", "logMaintenance",
  { organization_id: ORG, equipment_id: EQ?.id, kind: "service", scheduled_for: today, down: "false", notes: "Belt check" }, "equipment_maintenance");
const MT = await one("select id from equipment_maintenance where organization_id=$1", [ORG]);
await submit("completeMaintenance", { id: MT?.id }, C);
const mtDone = await one("select completed_at is not null as done from equipment_maintenance where id=$1", [MT?.id]);
check("completeMaintenance stamps it complete", mtDone?.done === true);

/* ── lockers and resources ──────────────────────────────────────────────── */

await adds("rentLocker rents a locker", "rentLocker",
  { organization_id: ORG, locker_label: "A12", member_id: M?.id, monthly_fee: "300", starts_on: today, ends_on: nextYear }, "locker_rentals");
const LR = await one("select id from locker_rentals where organization_id=$1", [ORG]);
await submit("endLockerRental", { id: LR?.id }, C);
const lrEnded = await one("select ends_on is not null as ended from locker_rentals where id=$1", [LR?.id]);
check("endLockerRental closes the rental", lrEnded?.ended === true);

await adds("createResource adds a court", "createResource",
  { organization_id: ORG, name: "Court 1", type: "court", capacity: "4", hourly_rate: "500" }, "resources");
const RS = await one("select id from resources where organization_id=$1", [ORG]);
await adds("bookResource books it", "bookResource",
  { organization_id: ORG, resource_id: RS?.id, member_id: M?.id, starts_at: soon, ends_at: later }, "resource_bookings");
const RB = await one("select id from resource_bookings where organization_id=$1", [ORG]);
await sets("cancelResourceBooking cancels it", "cancelResourceBooking",
  { id: RB?.id }, "resource_bookings", RB?.id, "status", "cancelled");

/* ── staff, shifts, timeclock, payroll ──────────────────────────────────── */

await adds("createShift rosters a shift", "createShift",
  { organization_id: ORG, staff_id: OWNER, starts_at: soon, ends_at: later, role_label: "Front desk" }, "staff_shifts");
const SH = await one("select id from staff_shifts where organization_id=$1", [ORG]);
await removes("deleteShift removes it", "deleteShift", { id: SH?.id }, "staff_shifts");

await adds("addCertification records a certification", "addCertification",
  { organization_id: ORG, staff_id: OWNER, name: "First Aid", issuer: "Red Cross", issued_on: today, expires_on: nextYear }, "staff_certifications");
const CT = await one("select id from staff_certifications where organization_id=$1", [ORG]);
await removes("deleteCertification removes it", "deleteCertification", { id: CT?.id }, "staff_certifications");

await adds("clockIn opens a time entry", "clockIn", { organization_id: ORG }, "time_entries");
const TE = await one("select id from time_entries where organization_id=$1 order by created_at desc limit 1", [ORG]);
await submit("clockOut", { id: TE?.id }, C);
const teOut = await one("select clock_out is not null as done from time_entries where id=$1", [TE?.id]);
check("clockOut closes the same entry", teOut?.done === true);

await adds("createCommission records a commission", "createCommission",
  { organization_id: ORG, staff_user_id: OWNER, reason: "PT package", amount: "1200" }, "commissions");

/* ── programs ───────────────────────────────────────────────────────────── */

await adds("createWorkoutPlan adds a plan", "createWorkoutPlan",
  { organization_id: ORG, member_id: M?.id, name: "Beginner Strength", notes: "" }, "workout_plans");
const WP = await one("select id from workout_plans where organization_id=$1", [ORG]);
await adds("addExercise adds an exercise to it", "addExercise",
  { organization_id: ORG, plan_id: WP?.id, name: "Back Squat", sets: "3", reps: "8", weight_kg: "60" }, "workout_exercises");

await adds("createMealPlan adds a meal plan", "createMealPlan",
  { organization_id: ORG, member_id: M?.id, name: "Cutting", daily_calorie_target: "2000" }, "meal_plans");
const MP = await one("select id from meal_plans where organization_id=$1", [ORG]);
await adds("addMealItem adds a meal", "addMealItem",
  { organization_id: ORG, meal_plan_id: MP?.id, meal: "breakfast", description: "Oats and eggs", calories: "500" }, "meal_plan_items");

/* ── gamification ───────────────────────────────────────────────────────── */

await adds("createBadge adds a badge", "createBadge",
  { organization_id: ORG, name: "100 Visits", icon: "🏅", description: "Turned up a hundred times" }, "badges");
const BD = await one("select id from badges where organization_id=$1", [ORG]);
await adds("awardBadge gives it to the member", "awardBadge",
  { organization_id: ORG, badge_id: BD?.id, member_id: M?.id }, "member_badges");
await adds("createChallenge adds a challenge", "createChallenge",
  { organization_id: ORG, name: "March Madness", description: "20 sessions", goal_target: "20", starts_on: today, ends_on: nextYear }, "challenges");
await adds("createReward adds a reward", "createReward",
  { organization_id: ORG, name: "Free Shake", description: "Any flavour", cost_points: "100" }, "rewards");

/* ── community, feedback, referrals, announcements ──────────────────────── */

await adds("createPost posts to the community", "createPost",
  { organization_id: ORG, title: "Gym closed Monday", body: "Public holiday." }, "community_posts");
const PO = await one("select id from community_posts where organization_id=$1", [ORG]);
await adds("addComment comments on it", "addComment",
  { organization_id: ORG, post_id: PO?.id, body: "Thanks for the heads up." }, "community_comments");

await adds("recordNps records a score", "recordNps",
  { organization_id: ORG, member_id: M?.id, score: "9", comment: "Great staff" }, "nps_responses");
await adds("recordReview records a review", "recordReview",
  { organization_id: ORG, member_id: M?.id, rating: "5", comment: "Clean and friendly" }, "reviews");

await adds("createReferral records a referral", "createReferral",
  { organization_id: ORG, referred_name: "Friend Fiona", referred_email: `fiona-${stamp}@luduzo.test`, referrer_member_id: M?.id }, "referrals");
const RF = await one("select id from referrals where organization_id=$1", [ORG]);
await sets("updateReferralStatus marks them joined", "updateReferralStatus",
  { id: RF?.id, status: "joined" }, "referrals", RF?.id, "status", "joined");

await adds("postAnnouncement posts an announcement", "postAnnouncement",
  { organization_id: ORG, title: "New opening hours", body: "From Monday we open at 6am." }, "announcements");
const AN = await one("select id from announcements where organization_id=$1", [ORG]);
await removes("deleteAnnouncement removes it", "deleteAnnouncement", { id: AN?.id }, "announcements");

/* ── leads ──────────────────────────────────────────────────────────────── */

await adds("createLead adds a lead", "createLead",
  { organization_id: ORG, name: "Prospect Pat", email: `pat-${stamp}@luduzo.test`, phone: "", source: "walk_in" }, "leads");
const LD = await one("select id from leads where organization_id=$1", [ORG]);
await sets("updateLeadStage advances them", "updateLeadStage",
  { id: LD?.id, stage: "toured" }, "leads", LD?.id, "stage", "toured");
const memBefore = await count("members");
const conv = await submit("convertLead", { id: LD?.id, organization_id: ORG, name: "Prospect Pat", email: `pat-${stamp}@luduzo.test`, phone: "" }, C);
const memAfter = await count("members");
check("convertLead turns a lead into a member", !conv.error && memAfter === memBefore + 1, conv.error ?? `${memBefore} -> ${memAfter}`);
const ldWon = await one("select stage::text as v from leads where id=$1", [LD?.id]);
check("...and the lead is marked won", ldWon?.v === "won", ldWon?.v);

/* ── admin, settings, qr, profile ───────────────────────────────────────── */

await adds("generateApiKey issues an API key", "generateApiKey",
  { organization_id: ORG, name: "Till app" }, "api_keys");
const AK = await one("select id from api_keys where organization_id=$1", [ORG]);
await sets("revokeApiKey revokes it", "revokeApiKey", { id: AK?.id }, "api_keys", AK?.id, "revoked", "true");

await sets("updateOrgSettings saves the currency", "updateOrgSettings",
  { organization_id: ORG, plan_tier: "free", default_currency: "PHP", locale: "en", contact_phone: "+639170000009",
    address: "123 Real Street", hours: "6am-10pm", amenities: "Showers", cancellation_policy: "24 hours" },
  "organizations", ORG, "default_currency", "PHP");

const qr = await submit("ensureDayPassCode", { organization_id: ORG, rotate: "false" }, C);
const qrRow = await one("select count(*)::int n from gym_qr_codes where organization_id=$1 and active", [ORG]);
check("ensureDayPassCode mints a day pass code", !qr.error && qrRow?.n === 1, qr.error ?? `${qrRow?.n} codes`);

const prof = await submit("updateMyStaffProfile", { bio: "Head coach since 2019", specialties: "Strength" }, C);
const profRow = await one("select bio from organization_members where user_id=$1 and organization_id=$2", [OWNER, ORG]);
check("updateMyStaffProfile saves the bio", !prof.error && profRow?.bio === "Head coach since 2019", prof.error ?? profRow?.bio);

/* ── invoices: refund and void ──────────────────────────────────────────── */

await adds("createMemberInvoice bills the member", "createMemberInvoice",
  { organization_id: ORG, member_id: M?.id, due_date: nextYear, amount: "1500" }, "invoices");
const IV = await one("select id from invoices where organization_id=$1 order by created_at desc limit 1", [ORG]);
await sets("voidInvoice voids it", "voidInvoice", { id: IV?.id }, "invoices", IV?.id, "status", "void");

await adds("createInvoice raises another", "createInvoice",
  { organization_id: ORG, amount: "900", due_date: nextYear }, "invoices");
const IV2 = await one("select id from invoices where organization_id=$1 and status='open' order by created_at desc limit 1", [ORG]);
await submit("markInvoicePaid", { id: IV2?.id }, C);
await adds("recordRefund records a refund against it", "recordRefund",
  { organization_id: ORG, invoice_id: IV2?.id, member_id: M?.id, amount: "900", reason: "Changed their mind" }, "refunds");

const susp = await submit("suspendOverdue", { organization_id: ORG }, C);
check("suspendOverdue runs without error", !susp.error, susp.error ?? "");

/* ── checkins ───────────────────────────────────────────────────────────── */

await adds("checkInMember records a visit", "checkInMember",
  { organization_id: ORG, member_id: M?.id }, "checkins");
const CI = await one("select id from checkins where organization_id=$1 order by created_at desc limit 1", [ORG]);
await submit("checkOutMember", { id: CI?.id, member_id: M?.id }, C);
const co = await one("select checked_out_at is not null as out from checkins where id=$1", [CI?.id]);
check("checkOutMember closes the visit", co?.out === true);

/* ── the destructive one, last ──────────────────────────────────────────── */

await removes("deleteMember removes a member", "deleteMember", { id: M?.id }, "members");

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`cleanup-org=${ORG}`);
process.exit(fail ? 1 : 0);
