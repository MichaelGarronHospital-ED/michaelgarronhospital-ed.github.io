// Break-it, rebuilt (Dec 2026): Motion Voting's thirty-nine extra ED accounts
// (the pool) never decide whether the saved ED password is in use. Only the
// role's own accounts do (voting ed@ and Physician Hiring's); a pool account is
// sent the saved value only after one of them took it in the same run, and one
// that refuses is "left behind": named, never stale, never a reason to switch
// Change off. Plus the smaller break-it fixes (F399, F253, F114, F322, F252).
// Every value is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  ACCOUNTS, accountsFor, isPool, quietCheck, changePassword, finishChange, canCancel, canLeaveBehind, finishWithout,
  shownValue, pendingText, partialText, leftText, leftButton, withoutText, withoutLabel, keepOpenText, checkTyped,
  converge, validateNew, validateCurrent, plainChars, gateWrong, gateWrongText, makeGate, GATE_WAITS, makeGuard,
  firstUse, blockedBy, preflight, TEXT,
} from "../../core.js";
import { makeStore } from "../../store.js";
import { CUR, NEXT, all, fakeAuth, memFirestore } from "./fakes.mjs";

const POOL = ACCOUNTS.filter((a) => a.n).map((a) => a.key);
const OWN_ED = ["voting:ed", "hiring:committee"];
const OUTSIDE = "invented-ed-outside-77";
let tick = 0;
const now = () => new Date(Date.UTC(2026, 11, 13, 12, 0, tick++)).toISOString();

// counts every sign-in and every wrong one, per account
function counting(passwords, opts = {}) {
  const auth = fakeAuth({ passwords, ...opts }), sent = {}, wrong = {}, inner = auth.open;
  auth.open = async (a, pw) => {
    sent[a.key] = (sent[a.key] || 0) + 1;
    try { return await inner(a, pw); } catch (e) { wrong[a.key] = (wrong[a.key] || 0) + 1; throw e; }
  };
  const poolSent = () => POOL.reduce((n, k) => n + (sent[k] || 0), 0);
  const reset = () => { for (const k of Object.keys(sent)) delete sent[k]; for (const k of Object.keys(wrong)) delete wrong[k]; };
  return { auth, sent, wrong, poolSent, reset };
}
async function seeded(opts = {}) {
  const passwords = all();
  const c = counting(passwords, opts);
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const r = await firstUse({ auth: c.auth, store, guard: makeGuard(), mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "saved");
  c.reset();
  const s = { ...c, passwords, store, session: r.session, guard: makeGuard() };
  s.ctx = () => ({ auth: s.auth, session: s.session, guard: s.guard, now });
  return s;
}
const setRole = (passwords, role, v) => { for (const a of accountsFor([role])) if (!a.main) passwords[a.key] = v; };

// ---------------------------------------------------------------- R1, R2: the quiet check
test("a stale saved ED value reaches no pool account: the own accounts decide, both named", async () => {
  const s = await seeded();
  setRole(s.passwords, "ed", OUTSIDE);         // changed outside this page, every account
  const q = await quietCheck(s.ctx());
  assert.equal(s.poolSent(), 0, JSON.stringify(s.sent));
  assert.deepEqual(q.stale, { ed: OWN_ED });
  assert.deepEqual(q.left, {});
  assert.equal(s.wrong["voting:ed"], 1);
  assert.equal(s.wrong["hiring:committee"], 1);
});

test("own accounts that don't answer: the pool is not asked, and the row is not called stale", async () => {
  const s = await seeded();
  s.auth.disabled.add("voting:ed"); s.auth.disabled.add("hiring:committee");
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.equal(s.poolSent(), 0);
  assert.deepEqual(q.stale, {});
  assert.deepEqual(q.left, {});
});

test("one own account takes the saved value, the other refuses: stale as before, and the pool is asked", async () => {
  const s = await seeded();
  s.passwords["hiring:committee"] = OUTSIDE;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.stale, { ed: ["hiring:committee"] });
  assert.equal(s.poolSent(), 39);
});

