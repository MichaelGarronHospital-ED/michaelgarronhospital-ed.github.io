// Break-it v2 review, second pass (Dec 2026): the X == Y outside reset, first
// use with an extra ED account left behind, the partial step's repair order and
// the docs' count of wrong tries. Every value is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACCOUNTS, quietCheck, checkTyped, changePassword, finishWithout, makeGuard, firstUse, differText, partialText,
  shownValue, firstUseCanLeave, firstUseLeaveLabel, firstUseAskText,
} from "../../core.js";
import { makeStore } from "../../store.js";
import { CUR, NEXT, all, fakeAuth, memFirestore } from "./fakes.mjs";

const POOL = ACCOUNTS.filter((a) => a.n).map((a) => a.key);
const X = "invented-ed-console-x-31";
let tick = 0;
const now = () => new Date(Date.UTC(2026, 11, 13, 12, 0, tick++)).toISOString();

function counted(passwords) {
  const auth = fakeAuth({ passwords }), wrong = {}, inner = auth.open;
  auth.open = async (a, pw) => { try { return await inner(a, pw); } catch (e) { wrong[a.key] = (wrong[a.key] || 0) + 1; throw e; } };
  return { auth, wrong };
}

async function seeded() {
  const passwords = all();
  const { auth, wrong } = counted(passwords);
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const r = await firstUse({ auth, store, guard: makeGuard(), mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "saved");
  for (const k of Object.keys(wrong)) delete wrong[k];
  const s = { auth, passwords, wrong, mem, session: r.session, guard: makeGuard() };
  s.ctx = () => ({ auth: s.auth, session: s.session, guard: s.guard, now });
  return s;
}

// Finding 3: both own ED accounts reset to the SAME value X outside the page,
// the extra accounts still on the saved value. Type the one in use must not
// save X: the extra accounts were never sent the saved value, so nothing says
// they are left behind. It opens Change instead, and the change moves all 41.
test("both own ED accounts reset to the same value: Type the one in use opens Change, and the change moves every account", async () => {
  const s = await seeded();
  s.passwords["voting:ed"] = X; s.passwords["hiring:committee"] = X;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.stale, { ed: ["voting:ed", "hiring:committee"] });
  const status = Object.fromEntries(q.results.map((x) => [x.key, x.ok ? "ok" : x.why]));
  const t = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status });
  assert.equal(t.outcome, "differ");
  assert.deepEqual(t.from, { "voting:ed": X, "hiring:committee": X });
  assert.equal(differText("ed", t.from), "Not all of Motion Voting's ED accounts have the same password. Set one new ED password for every tool now.");
  assert.equal(s.session.content.roles.ed, CUR.ed, "nothing saved");
  for (const k of Object.keys(s.wrong)) delete s.wrong[k];
  const r = await changePassword(s.ctx(), "ed", NEXT.ed, { from: t.from, left: q.left.ed || [] });
  assert.equal(r.ok, true, JSON.stringify({ stage: r.stage, left: r.left && r.left.length }));
  for (const k of ["voting:ed", "hiring:committee", ...POOL]) assert.equal(s.passwords[k], NEXT.ed, k);
  assert.equal(POOL.reduce((n, k) => n + (s.wrong[k] || 0), 0), 0, "a pool account was sent a value it doesn't take");
  assert.equal(s.session.content.roles.ed, NEXT.ed);
  assert.equal(s.session.content.pending, null);
});

test("every ED account reset to the same value outside: Type the one in use still saves it", async () => {
  const s = await seeded();
  for (const a of ACCOUNTS.filter((x) => x.role === "ed")) s.passwords[a.key] = X;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  const status = Object.fromEntries(q.results.map((x) => [x.key, x.ok ? "ok" : x.why]));
  const t = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status });
  assert.equal(t.outcome, "save");
  assert.equal(t.value, X);
});

