// Break-it v2 review, round 4 (Dec 2026): the F322 probe never sends an own ED
// account a value it refused in this tab (and a probe with nothing left to send
// is not a device pause), and an extra ED account left behind because it is
// switched off stays named on the ED row after Finish without it. Every value
// is invented; nothing here signs in anywhere real.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNTS, quietCheck, changePassword, finishChange, finishWithout, makeGuard, guarded, firstUse, leftText, withoutText,
} from "../../core.js";
import { makeStore } from "../../store.js";
import { CUR, NEXT, all, fakeAuth, memFirestore } from "./fakes.mjs";

const POOL = ACCOUNTS.filter((a) => a.n).map((a) => a.key);
const byKey = (k) => ACCOUNTS.find((a) => a.key === k);
const OUTSIDE = "invented-ed-reset-outside-41";
let tick = 0;
const now = () => new Date(Date.UTC(2026, 11, 13, 12, 0, tick++)).toISOString();

// counts every sign-in and every wrong one, per account; paused: accounts Firebase pauses
async function seeded(opts = {}) {
  const passwords = all();
  const auth = fakeAuth({ passwords, ...opts });
  const sent = {}, wrong = {}, paused = new Set(), inner = auth.open;
  auth.open = async (a, pw) => {
    sent[a.key] = (sent[a.key] || 0) + 1;
    if (paused.has(a.key)) throw Object.assign(new Error("x"), { code: "auth/too-many-requests" });
    try { return await inner(a, pw); } catch (e) { wrong[a.key] = (wrong[a.key] || 0) + 1; throw e; }
  };
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const r = await firstUse({ auth, store, guard: makeGuard(), mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "saved");
  const reset = () => { for (const k of Object.keys(sent)) delete sent[k]; for (const k of Object.keys(wrong)) delete wrong[k]; };
  reset();
  const s = { auth, passwords, sent, wrong, paused, reset, session: r.session, guard: makeGuard() };
  s.ctx = () => ({ auth: s.auth, session: s.session, guard: s.guard, now });
  return s;
}

// ---------------------------------------------------------------- F322: the probe
test("F322 probe: a lost answer on hiring committee@, then Finish with every pool account paused: one wrong try there at most, no stop", async () => {
  const s = await seeded({ loseAnswerOn: "hiring:committee" });
  const r = await changePassword(s.ctx(), "ed", NEXT.ed);
  assert.equal(r.stage, "change");
  assert.equal(s.passwords["hiring:committee"], NEXT.ed, "the update went through; only its answer was lost");
  s.reset();
  for (const k of POOL) s.paused.add(k);
  const f = await finishChange(s.ctx());
  assert.ok((s.wrong["hiring:committee"] || 0) <= 1, `hiring committee@ wrong tries in one press: ${s.wrong["hiring:committee"]}`);
  assert.equal(s.guard.throttled, false, "paused pool accounts alone never stop this device");
  assert.equal(f.stage, "partial", f.error && f.error.message);
  assert.equal(s.passwords["hiring:committee"], NEXT.ed);
});

test("F322 probe: nine pool accounts paused in a row: the refused value is not sent to hiring committee@ again", async () => {
  const s = await seeded({ loseAnswerOn: "hiring:committee" });
  await changePassword(s.ctx(), "ed", NEXT.ed);
  s.reset();
  for (const k of POOL.slice(10, 19)) s.paused.add(k);
  await finishChange(s.ctx());
  assert.ok((s.wrong["hiring:committee"] || 0) <= 1, `wrong tries: ${s.wrong["hiring:committee"]}`);
  assert.equal(s.guard.throttled, false);
});

test("F322 probe: an own account reset outside while the page is open, then three pool accounts paused: no device stop", async () => {
  const s = await seeded();
  const q1 = await quietCheck(s.ctx(), { roles: ["ed"] });   // hiring committee@ takes the saved value here
  assert.deepEqual(q1.stale, {});
  s.passwords["hiring:committee"] = OUTSIDE;                    // reset outside the page
  for (const k of POOL.slice(0, 3)) s.paused.add(k);
  s.reset();
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.equal(q.stopped, null);
  assert.equal(s.guard.throttled, false);
  assert.deepEqual(q.stale, { ed: ["hiring:committee"] });
  assert.deepEqual(q.paused, POOL.slice(0, 3));
  assert.equal(s.wrong["hiring:committee"], 1, "asked once, by the check itself; the probe asks ed@");
  assert.equal(s.sent["voting:ed"], 2, "the check, then the probe");
});

test("F322 probe: both own accounts on values refused in this tab: the pool accounts are only named, nothing stops", async () => {
  const s = await seeded();
  await quietCheck(s.ctx(), { roles: ["ed"] });              // both own accounts take the saved value
  s.passwords["voting:ed"] = OUTSIDE; s.passwords["hiring:committee"] = OUTSIDE;
  const ad = guarded(s.auth, s.guard);
  const ask = async (k) => { const x = await ad.open(byKey(k), CUR.ed); await ad.close(x); };
  for (const k of ["voting:ed", "hiring:committee"]) await assert.rejects(ask(k));   // each refuses what it took
  s.reset();
  // the probe now has nothing it may send: the pool account after three paused ones is asked
  for (const k of POOL.slice(0, 3)) s.paused.add(k);
  for (const k of POOL.slice(0, 3)) await assert.rejects(ask(k), (e) => !e.device);
  await ask(POOL[3]);
  assert.equal(s.guard.throttled, false);
  assert.equal(s.sent["voting:ed"] || 0, 0);
  assert.equal(s.sent["hiring:committee"] || 0, 0);
  assert.equal(s.sent[POOL[3]], 1);
});

test("F322 probe: with no value known for any own account it still stops (unchanged)", async () => {
  const s = await seeded();
  for (const k of POOL.slice(0, 3)) s.paused.add(k);
  const ad = guarded(s.auth, s.guard);
  for (const k of POOL.slice(0, 3)) await assert.rejects(ad.open(byKey(k), CUR.ed), (e) => !e.device);
  await assert.rejects(ad.open(byKey(POOL[3]), CUR.ed), (e) => !!e.device);
  assert.equal(s.guard.throttled, true);
});

// ---------------------------------------------------------------- switched off, then Finish without it
test("a switched-off extra ED account left behind by a change is still named on the ED row after Finish without it", async () => {
  const s = await seeded();
  s.auth.disabled.add("voting:ed-7");
  const r = await changePassword(s.ctx(), "ed", NEXT.ed);
  assert.equal(r.stage, "partial");
  assert.deepEqual(r.left, [{ key: "voting:ed-7", why: "disabled" }]);
  const w = await finishWithout(s.ctx());
  assert.ok(!w || w.ok !== false, JSON.stringify(w && w.error && w.error.message));
  assert.match(withoutText(["voting:ed-7"], true), /The ED row names it/);
  s.guard = makeGuard();   // a later page open
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.left, { ed: ["voting:ed-7"] });
  assert.deepEqual(q.stale, {});
  assert.equal(q.stopped, null);
  // the row's words fit a switched-off account, and the repair switches it back on
  assert.match(leftText(q.left.ed), /switched off/);
  assert.match(leftText(q.left.ed), /add-ed-accounts\.py --apply --from-file/);
  // remembered by the page: not asked again, still named
  s.reset();
  const q2 = await quietCheck(s.ctx(), { roles: ["ed"], left: q.left.ed });
  assert.deepEqual(q2.left, { ed: ["voting:ed-7"] });
  assert.equal(s.sent["voting:ed-7"] || 0, 0);
});

test("a switched-off extra ED account is named on the ED row even with no change (someone switched it off)", async () => {
  const s = await seeded();
  s.auth.disabled.add("voting:ed-12");
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.left, { ed: ["voting:ed-12"] });
  assert.deepEqual(q.stale, {});
  assert.deepEqual(q.paused, []);
});
