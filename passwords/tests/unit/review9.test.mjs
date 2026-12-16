// Break-it v2 review, round 5 (Dec 2026): a switched-off extra ED account never
// stops "Type the one in use". checkTyped treats it as left behind (as firstUse,
// preflight and applyChange do), so an own ED account reset outside the page can
// still be fixed and Change turns back on. Every value is invented; nothing here
// signs in anywhere real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { quietCheck, checkTyped, saveStale, makeGuard, firstUse } from "../../core.js";
import { makeStore } from "../../store.js";
import { CUR, all, fakeAuth, memFirestore } from "./fakes.mjs";

const OUTSIDE = "invented-ed-reset-outside-52";
let tick = 0;
const now = () => new Date(Date.UTC(2026, 11, 13, 14, 0, tick++)).toISOString();

async function seeded() {
  const passwords = all();
  const auth = fakeAuth({ passwords });
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const r = await firstUse({ auth, store, guard: makeGuard(), mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "saved");
  const s = { auth, passwords, session: r.session, guard: makeGuard() };
  s.ctx = () => ({ auth: s.auth, session: s.session, guard: s.guard, now });
  return s;
}

test("hiring committee@ reset outside with an extra ED account switched off: Type the one in use still works", async () => {
  const s = await seeded();
  s.auth.disabled.add("voting:ed-5");
  s.passwords["hiring:committee"] = OUTSIDE;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.stale, { ed: ["hiring:committee"] });
  assert.deepEqual(q.left, { ed: ["voting:ed-5"] });
  // every press gives the same answer, never "No connection"
  for (let i = 0; i < 2; i++) {
    const res = await checkTyped(s.ctx(), "ed", "hiring:committee", OUTSIDE, { status: q.status || {}, known: {} });
    assert.notEqual(res.outcome, "error", `press ${i + 1}: ${JSON.stringify(res)}`);
    assert.ok(!("voting:ed-5" in res.known), "the switched-off account is left behind, never given a value");
    assert.equal(res.outcome, "differ", "ed@ still takes the saved value: Change opens with the one in use");
    assert.deepEqual(res.from, { "hiring:committee": OUTSIDE });
  }
});

test("every ED account reset outside to one value with an extra one switched off: the value is saved, it is left behind", async () => {
  const s = await seeded();
  s.auth.disabled.add("voting:ed-5");
  for (const k of Object.keys(s.passwords)) if (s.passwords[k] === CUR.ed) s.passwords[k] = OUTSIDE;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  const res = await checkTyped(s.ctx(), "ed", "voting:ed", OUTSIDE, { status: q.status || {}, known: {} });
  assert.equal(res.outcome, "save", JSON.stringify(res));
  assert.equal(res.value, OUTSIDE);
  assert.ok(!("voting:ed-5" in res.known));
  await saveStale(s.ctx(), "ed", res.value);
});

test("an own ED account switched off still answers error (unchanged: it can't be left behind)", async () => {
  const s = await seeded();
  s.auth.disabled.add("hiring:committee");
  s.passwords["voting:ed"] = OUTSIDE;
  const res = await checkTyped(s.ctx(), "ed", "voting:ed", OUTSIDE, { status: { "voting:ed": "refused" }, known: { "voting:ed": OUTSIDE } });
  assert.equal(res.outcome, "error");
  assert.equal(res.key, "hiring:committee");
});