test("both own ED accounts on the same value, one extra account on a third: only that one is left behind", async () => {
  const s = await seeded();
  s.passwords["voting:ed"] = X; s.passwords["hiring:committee"] = X; s.passwords["voting:ed-6"] = "invented-ed-other-63";
  const t = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status: { "voting:ed": "refused", "hiring:committee": "refused" } });
  assert.equal(t.outcome, "differ");
  for (const k of Object.keys(s.wrong)) delete s.wrong[k];
  const r = await changePassword(s.ctx(), "ed", NEXT.ed, { from: t.from });
  assert.equal(r.stage, "partial");
  assert.deepEqual(r.left, [{ key: "voting:ed-6", why: "refused" }]);
  // the saved value once, then the new one once (break-it F114): two wrong tries
  assert.equal(s.wrong["voting:ed-6"], 2);
  for (const k of POOL) assert.equal(s.passwords[k], k === "voting:ed-6" ? "invented-ed-other-63" : NEXT.ed, k);
});

// Finding 2: first use or recovery with one extra ED account on a value nobody
// knows. The own accounts decide; the extra account is left behind and named
// by the quiet check afterwards, never a dialog asking for its password.
test("first use: an extra ED account on an unknown value can be saved without; it is left behind and named", async () => {
  const passwords = all();
  passwords["voting:ed-3"] = "invented-ed-nobody-knows-9";
  const { auth, wrong } = counted(passwords);
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db), guard = makeGuard();
  const ctx = { auth, store, guard, mainValue: CUR.leadership };
  // the dialog asks first (an answer may cover others), and offers Save without it
  const r0 = await firstUse(ctx, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r0.outcome, "refused");
  assert.deepEqual(r0.keys, ["voting:ed-3"]);
  assert.equal(firstUseCanLeave(r0.keys), true);
  assert.equal(firstUseLeaveLabel(r0.keys), "Save without it");
  assert.equal(firstUseAskText("voting:ed-3", r0.keys), "Motion Voting's ED account 3 doesn't accept that ED password. Type the one it uses. If nobody knows it, press Save without it: it is then named on the ED row as left behind, with the repair.");
  assert.equal(mem.writes, 0);
  const r = await firstUse(ctx, { ed: CUR.ed, guest: CUR.guest }, { proven: r0.proven, leave: true });
  assert.equal(r.outcome, "saved", JSON.stringify(r.keys));
  assert.deepEqual(r.left, ["voting:ed-3"]);
  assert.deepEqual(r.differ, {});
  assert.equal(r.session.content.roles.ed, CUR.ed);
  assert.equal(wrong["voting:ed-3"], 1);
  const q = await quietCheck({ auth, session: r.session, guard }, { roles: ["ed"] });
  assert.deepEqual(q.stale, {});
  assert.deepEqual(q.left.ed, ["voting:ed-3"]);
  assert.equal(wrong["voting:ed-3"], 1, "the quiet check doesn't ask it again");
});

