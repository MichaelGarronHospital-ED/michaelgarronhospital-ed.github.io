// Review 2026-12-12 (twenty Motion Voting ED accounts; forty since voting-20): a typo on the first-use
// form, and one account paused by Firebase. Every value is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { firstUse, quietCheck, checkFirst, makeGuard, accountsFor, checkFailText, failureText, pausedText,
  staleText, differText, formWrongText, TEXT } from "../../core.js";
import { makeStore } from "../../store.js";
import { CUR, all, fakeAuth, memFirestore } from "./fakes.mjs";

const TYPO = "invented-typo-ed-9";
// counts the wrong sign-ins each account got
function counting(passwords) {
  const auth = fakeAuth({ passwords }), wrong = {}, inner = auth.open;
  auth.open = async (a, pw) => { try { return await inner(a, pw); } catch (e) { wrong[a.key] = (wrong[a.key] || 0) + 1; throw e; } };
  return { auth, wrong, total: () => Object.values(wrong).reduce((x, y) => x + y, 0) };
}
const fresh = () => { const mem = memFirestore(); return makeStore(mem.fs, mem.db); };

test("first use, a typo in the ED field: said on the form, four wrong sign-ins, no dialog per account", async () => {
  const c = counting(all());
  const ctx = { auth: c.auth, store: fresh(), guard: makeGuard(), mainValue: CUR.leadership };
  const r = await firstUse(ctx, { ed: TYPO, guest: CUR.guest });
  assert.equal(r.outcome, "form-wrong");
  assert.equal(r.role, "ed");
  // Motion Voting's first two and its last (asked once before calling it wrong),
  // and Physician Hiring's: no account gets more than one
  assert.equal(c.total(), 4, JSON.stringify(c.wrong));
  assert.deepEqual(Object.keys(c.wrong).sort(), ["hiring:committee", "voting:ed", "voting:ed-1", "voting:ed-39"]);
  assert.ok(Object.values(c.wrong).every((n) => n === 1));
  assert.equal(formWrongText("ed"), "No tool accepts that ED password. Check it was typed right.");
  // the same typo pressed again: said again, nothing more sent (review round 2)
  const again = await firstUse(ctx, { ed: TYPO, guest: CUR.guest }, { proven: r.proven });
  assert.equal(again.outcome, "form-wrong");
  assert.equal(c.total(), 4, JSON.stringify(c.wrong));
  // typed right on the form: saved, with no more wrong sign-ins
  const r2 = await firstUse(ctx, { ed: CUR.ed, guest: CUR.guest }, { proven: r.proven });
  assert.equal(r2.outcome, "saved");
  assert.equal(c.total(), 4);
});

test("first use: the tools really differ and the form has Physician Hiring's value; one dialog answer covers all forty", async () => {
  const HX = "invented-hiring-ed-x7";
  const passwords = all(); passwords["hiring:committee"] = HX;
  const c = counting(passwords);
  const ctx = { auth: c.auth, store: fresh(), guard: makeGuard(), mainValue: CUR.leadership };
  const r = await firstUse(ctx, { ed: HX, guest: CUR.guest });
  assert.equal(r.outcome, "refused");
  assert.equal(r.keys.length, 40, "Motion Voting's forty are not known yet");
  assert.ok(r.proven["hiring:committee"] === HX, "Physician Hiring was still tried with the form's value");
  assert.ok(c.total() <= 3, JSON.stringify(c.wrong));
  // the dialog asks for the first one; its answer is tried on the other thirty-nine
  const r2 = await firstUse(ctx, { ed: HX, guest: CUR.guest }, { overrides: { [r.keys[0]]: CUR.ed }, proven: r.proven });
  assert.equal(r2.outcome, "saved");
  assert.equal(Object.keys(r2.differ.ed).length, 40);
  assert.ok(c.total() <= 3, "a refused value was sent again");
});

test("first use after a change that stopped part way: the old value typed, most accounts take it; never 'form-wrong'", async () => {
  // Review round 2: Physician Hiring, ed@ and ed-1 have the new value; ed-2 to ed-39 still the old one
  const NEWV = "invented-ed-new-part-3";
  const passwords = all();
  for (const k of ["hiring:committee", "voting:ed", "voting:ed-1"]) passwords[k] = NEWV;
  const c = counting(passwords);
  const ctx = { auth: c.auth, store: fresh(), guard: makeGuard(), mainValue: CUR.leadership };
  const r = await firstUse(ctx, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "refused");
  assert.deepEqual(r.keys, ["voting:ed", "hiring:committee", "voting:ed-1"]);   // own accounts first (round 7)
  for (let k = 2; k <= 39; k++) assert.equal(r.proven[`voting:ed-${k}`], CUR.ed);
  assert.equal(c.total(), 3);
});

test("first use: one of the forty differs; the dialog is about that one only", async () => {
  const passwords = all(); passwords["voting:ed-5"] = "invented-console-ed-5";
  const c = counting(passwords);
  const ctx = { auth: c.auth, store: fresh(), guard: makeGuard(), mainValue: CUR.leadership };
  const r = await firstUse(ctx, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "refused");
  assert.deepEqual(r.keys, ["voting:ed-5"]);
  assert.equal(c.total(), 1);
});

