// Break-it v2 review (Dec 2026): what the second break-it round found in the
// rebuilt ED pool rule. Every value is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNTS, quietCheck, checkTyped, changePassword, canLeaveBehind, makeGuard, firstUse,
} from "../../core.js";
import { makeStore } from "../../store.js";
import { CUR, NEXT, all, fakeAuth, memFirestore } from "./fakes.mjs";

const POOL = ACCOUNTS.filter((a) => a.n).map((a) => a.key);
const X = "invented-ed-console-x-31", Y = "invented-ed-console-y-42";
let tick = 0;
const now = () => new Date(Date.UTC(2026, 11, 13, 12, 0, tick++)).toISOString();

async function seeded() {
  const passwords = all();
  const auth = fakeAuth({ passwords }), wrong = {}, inner = auth.open;
  auth.open = async (a, pw) => { try { return await inner(a, pw); } catch (e) { wrong[a.key] = (wrong[a.key] || 0) + 1; throw e; } };
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const r = await firstUse({ auth, store, guard: makeGuard(), mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "saved");
  for (const k of Object.keys(wrong)) delete wrong[k];
  const s = { auth, passwords, wrong, session: r.session, guard: makeGuard() };
  s.ctx = () => ({ auth: s.auth, session: s.session, guard: s.guard, now });
  return s;
}

// Finding 1: both own ED accounts reset to other values outside the page, the
// pool still on the saved value. Check does not send the pool the saved value
// (no own account took it), but that is not "left behind": the change asks
// them after voting ed@ took its value, and they change like any other.
test("both own ED accounts on other values: the change still changes the pool, nothing is left behind", async () => {
  const s = await seeded();
  s.passwords["voting:ed"] = X; s.passwords["hiring:committee"] = Y;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.stale, { ed: ["voting:ed", "hiring:committee"] });
  const status = Object.fromEntries(q.results.map((x) => [x.key, x.ok ? "ok" : x.why]));
  let t = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status });
  assert.equal(t.outcome, "need-more");
  t = await checkTyped(s.ctx(), "ed", "hiring:committee", Y, { status, known: t.known });
  assert.equal(t.outcome, "differ");
  assert.deepEqual(t.from, { "voting:ed": X, "hiring:committee": Y });
  for (const k of Object.keys(s.wrong)) delete s.wrong[k];
  const r = await changePassword(s.ctx(), "ed", NEXT.ed, { from: t.from });
  assert.equal(r.ok, true, JSON.stringify({ stage: r.stage, left: r.left && r.left.length }));
  for (const k of ["voting:ed", "hiring:committee", ...POOL]) assert.equal(s.passwords[k], NEXT.ed, k);
  assert.equal(POOL.reduce((n, k) => n + (s.wrong[k] || 0), 0), 0, "a pool account was sent a value it doesn't take");
  assert.equal(s.session.content.roles.ed, NEXT.ed);
  assert.equal(s.session.content.pending, null);
  assert.equal(canLeaveBehind(s.session), false);
});

test("both own ED accounts on other values and one pool account on neither: only that one is left behind, as refused", async () => {
  const s = await seeded();
  s.passwords["voting:ed"] = X; s.passwords["hiring:committee"] = Y; s.passwords["voting:ed-6"] = "invented-ed-other-63";
  const r = await changePassword(s.ctx(), "ed", NEXT.ed, { from: { "voting:ed": X, "hiring:committee": Y } });
  assert.equal(r.stage, "partial");
  assert.deepEqual(r.left, [{ key: "voting:ed-6", why: "refused" }]);
  assert.deepEqual(s.session.content.pending.skipped, ["voting:ed-6"]);
  for (const k of POOL) assert.equal(s.passwords[k], k === "voting:ed-6" ? "invented-ed-other-63" : NEXT.ed, k);
});

// Finding 2: an outside reset moved only Motion Voting (ed@ and the pool) to X;
// hiring's ED account is still on the saved value. Check of the row leaves the
// pool behind (it refuses the saved value), then the Admin types X for ed@ and
// the role's accounts differ. The change must ask the pool the value it was
// found on (X), not skip it as "left behind": skipping left 39 of 40 accounts
// on X, the value the Admin may mean to retire, with only a repair script to
// fix it. The same after a reload, when the page passes its remembered keys.
test("pool left behind on the saved value, then found on a typed value: the change asks it that value and changes it", async () => {
  const s = await seeded();
  s.passwords["voting:ed"] = X;
  for (const k of POOL) s.passwords[k] = X;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.stale, { ed: ["voting:ed"] });
  assert.deepEqual([...q.left.ed].sort(), [...POOL].sort());
  const status = Object.fromEntries(q.results.map((x) => [x.key, x.ok ? "ok" : x.why]));
  const t = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status });
  assert.equal(t.outcome, "differ");
  assert.equal(t.from["voting:ed"], X);
  for (const k of POOL) assert.equal(t.from[k], X, k);
  for (const k of Object.keys(s.wrong)) delete s.wrong[k];
  const r = await changePassword(s.ctx(), "ed", NEXT.ed, { from: t.from, left: q.left.ed });
  assert.equal(r.ok, true, JSON.stringify({ stage: r.stage, left: r.left && r.left.length }));
  for (const k of ["voting:ed", "hiring:committee", ...POOL]) assert.equal(s.passwords[k], NEXT.ed, k);
  assert.equal(POOL.reduce((n, k) => n + (s.wrong[k] || 0), 0), 0, "a pool account was sent a value it doesn't take");
  assert.equal(s.session.content.pending, null);
});

test("a pool account the page knows was left behind, with no other value found for it, is still not asked", async () => {
  const s = await seeded();
  s.passwords["voting:ed-4"] = "invented-ed-other-77";
  const r = await changePassword(s.ctx(), "ed", NEXT.ed, { left: ["voting:ed-4"] });
  assert.equal(r.stage, "partial");
  assert.deepEqual(r.left, [{ key: "voting:ed-4", why: "refused" }]);
  assert.equal(s.wrong["voting:ed-4"] || 0, 0);
  assert.equal(s.passwords["voting:ed-4"], "invented-ed-other-77");
});
