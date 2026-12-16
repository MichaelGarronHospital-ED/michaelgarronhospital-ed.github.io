// Break-it v2 review, round 7 (Dec 2026): first use and recovery ask about the
// role's own accounts before any extra ED account (so "Save without it" is
// offered once only extra ones are left), and a change whose Check ends with
// this device paused says so, not "account 4 is paused". Every value is
// invented; nothing here signs in anywhere real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCOUNTS, firstUse, firstUseCanLeave, changePassword, makeGuard } from "../../core.js";
import { makeStore } from "../../store.js";
import { CUR, NEXT, all, fakeAuth, memFirestore } from "./fakes.mjs";

const UNKNOWN = "invented-ed-nobody-knows-71", X = "invented-ed-hiring-only-72";
let tick = 0;
const now = () => new Date(Date.UTC(2026, 11, 13, 18, 0, tick++)).toISOString();

test("first use: an extra ED account nobody knows and hiring committee@ on another value: committee@ is asked first, then Save without it", async () => {
  const passwords = all();
  passwords["voting:ed-3"] = UNKNOWN;
  passwords["hiring:committee"] = X;
  const auth = fakeAuth({ passwords });
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const guard = makeGuard();
  const ctx = { auth, store, guard, mainValue: CUR.leadership };
  const typed = { ed: CUR.ed, guest: CUR.guest };
  let r = await firstUse(ctx, typed);
  assert.equal(r.outcome, "refused", JSON.stringify(r));
  assert.deepEqual(r.keys, ["hiring:committee", "voting:ed-3"], "the own account first: the dialog asks about keys[0]");
  assert.equal(firstUseCanLeave(r.keys), false);
  // the dialog's answer for committee@ (the only value anyone knows)
  r = await firstUse(ctx, typed, { overrides: { "hiring:committee": X }, proven: r.proven });
  assert.equal(r.outcome, "refused", JSON.stringify(r));
  assert.deepEqual(r.keys, ["voting:ed-3"]);
  assert.equal(firstUseCanLeave(r.keys), true, "only the extra account is left: Save without it");
  r = await firstUse(ctx, typed, { overrides: { "hiring:committee": X }, proven: r.proven, leave: true });
  assert.equal(r.outcome, "saved", JSON.stringify(r));
  assert.deepEqual(r.left, ["voting:ed-3"]);
  assert.deepEqual(r.differ, { ed: { "hiring:committee": X } });
});

test("refused keys list every own account before the extra ED accounts, in the order of ACCOUNTS", async () => {
  const passwords = all();
  for (const k of ["voting:ed-2", "voting:ed-5", "hiring:admin", "hiring:committee"]) passwords[k] = UNKNOWN;
  const auth = fakeAuth({ passwords });
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const r = await firstUse({ auth, store, guard: makeGuard(), mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(r.outcome, "refused", JSON.stringify(r));
  assert.deepEqual(r.keys, ["hiring:admin", "hiring:committee", "voting:ed-2", "voting:ed-5"], "own accounts first");
  assert.ok(r.keys.every((k, i) => i === 0 || !ACCOUNTS.find((a) => a.key === r.keys[i - 1]).n || ACCOUNTS.find((a) => a.key === k).n));
});

test("a change whose Check ends with this device paused (three extra ED accounts, then the probe on committee@): stage paused, nothing started", async () => {
  const passwords = all();
  const auth = fakeAuth({ passwords });
  const mem = memFirestore(), store = makeStore(mem.fs, mem.db);
  const fu = await firstUse({ auth, store, guard: makeGuard(), mainValue: CUR.leadership }, { ed: CUR.ed, guest: CUR.guest });
  assert.equal(fu.outcome, "saved");
  const paused = new Set(["voting:ed-1", "voting:ed-2", "voting:ed-3"]);
  const sent = {}, inner = auth.open;
  let committee = 0;
  auth.open = async (a, pw) => {
    sent[a.key] = (sent[a.key] || 0) + 1;
    // committee@ answers Check itself, then is paused when the probe asks it
    if (a.key === "hiring:committee" && ++committee > 1) paused.add(a.key);
    if (paused.has(a.key)) throw Object.assign(new Error("x"), { code: "auth/too-many-requests" });
    return inner(a, pw);
  };
  const guard = makeGuard();
  const r = await changePassword({ auth, session: fu.session, guard, now }, "ed", NEXT.ed);
  assert.equal(r.stage, "paused", JSON.stringify(r));
  assert.equal(r.error.code, "device-paused");
  assert.equal(guard.throttled, true);
  assert.equal(sent["voting:ed-4"] || 0, 0, "account 4 was never asked");
  assert.equal(sent["hiring:committee"], 2, "Check, then the probe");
  assert.equal(fu.session.content.pending, null, "nothing started");
  assert.equal(passwords["voting:ed"], CUR.ed);
});