async function seeded(passwords = all()) {
  const auth = fakeAuth({ passwords }), store = fresh(), guard = makeGuard();
  const r = await firstUse({ auth, store, guard, mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "saved");
  return { auth, guard, session: r.session, passwords };
}

test("one paused account: named, skipped for 5 minutes, the rest checked; two in a row stop the checks", async () => {
  const s = await seeded();
  let t = 1000;
  const guard = makeGuard({ now: () => t });
  s.auth.throttleOn = "voting:ed-7";
  const q = await quietCheck({ auth: s.auth, session: s.session, guard });
  assert.equal(q.stopped, null);
  assert.deepEqual(q.paused, ["voting:ed-7"]);
  assert.equal(q.results.filter((x) => x.ok).length, 44);
  assert.equal(pausedText(q.paused), "Motion Voting's ED account 7 is paused by Firebase after too many wrong passwords. This lifts by itself within about 5 minutes. Wait, then try again.");
  // not asked again while paused, by the quiet check or by Check
  s.auth.log.length = 0;
  await quietCheck({ auth: s.auth, session: s.session, guard });
  const pre = await checkFirst({ auth: s.auth, session: s.session, guard }, "ed");
  assert.ok(!s.auth.log.some((l) => l.includes("voting:ed-7")), s.auth.log.join(" | "));
  // a paused pool account is left behind, never a stop (rebuilt break-it R3)
  assert.equal(pre.ok, true);
  assert.deepEqual(pre.left, [{ key: "voting:ed-7", why: "throttled" }]);
  assert.equal(checkFailText("throttled", "hiring:committee"), `Nothing was changed. ${pausedText(["hiring:committee"])}`);
  // after 5 minutes it is asked again
  t += 5 * 60000 + 1;
  s.auth.throttleOn = null;
  const q2 = await quietCheck({ auth: s.auth, session: s.session, guard });
  assert.deepEqual(q2.paused, []);
  assert.ok(q2.results.every((x) => x.ok));
  // two neighbouring Motion Voting accounts paused (voters' wrong passwords): not this device
  const inner = s.auth.open;
  let pausedNow = [];
  s.auth.open = async (a, pw) => { if (pausedNow.includes(a.key)) throw Object.assign(new Error("t"), { code: "auth/too-many-requests" }); return inner(a, pw); };
  pausedNow = ["voting:ed-1", "voting:ed-2"];
  const g1 = makeGuard({ now: () => t });
  const q5 = await quietCheck({ auth: s.auth, session: s.session, guard: g1 });
  assert.equal(q5.stopped, null);
  assert.deepEqual(q5.paused, ["voting:ed-1", "voting:ed-2"]);
  // the same account paused twice is still one (review round 2)
  g1.notePaused("voting:ed-2"); g1.notePaused("voting:ed-2");
  assert.equal(g1.throttled, false);
  // three in a row, or two in a row in two tools: probably this device or network; every check stops
  pausedNow = ["voting:ed", "hiring:committee"];   // the role's own accounts are asked first, one after the other
  const g2 = makeGuard({ now: () => t });
  const q3 = await quietCheck({ auth: s.auth, session: s.session, guard: g2 });
  assert.equal(q3.stopped, "throttled");
  assert.ok(g2.throttled);
  // three pool accounts in a row are not this device (F322): one own account is asked, then the rest
  pausedNow = ["voting:ed-1", "voting:ed-2", "voting:ed-3"];
  const g3 = makeGuard({ now: () => t });
  s.auth.log.length = 0;
  const q4 = await quietCheck({ auth: s.auth, session: s.session, guard: g3 });
  assert.equal(q4.stopped, null);
  assert.deepEqual(q4.paused, pausedNow);
  assert.equal(s.auth.log.filter((l) => l === "open hiring:committee").length, 2, "the probe: Physician Hiring's ED account once more");
  assert.equal(checkFailText("throttled", "admin:leadership"), TEXT.throttled);
  t += 15 * 60000 + 1;
  assert.equal(g2.throttled, false, "the stop lifts after 15 minutes");
});

test("wording: the console names the email when a tool has several accounts of a role; stale counts the others", () => {
  assert.match(failureText({ code: "auth/user-disabled" }, "voting:ed"), /Users, ed@mgh-ed-voting\.invalid\)/);
  assert.match(failureText({ code: "auth/user-disabled" }, "voting:ed-3"), /Users, ed-3@mgh-ed-voting\.invalid\)/);
  assert.match(failureText({ code: "auth/user-disabled" }, "hiring:committee"), /Authentication, Users\), then/);
  assert.equal(staleText("voting:ed", 16), "Motion Voting's ED account doesn't accept the saved ED password. Neither do 16 other accounts. Someone may have changed it another way.");
  assert.equal(staleText("voting:ed", 1), "Motion Voting's ED account doesn't accept the saved ED password. Neither does 1 other account. Someone may have changed it another way.");
  const ed = accountsFor(["ed"]).map((a) => a.key);
  assert.equal(differText("ed", { "hiring:committee": "x" }), "Motion Voting and Physician Hiring have different ED passwords. Set one new ED password for both now.");
  assert.equal(differText("ed", Object.fromEntries(ed.filter((k) => k.startsWith("voting")).map((k) => [k, "x"]))),
    "Motion Voting and Physician Hiring have different ED passwords. Set one new ED password for both now.");
});

