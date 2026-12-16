// Break-it v2 review, round 6 (Dec 2026): "Type the one in use" asks the extra
// ED accounts only once every own ED account is known, and never sends one a
// value it refused in this tab. Every value is invented; nothing here signs in
// anywhere real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { quietCheck, checkTyped, makeGuard, firstUse, isPool } from "../../core.js";
import { makeStore } from "../../store.js";
import { CUR, all, fakeAuth, memFirestore } from "./fakes.mjs";

const X = "invented-ed-reset-voting-61", Y = "invented-ed-reset-hiring-62";
let tick = 0;
const now = () => new Date(Date.UTC(2026, 11, 13, 15, 0, tick++)).toISOString();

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
const poolSends = (auth, from) => auth.log.slice(from).filter((l) => l.startsWith("open ") && isPool(l.slice(5))).length;

test("own ED accounts on two other values: pressing 'Type the one in use' again sends the extra accounts nothing while an own account is unknown", async () => {
  const s = await seeded();
  s.passwords["voting:ed"] = X;
  s.passwords["hiring:committee"] = Y;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  assert.deepEqual(q.stale, { ed: ["voting:ed", "hiring:committee"] });
  for (let i = 0; i < 4; i++) {
    const at = s.auth.log.length;
    const res = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status: q.status || {}, known: {} });
    assert.equal(res.outcome, "need-more", JSON.stringify(res));
    assert.deepEqual(res.keys, ["hiring:committee"]);
    assert.equal(poolSends(s.auth, at), 0, `press ${i + 1}: no extra ED account is asked before committee@ is known`);
  }
  // committee@'s value typed next: now the extra accounts are asked, voting ed@'s
  // value first (they share its project), then the typed one, then nothing more
  const at = s.auth.log.length;
  const first = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status: q.status || {}, known: {} });
  const res = await checkTyped(s.ctx(), "ed", "hiring:committee", Y, { status: q.status || {}, known: first.known });
  assert.equal(res.outcome, "differ", JSON.stringify(res));
  assert.deepEqual(res.from, { "voting:ed": X, "hiring:committee": Y });
  assert.equal(poolSends(s.auth, at), 39 * 2, "each extra account: voting ed@'s value, then committee@'s");
  // the whole thing again in the same tab: each one already refused both values
  const again = s.auth.log.length;
  const f2 = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status: q.status || {}, known: {} });
  const r2 = await checkTyped(s.ctx(), "ed", "hiring:committee", Y, { status: q.status || {}, known: f2.known });
  assert.equal(r2.outcome, "differ");
  assert.equal(poolSends(s.auth, again), 0, "a value an extra account refused in this tab is never sent to it again");
});

test("extra ED accounts reset with voting ed@: they are found on its value when committee@'s is typed second", async () => {
  const s = await seeded();
  for (const k of Object.keys(s.passwords)) if (k.startsWith("voting:ed")) s.passwords[k] = X;
  s.passwords["hiring:committee"] = Y;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  const first = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status: q.status || {}, known: {} });
  assert.equal(first.outcome, "need-more");
  const at = s.auth.log.length;
  const res = await checkTyped(s.ctx(), "ed", "hiring:committee", Y, { status: q.status || {}, known: first.known });
  assert.equal(res.outcome, "differ", JSON.stringify(res));
  assert.equal(res.from["voting:ed-7"], X, "the change asks the extra accounts the value they are on");
  assert.equal(poolSends(s.auth, at), 39, "one sign-in each, no wrong try");
});

test("both own ED accounts reset to one value, extra accounts not: a second press sends them nothing", async () => {
  const s = await seeded();
  s.passwords["voting:ed"] = X;
  s.passwords["hiring:committee"] = X;
  const q = await quietCheck(s.ctx(), { roles: ["ed"] });
  const r1 = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status: q.status || {}, known: {} });
  assert.equal(r1.outcome, "differ", JSON.stringify(r1));
  const at = s.auth.log.length;
  const r2 = await checkTyped(s.ctx(), "ed", "voting:ed", X, { status: q.status || {}, known: {} });
  assert.equal(r2.outcome, "differ");
  assert.deepEqual(r2.from, r1.from);
  assert.equal(poolSends(s.auth, at), 0);
});