test("recovery: an extra ED account paused by Firebase is left behind, not a stop", async () => {
  const passwords = all();
  const { auth } = counted(passwords);
  auth.throttleOn = "voting:ed-8";
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const r = await firstUse({ auth, store, guard: makeGuard(), mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "saved");
  assert.deepEqual(r.left, ["voting:ed-8"]);
});

test("first use: an own ED account that refuses is never saved without, even with leave", async () => {
  const passwords = all();
  passwords["hiring:committee"] = X; passwords["voting:ed-3"] = "invented-ed-nobody-knows-9";
  const { auth } = counted(passwords);
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const r = await firstUse({ auth, store, guard: makeGuard(), mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest }, { leave: true });
  assert.equal(r.outcome, "refused");
  assert.deepEqual(r.keys, ["hiring:committee", "voting:ed-3"]);   // own accounts first: the dialog asks about committee@ (round 7)
  assert.equal(firstUseCanLeave(r.keys), false);
  assert.equal(firstUseAskText("voting:ed-3", r.keys), "Motion Voting's ED account 3 doesn't accept that ED password. Type the one it uses.");
  assert.doesNotMatch(firstUseAskText(r.keys[0], r.keys), /Save without/);
  assert.equal(mem.writes, 0);
});

test("first use: the dialog's answer for one extra account still covers the others (a change that stopped part way)", async () => {
  const OLD = "invented-ed-older-12";
  const passwords = all();
  for (const k of POOL) passwords[k] = OLD;
  const { auth } = counted(passwords);
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const ctx = { auth, store, guard: makeGuard(), mainValue: CUR.leadership };
  const r0 = await firstUse(ctx, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r0.outcome, "refused");
  assert.equal(r0.keys.length, 39);
  const r = await firstUse(ctx, { ed: CUR.ed, guest: CUR.guest }, { overrides: { [r0.keys[0]]: OLD }, proven: r0.proven });
  assert.equal(r.outcome, "saved");
  assert.deepEqual(r.left, []);
  assert.equal(Object.keys(r.differ.ed).length, 39);
});

// Finding 4: after a change left an extra account behind (refused), the page
// says to finish without it first, then run the repair, then check again: the
// repair script then finds the page's saved ED password in the file and asks
// nothing about an unfinished change.
test("partial step: a refused extra account is repaired after Finish without, then Check it again", async () => {
  const text = partialText([{ key: "voting:ed-5", why: "refused" }]);
  assert.match(text, /^Motion Voting's ED account 5 was left behind: it was changed outside this page\. /);
  assert.ok(text.includes("To repair it, first press Finish without it, then run add-ed-accounts.py --apply --from-file with the new ED password (see RUNBOOK), then press Check it again on the ED row."), text);
  assert.doesNotMatch(text, /--from-file with the new ED password, see RUNBOOK, then press Finish the change/);
  const two = partialText([{ key: "voting:ed-5", why: "refused" }, { key: "voting:ed-7", why: "refused" }]);
  assert.ok(two.includes("To repair them, first press Finish without them, then run add-ed-accounts.py --apply --from-file with the new ED password (see RUNBOOK), then press Check them again on the ED row."), two);
  // paused or switched off: Finish the change still does it
  assert.match(partialText([{ key: "voting:ed-9", why: "throttled" }]), /Press Finish the change in about 5 minutes/);
});

test("partial step: after Finish without, the saved ED value is the new one (what the repair file holds)", async () => {
  const s = await seeded();
  s.passwords["voting:ed-5"] = "invented-ed-other-50";
  const r = await changePassword(s.ctx(), "ed", NEXT.ed);
  assert.equal(r.stage, "partial");
  assert.equal(shownValue(s.session.content, "ed"), NEXT.ed);
  await finishWithout(s.ctx());
  assert.equal(s.session.content.roles.ed, NEXT.ed);
  assert.equal(s.session.content.pending, null);
});

// Finding 1: the docs give the real count. During the checks a stale saved
// value reaches no extra account; in a change where both own accounts are on
// other values, each extra account is sent the saved value once.
test("docs: the count of wrong tries a stale saved ED value can cause", () => {
  const flat = (f) => readFileSync(new URL(f, import.meta.url), "utf8").replace(/\s+/g, " ");
  const claude = flat("../../../CLAUDE.md"), readme = flat("../../../README.md"), core = flat("../../core.js");
  for (const [name, t] of [["CLAUDE.md", claude], ["README.md", readme], ["core.js", core]]) {
    assert.doesNotMatch(t, /reaches zero pool accounts|reaches none of the thirty-nine|reaches no pool account at all/, name);
  }
  assert.ok(claude.includes("a stale saved value reaches no pool account during the checks"), "CLAUDE.md");
  assert.ok(claude.includes("each pool account is sent the saved value once"), "CLAUDE.md");
  assert.ok(readme.includes("each of the thirty-nine is sent the saved ED password once"), "README.md");
  assert.ok(core.includes("each pool account is sent the saved value once"), "core.js");
});