test("pool accounts changed outside the page are left behind: named, never stale; a remembered one is not asked", async () => {
  const s = await seeded();
  s.passwords["voting:ed-3"] = OUTSIDE; s.passwords["voting:ed-7"] = OUTSIDE;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.stale, {});
  assert.deepEqual(q.left, { ed: ["voting:ed-3", "voting:ed-7"] });
  assert.equal(blockedBy(s.session.content, "ed"), null, "Change stays on");
  assert.equal(leftText(q.left.ed), "Motion Voting's ED accounts 3 and 7 do not take the saved password: they were changed outside this page or switched off, or a change left them behind. Repair: add-ed-accounts.py --apply --from-file (it also switches an account back on), see RUNBOOK. Then press Check them again.");
  assert.equal(leftButton(["voting:ed-3"]), "Check it again");
  // the page remembers them (keys only) and passes them in: not asked again
  s.reset();
  const s2 = { ...s, guard: makeGuard() };      // a new page load: nothing in memory but the keys
  const q2 = await quietCheck({ auth: s.auth, session: s.session, guard: s2.guard }, { roles: ["ed"], left: q.left.ed });
  assert.equal(s.sent["voting:ed-3"] || 0, 0);
  assert.equal(s.sent["voting:ed-7"] || 0, 0);
  assert.deepEqual(q2.left, { ed: ["voting:ed-3", "voting:ed-7"] });
});

// ---------------------------------------------------------------- R1, R2: Check first and the stale flow
test("Change with a stale saved ED value: Check stops on an own account, no pool account is sent anything", async () => {
  const s = await seeded();
  setRole(s.passwords, "ed", OUTSIDE);
  const r = await changePassword(s.ctx(), "ed", NEXT.ed);
  assert.equal(r.stage, "check");
  assert.equal(s.poolSent(), 0);
  assert.equal(s.session.content.pending, null);
});

test("Check with both own accounts on another value (from): the pool is not sent the saved value, it is left unasked", async () => {
  const c = counting(all());
  for (const k of OWN_ED) c.auth.passwords[k] = OUTSIDE;
  const pre = await preflight(c.auth, ["ed"], CUR, { "voting:ed": OUTSIDE, "hiring:committee": OUTSIDE });
  assert.equal(pre.ok, true);
  assert.equal(c.poolSent(), 0);
  assert.equal(pre.left.length, 39);
  assert.ok(pre.left.every((x) => x.why === "unasked"));
});

test("the stale flow: a pool account that takes neither value is left out, never a dialog of its own", async () => {
  const s = await seeded();
  setRole(s.passwords, "ed", OUTSIDE); s.passwords["voting:ed-4"] = "invented-something-else-8";
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  const status = Object.fromEntries(q.results.map((x) => [x.key, x.ok ? "ok" : x.why]));
  s.reset();
  const t = await checkTyped(s.ctx(), "ed", "voting:ed", OUTSIDE, { status });
  assert.equal(t.outcome, "save");
  assert.ok(!("voting:ed-4" in t.known));
  // ed-4 got the typed value once, then the saved one once: the other extra
  // accounts took the typed value, so ed-4 might still be on the old one
  // (break-it v2 round 9, review13.test.mjs). Two tries, as everywhere.
  assert.equal(s.sent["voting:ed-4"], 2);
});

