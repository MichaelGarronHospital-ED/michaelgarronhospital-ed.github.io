// Break-it v2 review, round 8 (Dec 2026): first use and recovery ask the own
// ED accounts before any extra one, and an own account's refusal counts as an
// answer for the F322 probe. Three paused extra accounts then never stop this
// device for 15 minutes, and no message names an extra account that is not
// paused. Every value is invented; nothing here signs in anywhere real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { firstUse, makeGuard, guarded, checkFailText, ACCOUNTS, TEXT } from "../../core.js";
import { makeStore } from "../../store.js";
import { CUR, all, fakeAuth, memFirestore } from "./fakes.mjs";

const X = "invented-ed-other-81", TYPO = "invented-typo-ed-99";
const PAUSED = ["voting:ed-1", "voting:ed-2", "voting:ed-3"];

// ed-1, ed-2 and ed-3 paused by Firebase (anyone can do that from the public sign-in page)
function setup(change = () => {}) {
  const passwords = all();
  change(passwords);
  const base = fakeAuth({ passwords });
  const sent = {};
  const auth = { ...base, async open(a, pw) {
    sent[a.key] = (sent[a.key] || 0) + 1;
    if (PAUSED.includes(a.key)) throw Object.assign(new Error("x"), { code: "auth/too-many-requests" });
    return base.open(a, pw);
  } };
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const guard = makeGuard();
  return { passwords, auth, sent, guard, mem, ctx: { auth, store, guard, mainValue: CUR.leadership } };
}

test("recovery: voting ed@ on another value and three extra ED accounts paused: the dialog asks about ed@, no device stop", async () => {
  const s = setup((p) => { p["voting:ed"] = X; });
  const typed = { ed: CUR.ed, guest: CUR.guest };
  let r = await firstUse(s.ctx, typed);
  assert.equal(r.outcome, "refused", JSON.stringify(r));
  assert.deepEqual(r.keys, ["voting:ed"]);
  assert.equal(s.guard.throttled, false, "no 15-minute stop");
  assert.equal(s.sent["voting:ed-4"], 1, "account 4 answered once");
  // the dialog's answer for ed@
  r = await firstUse(s.ctx, typed, { overrides: { "voting:ed": X }, proven: r.proven });
  assert.equal(r.outcome, "saved", JSON.stringify(r));
  assert.deepEqual(r.left, PAUSED, "the paused ones are left behind, named");
  assert.deepEqual(r.differ, { ed: { "voting:ed": X } });
  assert.equal(s.guard.throttled, false);
});

test("first use: a typo in the ED field and three extra ED accounts paused: the form says so, no device stop", async () => {
  const s = setup();
  const r = await firstUse(s.ctx, { ed: TYPO, guest: CUR.guest });
  assert.equal(r.outcome, "form-wrong", JSON.stringify(r));
  assert.equal(r.role, "ed");
  assert.equal(s.guard.throttled, false, "no 15-minute stop");
  // both own accounts, the next extra one and Motion Voting's last (the typo rule)
  for (const k of ["voting:ed", "hiring:committee", "voting:ed-4", "voting:ed-39"]) assert.equal(s.sent[k], 1, k);
  assert.equal(s.sent["voting:ed-5"] || 0, 0);
  // the right value typed next: saved, the paused ones left behind
  const r2 = await firstUse(s.ctx, { ed: CUR.ed, guest: CUR.guest }, { proven: r.proven });
  assert.equal(r2.outcome, "saved", JSON.stringify(r2));
  assert.deepEqual(r2.left, PAUSED);
  assert.equal(s.guard.throttled, false);
});

test("recovery: both own ED accounts changed outside, three extra ones paused: the dialog asks about ed@, no device stop", async () => {
  const s = setup((p) => { p["voting:ed"] = X; p["hiring:committee"] = X; });
  let r = await firstUse(s.ctx, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "refused", JSON.stringify(r));
  assert.deepEqual(r.keys, ["voting:ed", "hiring:committee"]);
  assert.equal(s.guard.throttled, false);
  r = await firstUse(s.ctx, { ed: CUR.ed, guest: CUR.guest }, { overrides: { "voting:ed": X }, proven: r.proven });
  assert.equal(r.outcome, "saved", JSON.stringify(r));
  assert.deepEqual(r.left, PAUSED);
});

test("first use while this device is stopped (the guard's 15 minutes): said as this device, never as one account", async () => {
  const s = setup();
  s.guard.probeFailed();
  const r = await firstUse(s.ctx, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "throttled", JSON.stringify(r));
  assert.equal(checkFailText(r.outcome, r.key), TEXT.throttled);
  assert.deepEqual(s.sent, {}, "nothing was sent");
});

test("the probe still stops this device when no own account ever answered in this tab (unchanged)", async () => {
  const s = setup();
  const ad = guarded(s.auth, s.guard);
  for (const k of PAUSED) await assert.rejects(ad.open(ACCOUNTS.find((a) => a.key === k), CUR.ed), (e) => !e.device);
  await assert.rejects(ad.open(ACCOUNTS.find((a) => a.key === "voting:ed-4"), CUR.ed), (e) => !!e.device);
  assert.equal(s.guard.throttled, true);
});

test("first use with three extra ED accounts paused and every own account right: saved, the three left behind", async () => {
  const s = setup();
  const r = await firstUse(s.ctx, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "saved", JSON.stringify(r));
  assert.deepEqual(r.left, PAUSED);
  assert.equal(s.guard.throttled, false);
});
