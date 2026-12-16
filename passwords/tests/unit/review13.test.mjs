// Break-it v2 review, round 9 (Dec 2026): "Type the one in use" never saves a
// value while any extra ED account refused it and was never sent the saved
// one. One extra account taking it (an outside reset that stopped after one
// account) used to be enough to save it, leaving the other 38 on the old
// password. Every value is invented; nothing here signs in anywhere real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCOUNTS, quietCheck, checkTyped, changePassword, makeGuard, firstUse } from "../../core.js";
import { makeStore } from "../../store.js";
import { CUR, NEXT, all, fakeAuth, memFirestore } from "./fakes.mjs";

const POOL = ACCOUNTS.filter((a) => a.n).map((a) => a.key);
const X = "invented-ed-console-x-91";
let tick = 0;
const now = () => new Date(Date.UTC(2026, 11, 16, 12, 0, tick++)).toISOString();

async function seeded() {
  const passwords = all();
  const base = fakeAuth({ passwords }), wrong = {};
  const auth = { ...base, async open(a, pw) { try { return await base.open(a, pw); } catch (e) { wrong[a.key] = (wrong[a.key] || 0) + 1; throw e; } } };
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const r = await firstUse({ auth, store, guard: makeGuard(), mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "saved");
  for (const k of Object.keys(wrong)) delete wrong[k];
  const s = { passwords, wrong, session: r.session, guard: makeGuard() };
  s.ctx = () => ({ auth, session: s.session, guard: s.guard, now });
  return s;
}

test("both own ED accounts and one extra account reset to the same value: Type the one in use opens Change, and the change moves all 41", async () => {
  const s = await seeded();
  // an outside reset (add-ed-accounts.py, say) that stopped after ed-1
  for (const k of ["voting:ed", "hiring:committee", "voting:ed-1"]) s.passwords[k] = X;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.stale, { ed: ["voting:ed", "hiring:committee"] });
  const status = Object.fromEntries(q.results.map((x) => [x.key, x.ok ? "ok" : x.why]));
  const t = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status });
  assert.equal(t.outcome, "differ", JSON.stringify({ outcome: t.outcome }));
  assert.deepEqual(t.from, { "voting:ed": X, "hiring:committee": X, "voting:ed-1": X });
  assert.equal(s.session.content.roles.ed, CUR.ed, "nothing saved");
  for (const k of Object.keys(s.wrong)) delete s.wrong[k];
  const r = await changePassword(s.ctx(), "ed", NEXT.ed, { from: t.from, left: q.left.ed || [] });
  assert.equal(r.ok, true, JSON.stringify({ stage: r.stage, left: r.left && r.left.length }));
  for (const k of ["voting:ed", "hiring:committee", ...POOL]) assert.equal(s.passwords[k], NEXT.ed, k);
  assert.equal(POOL.reduce((n, k) => n + (s.wrong[k] || 0), 0), 0, "a pool account was sent a value it doesn't take");
  assert.equal(s.session.content.roles.ed, NEXT.ed);
  assert.equal(s.session.content.pending, null);
});

test("every ED account but one reset to the same value: Type the one in use opens Change too, and the change moves the odd one", async () => {
  const s = await seeded();
  for (const k of ["voting:ed", "hiring:committee", ...POOL]) if (k !== "voting:ed-7") s.passwords[k] = X;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  const status = Object.fromEntries(q.results.map((x) => [x.key, x.ok ? "ok" : x.why]));
  const t = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status });
  assert.equal(t.outcome, "differ");
  assert.ok(!("voting:ed-7" in t.from));
  const r = await changePassword(s.ctx(), "ed", NEXT.ed, { from: t.from, left: q.left.ed || [] });
  assert.equal(r.ok, true, JSON.stringify({ stage: r.stage, left: r.left && r.left.length }));
  assert.equal(s.passwords["voting:ed-7"], NEXT.ed);
});

test("own accounts and one extra account on the typed value, the rest on a value nobody knows: saved, the rest left behind, two tries each", async () => {
  const s = await seeded();
  for (const k of ["voting:ed", "hiring:committee", "voting:ed-1"]) s.passwords[k] = X;
  for (const k of POOL) if (k !== "voting:ed-1") s.passwords[k] = "invented-ed-nobody-knows-92";
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  const status = Object.fromEntries(q.results.map((x) => [x.key, x.ok ? "ok" : x.why]));
  for (const k of Object.keys(s.wrong)) delete s.wrong[k];
  const t = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status });
  assert.equal(t.outcome, "save");
  assert.equal(t.value, X);
  for (const k of POOL) if (k !== "voting:ed-1") assert.equal(s.wrong[k], 2, k);
});