// ---------------------------------------------------------------- R3: the change
test("a pool account changed outside: the change goes on, it is skipped and named, Cancel is off", async () => {
  const s = await seeded();
  s.passwords["voting:ed-5"] = OUTSIDE;
  const r = await changePassword(s.ctx(), "ed", NEXT.ed);
  assert.equal(r.stage, "partial", JSON.stringify(r.error && r.error.code));
  assert.deepEqual(r.left, [{ key: "voting:ed-5", why: "refused" }]);
  for (const a of accountsFor(["ed"])) assert.equal(s.passwords[a.key], a.key === "voting:ed-5" ? OUTSIDE : NEXT.ed, a.key);
  assert.equal(s.wrong["voting:ed-5"], 1, "one wrong try for this press");
  const p = s.session.content.pending;
  assert.deepEqual(p.skipped, ["voting:ed-5"]);
  assert.equal(canCancel(s.session), false);
  assert.equal(canLeaveBehind(s.session), true);
  assert.equal(shownValue(s.session.content, "ed"), NEXT.ed, "Show and Copy give the new one");
  assert.equal(shownValue(s.session.content, "guest"), CUR.guest);
  assert.match(pendingText(s.session.content), /Every account but Motion Voting's ED account 5 has the new password/);
  assert.match(partialText(r.left), /^Motion Voting's ED account 5 was left behind: it was changed outside this page\. To repair it, first press Finish without it, then run add-ed-accounts\.py --apply --from-file/);
  // the quiet check while it is pending asks no pool account
  s.reset();
  await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.equal(s.poolSent(), 0);
});

test("Finish tries a skipped account at most once per press, never with a value it refused in this tab", async () => {
  const s = await seeded();
  s.passwords["voting:ed-5"] = OUTSIDE;
  await changePassword(s.ctx(), "ed", NEXT.ed);
  // the same tab: the old value was refused here, so only the new one is sent
  s.reset();
  let r = await finishChange(s.ctx());
  assert.equal(r.stage, "partial");
  assert.equal(s.sent["voting:ed-5"], 1);
  // again in the same tab: the new value once more (it may have been repaired), never the old one
  s.reset();
  r = await finishChange(s.ctx());
  assert.equal(r.stage, "partial");
  assert.equal(s.sent["voting:ed-5"], 1);
  // another tab (a new guard): new, then old, and no more
  s.reset();
  const other = { auth: s.auth, session: s.session, guard: makeGuard(), now };
  r = await finishChange(other);
  assert.equal(r.stage, "partial");
  assert.ok(s.wrong["voting:ed-5"] <= 2);
  assert.equal(s.sent["voting:ed-5"], 2);
  // repaired with the new value: Finish ends the change
  s.passwords["voting:ed-5"] = NEXT.ed;
  s.reset();
  r = await finishChange(other);
  assert.equal(r.ok, true);
  assert.equal(s.wrong["voting:ed-5"] || 0, 0);
  assert.equal(s.session.content.roles.ed, NEXT.ed);
  assert.equal(s.session.content.pending, null);
});

test("Finish without them: saves the new value; the quiet check then names the account left behind", async () => {
  const s = await seeded();
  s.passwords["voting:ed-5"] = OUTSIDE;
  await changePassword(s.ctx(), "ed", NEXT.ed);
  await finishWithout(s.ctx());
  assert.equal(s.session.content.roles.ed, NEXT.ed);
  assert.equal(s.session.content.pending, null);
  s.reset();
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.left, { ed: ["voting:ed-5"] });
  assert.deepEqual(q.stale, {});
  assert.equal(s.sent["voting:ed-5"], 1, "the new saved value, once an own account took it");
  s.reset();
  const q2 = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q2.left, { ed: ["voting:ed-5"] });
  assert.equal(s.sent["voting:ed-5"] || 0, 0, "refused here already: not asked again");
  assert.equal(withoutLabel(["voting:ed-5"]), "Finish without it");
  assert.match(withoutText(["voting:ed-5"]), /^This saves the new ED password here/);
  // with nothing left behind it can't be used
  const t = await seeded();
  await assert.rejects(finishWithout(t.ctx()), /Finish this change first/);
});