// each press: at most one wrong try per account (review round 4)
async function presses(passwords, answers) {
  const c = counting(passwords);
  const ctx = { auth: c.auth, store: fresh(), guard: makeGuard(), mainValue: CUR.leadership };
  let r = await firstUse(ctx, { ed: CUR.ed, guest: CUR.guest });
  const overrides = {}; let n = 1;
  for (;;) {
    assert.ok(Object.values(c.wrong).every((x) => x <= 1), `press ${n}: ${JSON.stringify(c.wrong)}`);
    if (r.outcome !== "refused") return { r, n };
    for (const k of Object.keys(c.wrong)) delete c.wrong[k];
    overrides[r.keys[0]] = answers[r.keys[0]];
    r = await firstUse(ctx, { ed: CUR.ed, guest: CUR.guest }, { overrides, proven: r.proven });
    n++;
    assert.ok(n < 8, "too many presses");
  }
}

test("round 3/4: first use with the tools on three values; one wrong try per account per press, then saved", async () => {
  const W = "invented-ed-other-w4", Z = "invented-ed-other-z5";
  const passwords = all();
  for (const k of ["voting:ed", "voting:ed-1", "voting:ed-39"]) passwords[k] = W;
  const answers = Object.fromEntries(Object.keys(passwords).map((k) => [k, passwords[k]]));
  const a = await presses(passwords, answers);
  assert.equal(a.r.outcome, "saved");
  // three values: W, Z and the form's (Physician Hiring's)
  const p2 = all();
  for (const k of ["voting:ed", "voting:ed-1"]) p2[k] = W;
  for (let k = 2; k <= 39; k++) p2[`voting:ed-${k}`] = Z;
  const b = await presses(p2, Object.fromEntries(Object.keys(p2).map((k) => [k, p2[k]])));
  assert.equal(b.r.outcome, "saved");
});

test("round 4: Finish while this device looks paused sends nothing and says wait 15 minutes", async () => {
  const { startChange, finishChange, makeGuard: mg, failureText: ft, TEXT: T } = await import("../../core.js");
  const s = await seeded();
  let t = 1000;
  const g = mg({ now: () => t });
  const inner = s.auth.open;
  let sent = 0;
  s.auth.open = async (a, pw) => { sent++; return inner(a, pw); };
  const ctx = { auth: s.auth, session: s.session, guard: g, now: () => "2026-12-12T12:00:00.000Z" };
  await startChange(ctx, "ed", "invented-ed-new-77");
  // paused in a row in two tools: the guard's stop
  g.notePaused("voting:ed"); g.notePaused("hiring:committee");
  assert.ok(g.throttled);
  sent = 0;
  const f = await finishChange(ctx);
  assert.equal(f.ok, false);
  assert.equal(sent, 0, "signed in while this device looked paused");
  assert.equal(ft(f.error, f.failedAt), T.throttled);
  // after the stop, Finish finishes
  t += 15 * 60000 + 1;
  const f2 = await finishChange(ctx);
  assert.equal(f2.ok, true, f2.error && f2.error.message);
});

test("round 3: the check after a change stops signing in once this device looks paused", async () => {
  const { verify, makeGuard: mg, guarded: gd } = await import("../../core.js");
  const auth = fakeAuth({ passwords: all() });
  const inner = auth.open;
  let sent = 0, device = false;
  auth.open = async (a, pw) => { sent++; if (device) throw Object.assign(new Error("t"), { code: "auth/too-many-requests" }); device = true; return inner(a, pw); };
  const g = mg();
  const bad = await verify(gd(auth, g), ["ed"], { ed: { value: CUR.ed } }, g);
  assert.equal(bad.length, 40);   // ed@ took it, then everything is paused: three pool accounts, the probe, then nothing
  assert.equal(sent, 5);   // ed@, the three pool accounts that answered "paused", and the probe of ed@
  assert.ok(g.throttled);
});

test("round 5: a new change while this device looks paused sends nothing and starts nothing", async () => {
  const { changePassword, makeGuard: mg, failureText: ft, TEXT: T } = await import("../../core.js");
  const s = await seeded();
  const g = mg();
  const inner = s.auth.open;
  let sent = 0;
  s.auth.open = async (a, pw) => { sent++; return inner(a, pw); };
  g.notePaused("voting:ed"); g.notePaused("hiring:committee");
  const r = await changePassword({ auth: s.auth, session: s.session, guard: g, now: () => "2026-12-12T12:00:00.000Z" }, "guest", "invented-guest-new-88");
  assert.equal(r.ok, false);
  assert.equal(sent, 0);
  assert.equal(s.session.content.pending, null);
  assert.equal(ft(r.error, r.failedAt), T.throttled);
});