test("a paused or switched-off pool account is skipped and named; the others change; not a device stop", async () => {
  const s = await seeded();
  s.auth.throttleOn = "voting:ed-9";
  s.auth.disabled.add("voting:ed-12");
  const r = await changePassword(s.ctx(), "ed", NEXT.ed);
  assert.equal(r.stage, "partial");
  assert.deepEqual(r.left.map((x) => [x.key, x.why]).sort(), [["voting:ed-12", "disabled"], ["voting:ed-9", "throttled"]]);
  assert.equal(s.guard.throttled, false);
  assert.equal(s.passwords["hiring:committee"], NEXT.ed);
  const text = partialText(r.left);
  assert.match(text, /Motion Voting's ED account 9 was left behind: Firebase paused it/);
  assert.match(text, /Motion Voting's ED account 12 was left behind: it is switched off/);
});

test("a pool account changed, then paused before the check: Finish leaves it behind, and it can be finished without", async () => {
  const s = await seeded();
  const inner = s.auth.update;
  s.auth.update = async (x, v) => { await inner(x, v); if (x.key === "voting:ed-7") s.auth.throttleOn = "voting:ed-7"; };
  let r = await changePassword(s.ctx(), "ed", NEXT.ed);
  assert.equal(r.stage, "verify");
  assert.deepEqual(s.session.content.pending.unsure, ["voting:ed-7"]);
  assert.equal(canLeaveBehind(s.session), false, "not confirmed yet");
  r = await finishChange(s.ctx());
  assert.equal(r.stage, "partial");
  assert.deepEqual(r.left, [{ key: "voting:ed-7", why: "throttled" }]);
  assert.deepEqual(s.session.content.pending.unsure, []);
  assert.equal(s.guard.throttled, false);
  assert.equal(canLeaveBehind(s.session), true);
});

test("left behind, then stopped by a lost connection: Show and Copy keep the old value, no Finish without", async () => {
  const s = await seeded({ failUpdateOn: "voting:ed-20" });
  s.passwords["voting:ed-3"] = OUTSIDE;
  const r = await changePassword(s.ctx(), "ed", NEXT.ed);
  assert.equal(r.stage, "change");
  assert.equal(r.failedAt, "voting:ed-20");
  assert.deepEqual(s.session.content.pending.skipped, ["voting:ed-3"]);
  assert.equal(shownValue(s.session.content, "ed"), CUR.ed);
  assert.equal(canLeaveBehind(s.session), false);
  assert.equal(canCancel(s.session), false);
  assert.match(pendingText(s.session.content), /Motion Voting's ED account 3 was left behind\.$/);
});

test("a lost connection on a pool account, or a problem on an own account, still stops the run", async () => {
  let s = await seeded({ failUpdateOn: "voting:ed-4" });
  let r = await changePassword(s.ctx(), "ed", NEXT.ed);
  assert.equal(r.stage, "change");
  assert.equal(r.failedAt, "voting:ed-4");
  assert.equal(s.passwords["hiring:committee"], CUR.ed);
  s = await seeded({ failUpdateOn: "hiring:committee" });
  r = await changePassword(s.ctx(), "ed", NEXT.ed);
  assert.equal(r.stage, "change");
  assert.equal(r.failedAt, "hiring:committee");
});

// ---------------------------------------------------------------- F114, F322
test("F114: an account still to change that refuses the old value but takes the new one is done, not stuck", async () => {
  const c = counting({ "voting:ed-2": NEXT.ed });
  const a = ACCOUNTS.find((x) => x.key === "voting:ed-2");
  assert.equal(await converge(c.auth, a, CUR.ed, NEXT.ed, "todo"), "already");
  assert.equal(c.wrong["voting:ed-2"], 1);
});

test("F322: three pool accounts paused, then the probe account paused too: this device is paused, nothing more is sent", async () => {
  const s = await seeded();
  const paused = new Set(["voting:ed-1", "voting:ed-2", "voting:ed-3", "hiring:committee"]);
  let probeOn = false;
  const inner = s.auth.open;
  s.auth.open = async (a, pw) => {
    if (paused.has(a.key) && (a.key !== "hiring:committee" || probeOn)) { s.sent[a.key] = (s.sent[a.key] || 0) + 1; throw Object.assign(new Error("x"), { code: "auth/too-many-requests" }); }
    if (a.key === "hiring:committee") probeOn = true;   // its first sign-in (own account, in the check) answers
    return inner(a, pw);
  };
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.equal(q.stopped, "throttled");
  assert.equal(s.guard.throttled, true);
  assert.equal(s.sent["voting:ed-4"] || 0, 0);
});

// ---------------------------------------------------------------- F399, F54
test("F399: a new password uses plain characters only; the current one is not checked for that", () => {
  for (const bad of ["copper--kettle 55", "copper “kettle” 55", "copper  kettle 55", "copper kettle...", "café kettle 55", "it's kettle 55"]) {
    assert.equal(plainChars(bad), false, bad);
    const errs = validateNew(["ed"], CUR, { ed: { value: bad, repeat: bad } });
    assert.ok(errs.some((e) => /plain keyboard symbols/.test(e)), bad);
  }
  assert.equal(plainChars("copper kettle 55!"), true);
  assert.deepEqual(validateNew(["ed"], CUR, { ed: { value: "copper kettle 55!", repeat: "copper kettle 55!" } }), []);
  assert.deepEqual(validateCurrent(["ed"], { ed: "it's “old”" }), []);
  assert.match(TEXT.hint, /^At least 6 characters\. Three or four plain words work well/);
});

// ---------------------------------------------------------------- F253: the gate
test("F253: the gate waits 30 seconds, then 2 minutes, then 10; a value refused a moment ago is held back", () => {
  const box = {}; const ls = { get: (k) => box[k] || null, set: (k, v) => { box[k] = v; }, del: (k) => { delete box[k]; } };
  let t = 1e9;
  const three = () => [gateWrong(ls, t++), gateWrong(ls, t++), gateWrong(ls, t++)];
  assert.deepEqual(three(), [0, 0, 30000]);
  assert.deepEqual(three(), [0, 0, 120000]);
  assert.deepEqual(three(), [0, 0, 600000]);
  assert.deepEqual(three(), [0, 0, 600000]);
  t += 71 * 60000;   // an hour after the last wait ends starts over
  assert.deepEqual(three(), [0, 0, 30000]);
  assert.deepEqual(GATE_WAITS, [30000, 120000, 600000]);
  assert.equal(gateWrongText(0), "Incorrect password. This page needs the Admin password.");
  assert.match(gateWrongText(120000), /wait 2 minutes before trying again\. Wrong tries also pause Patient Hub statistics\.$/);
  let n = 0;
  const g = makeGate({ now: () => n });
  g.refused("invented-gate-1");
  assert.equal(g.held("invented-gate-1"), true);
  assert.equal(g.held("invented-gate-2"), false);
  n = 60001;
  assert.equal(g.held("invented-gate-1"), false, "only a minute: the Admin password may be changing to it");
  g.refused("invented-gate-1"); g.clear();
  assert.equal(g.held("invented-gate-1"), false);
});

// ---------------------------------------------------------------- F252: keep the screen on
test("F252: the page asks to keep the screen on while a change runs, and the words say so", () => {
  assert.equal(keepOpenText("ed"), "Keep the screen on and this page in front until it says Done (about 3 minutes).");
  assert.equal(keepOpenText("guest"), "Keep the screen on and this page in front until it says Done.");
  const app = fs.readFileSync(new URL("../../app.js", import.meta.url), "utf8");
  assert.match(app, /navigator\.wakeLock\.request\("screen"\)/);
  assert.match(app, /finally \{[^}]*letSleep\(\)/);
});

test("isPool: only Motion Voting's thirty-nine extra ED accounts", () => {
  assert.equal(POOL.length, 39);
  assert.equal(isPool("voting:ed"), false);
  assert.equal(isPool("hiring:committee"), false);
  assert.equal(isPool("voting:ed-39"), true);
});
