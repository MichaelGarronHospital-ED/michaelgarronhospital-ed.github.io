// ============================================================================
//  Change the three shared passwords from the ED tools passwords page
//  (design B.5). A port of Physician Hiring's js/passwords.js, kept close so a
//  reviewer can diff them: same function names, same adapter, same rules.
//
//  One password opens several accounts (Leadership: this page's own account,
//  voting leadership@ and hiring admin@; ED: voting ed@ and hiring committee@;
//  Guest: hiring applicant@). Patient Hub statistics check the Admin password
//  against this page's own account (since 2026-10-18), so they follow it with
//  nothing to paste.
//
//  What is new here (Phase B): the current values come from the vault (the
//  encrypted copy in project mgh-ed-admin), so nobody types them. Every change
//  is recorded in the vault before and after each account, so it can be
//  finished from any device with nothing typed.
//
//  The rules this file keeps:
//   - The three are always different, and a new value is never one in use.
//   - A change goes in a FIXED order (this page's own account first, hiring
//     admin@ last of the Leadership ones), and signs each account in seconds
//     BEFORE its own change, including this page's own account (re-signed in
//     with the old value right before its update): Firebase's "recent sign-in"
//     rule (about 5 minutes) can then never stop one part way.
//   - Helpers keep their sign-in in memory only, never in the browser's storage.
//   - Running it again is always safe (converge): an account already changed
//     is only checked with the new value.
//   - A stored value refused once is not tried again in this tab by the
//     background checks until a person types the value in use. An account
//     Firebase paused ("too many requests") is skipped for 5 minutes; two in a
//     row stop every background check (makeGuard). Paused pool accounts never
//     count toward that stop: three in a row ask one own account first.
//   - Motion Voting's thirty-nine extra ED accounts (ed-1@ to ed-39@, the
//     "pool", isPool) never decide anything about the saved ED value. Whether
//     a saved value is in use is decided by the role's OWN accounts only (every
//     account that is not in the pool: for ED, voting ed@ and hiring committee@).
//     A pool account is sent the saved value only after an own account of its
//     role took it in the same run (quietCheck, preflight; in a change, an own
//     account goes first and a problem on it stops the run). So during the
//     checks a saved value that is out of date reaches no pool account. One
//     exception, in a change: when both own accounts were found on other values
//     (the stale flow's from, preflight's "unasked"),
//     each pool account is sent the saved value once, after voting ed@ took its
//     value; one on a third value then gets the new value once and is left
//     behind (two wrong tries, the most one press sends it). A pool account that
//     refuses is "left behind": named, never a reason to call the row out of
//     date or to stop a change (pending.skipped, Finish tries it again).
//   - A password value never reaches the console, storage, an error message,
//     or any Firestore field in clear.
//
//  `auth` is an adapter (the page builds the Firebase one; the tests a fake):
//    auth.open(account, password)   -> session  (signed in; throws on refusal)
//    auth.update(session, newValue) -> void     (throws {code} on failure)
//    auth.close(session)            -> void
//  `store` is store.js (read, write); the tests pass a fake.
// ============================================================================

import { ACCOUNTS as CONFIG_ACCOUNTS, ADMIN_FIREBASE, CONFIGS } from "./config.js?v=11";
import { makeLock, seal, openVault, openWithLocks, withoutNext } from "./vault.js?v=11";

export const ROLES = Object.freeze(["leadership", "ed", "guest"]);
export const ROLE_WORD = Object.freeze({ leadership: "Admin", ed: "ED", guest: "Guest" });
export const TOOL_OF = Object.freeze({ admin: "the ED tools passwords page", voting: "Motion Voting", hiring: "Physician Hiring" });
const TOOL_TITLE = Object.freeze({ admin: "The ED tools passwords page", voting: "Motion Voting", hiring: "Physician Hiring" });
export const PROJECT_ID = Object.freeze(Object.fromEntries(Object.entries(CONFIGS).map(([k, c]) => [k, c.projectId])));
export const MAIN_KEY = "admin:leadership";
export const ACCOUNTS = Object.freeze(CONFIG_ACCOUNTS.map((a) => Object.freeze({
  ...a, label: `${TOOL_TITLE[a.project]}, ${ROLE_WORD[a.role]} account${a.n ? ` ${a.n}` : ""}`, ...(a.key === MAIN_KEY ? { main: true } : {}),
})));
const byKey = (k) => ACCOUNTS.find((a) => a.key === k);
// in the order they are changed
export const accountsFor = (roles) => ACCOUNTS.filter((a) => roles.includes(a.role));
// one of Motion Voting's thirty-nine extra ED accounts (ed-1@ to ed-39@; never ed@)
export const isPool = (key) => { const a = byKey(key); return !!(a && a.n); };
// the role's own accounts first, then the pool (the checks: a pool account is
// asked only after an own account of its role answered)
const ownFirst = (accts) => [...accts.filter((a) => !a.n), ...accts.filter((a) => a.n)];

// The page works only once the project and its account exist (B.2): a web
// config and the account's uid. Until then the gate says so.
// (admin and uid are for the tests; the page passes neither)
export const isSetUp = ({ admin = ADMIN_FIREBASE, uid = byKey(MAIN_KEY).uid } = {}) =>
  !!(admin && admin.apiKey && admin.apiKey !== "NOT-CREATED-YET" && uid);

// Timings for the page (B.6.2, B.6.3)
export const TIMING = Object.freeze({ idleMs: 10 * 60000, hiddenMs: 5 * 60000, showMs: 30000, copiedMs: 2000, gatePauseMs: 30000 });

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);
const today = () => new Date().toISOString();
const clone = (x) => JSON.parse(JSON.stringify(x));
const list = (w) => (w.length > 1 ? `${w.slice(0, -1).join(", ")} and ${w[w.length - 1]}` : w[0] || "");

// ---- validation (before anything is sent) -------------------------------------
// Break-it F399: a NEW value uses plain keyboard characters only (0x20 to 0x7E),
// and none that phones and Word swap as people type: straight quotes and
// backticks (curly quotes), "--" (a long dash), "..." (the ellipsis character),
// two spaces (an iPhone types ". "). A value already in use is never checked.
export const plainChars = (v) => /^[\x20-\x7E]*$/.test(v) && !/['"`]|--|\.\.\.| {2}/.test(v);
// First use and recovery: the values in use now for the given roles (ED and
// Guest; Leadership is the one that just signed in).
export function validateCurrent(roles, current) {
  const errors = [];
  for (const r of roles) if (!String(current[r] || "")) errors.push(`Type the ${ROLE_WORD[r]} password in use now.`);
  if (!errors.length) {
    const vals = roles.map((r) => String(current[r]));
    if (new Set(vals).size !== vals.length || roles.some((r) => r !== "leadership" && current[r] === current.leadership))
      errors.push("The Admin, ED and Guest passwords must all be different. Check each was typed right.");
  }
  return errors;
}

// current:   { leadership, ed, guest } (the values in use now, from the vault)
// next:      { <role>: { value, repeat } } for each role being changed
// overrides: { <account key>: value } other values some account may accept
//            now (pending.from, a typed stale value, the pending next)
export function validateNew(roles, current, next, overrides = {}) {
  const errors = [];
  if (!roles.length) errors.push("Pick a password to change.");
  for (const r of ROLES) if (!String(current[r] || "")) errors.push(`The saved ${ROLE_WORD[r]} password is missing. Reload the page.`);
  for (const r of roles) {
    const n = next[r] || {}, v = String(n.value || "");
    const w = ROLE_WORD[r];
    if (v !== String(n.repeat || "")) errors.push(`The two new ${w} passwords don't match.`);
    // 6 is Firebase's own minimum (it refuses shorter); Alvin 2026-10-18: no longer force 10
    if (v.length < 6) errors.push(`The new ${w} password needs at least 6 characters.`);
    if (v !== v.trim()) errors.push(`The new ${w} password can't start or end with a space.`);
    if (v.toLowerCase().includes("password")) errors.push(`The new ${w} password can't contain the word "password".`);
    if (v && !plainChars(v)) errors.push(`The new ${w} password can use only letters, numbers, single spaces and plain keyboard symbols, with no quotes, '--' or '...'. These change when a password is texted or copied from Notes or Word.`);
    if (v && v === current[r]) errors.push(`The new ${w} password is the same as the current one.`);
    // never a value any account accepts today: if the change stopped part way,
    // that account would let its holders in as the wrong role (review M1)
    else if (v && ROLES.some((o) => o !== r && v === String(current[o] || "")))
      errors.push(`The new ${w} password is already in use. The Admin, ED and Guest passwords must all be different, and none can be one in use now.`);
    if (v && Object.values(overrides).some((x) => x && v === x))
      errors.push(`The new ${w} password is already in use. The Admin, ED and Guest passwords must all be different, and none can be one in use now.`);
  }
  // the three in use afterwards must all differ (the sign-in pages tell the
  // roles apart only by which account accepts the password)
  const after = Object.fromEntries(ROLES.map((r) => [r, roles.includes(r) ? String((next[r] || {}).value || "") : String(current[r] || "")]));
  // (one line, not two: when a new value is already in use, that line says it all)
  if ((after.leadership && (after.leadership === after.ed || after.leadership === after.guest) || (after.ed && after.ed === after.guest))
      && !errors.some((e) => e.includes("is already in use")))
    errors.push("The Admin, ED and Guest passwords must all be different.");
  return [...new Set(errors)];
}

// The vault-aware check for one role: every value some account may accept now
// counts as in use (pending.from, the pending next, a typed stale value), and
// so does every value a person typed in this tab for any row (seen).
export function validateChange(content, role, value, repeat, from = {}, seen = []) {
  const p = (content && content.pending) || null;
  const extra = { ...((p && p.from) || {}), ...from };
  if (p && p.next) extra["pending:next"] = p.next;
  const errors = validateNew([role], content.roles, { [role]: { value, repeat } }, extra);
  if (value && new Set(seen).has(value) && !errors.some((e) => e.includes("already in use") || e.includes("same as the current")))
    errors.push(TEXT.typedEarlier);
  return errors;
}

// Which current value to try for an account: its own value if the tools
// disagree (pending.from), else the role's.
export const currentFor = (acct, current, overrides = {}) => (overrides[acct.key] ? overrides[acct.key] : current[acct.role]);

const codeOf = (e) => String((e && (e.code || e.message)) || "");
export const isRefusal = (e) => !!e && /wrong-password|invalid-credential|user-not-found|invalid-login-credentials|INVALID_LOGIN_CREDENTIALS|INVALID_PASSWORD|EMAIL_NOT_FOUND/i.test(codeOf(e));
export const isThrottle = (e) => !!e && /too-many-requests|TOO_MANY_ATTEMPTS/i.test(codeOf(e));
const isRecent = (e) => !!e && /requires-recent-login/i.test(String(e.code || ""));
export const isDisabled = (e) => !!e && /user-disabled|USER_DISABLED/i.test(codeOf(e));
export const isPasswordRule = (e) => !!e && /weak-password|password-does-not-meet-requirements|WEAK_PASSWORD|PASSWORD_DOES_NOT_MEET_REQUIREMENTS/i.test(codeOf(e));
export const isNetwork = (e) => !!e && /network|unavailable|deadline-exceeded/i.test(codeOf(e));
export const whyOf = (e) => (isThrottle(e) ? "throttled" : isRefusal(e) ? "refused" : isDisabled(e) ? "disabled" : isPasswordRule(e) ? "rules" : "error");
const refusal = (extra = {}) => fail("auth/invalid-credential", "refused", extra);
// the guard's stop: this device or network looks paused (TEXT.throttled, 15 minutes)
const devicePaused = () => fail("device-paused", "paused");

// What Check proves before a change: every account of the role, then the
// Physician Hiring account of each other role, so "all different" rests on
// values an account actually accepted (review M1; round 1 m7: a value saved
// here may be out of date). Values already refused in this tab are not tried
// again (the guard), they stop Check at once.
// skip: accounts not to prove with the current value (when finishing: those
// that may already have the new one)
export const checkAccountsFor = (roles, skip = []) => [...accountsFor(roles),
  ...ACCOUNTS.filter((a) => a.project === "hiring" && !roles.includes(a.role))].filter((a) => !skip.includes(a.key));

// A pool account that refused, is paused or is switched off is left behind
// (named; the change goes on without it), never a stop. A device pause (the
// guard's stop, e.device), a lost connection or anything else still stops.
const leaveBehind = (e) => !!e && !e.device
  && (isRefusal(e) || isThrottle(e) || isDisabled(e) || e.code === "refused" || e.code === "not-first-value");
const leftWhy = (e) => (isThrottle(e) ? "throttled" : isDisabled(e) ? "disabled" : "refused");

// Step 1, "Check first": prove every account with its current value; change
// nothing, keep nothing. The role's own accounts first; it stops at the first
// one that doesn't take its value. A pool account is asked only once an own
// account of its role took the saved value here; one that refuses, is paused
// or switched off is left behind (left), as is one the page already knows was
// left behind (known: keys) unless a value other than the saved one was found
// for it (overrides: it is asked that one). One not asked because no own account took the
// saved value (both were on other values) is listed as "unasked": the change
// still asks it, after voting ed@ (changePassword).
// -> { ok, results: [{ key, ok, why }], left: [{ key, why }] }
export async function preflight(auth, roles, current, overrides = {}, skip = [], known = []) {
  const results = [], left = [], took = new Set();
  for (const a of ownFirst(checkAccountsFor(roles, skip))) {
    const v = currentFor(a, current, overrides);
    // known left behind means it refused the saved value: skip it only when
    // that is what it would be sent. One found since on another value (the
    // stale flow's from) is asked that value (break-it v2: 39 left on it)
    if (a.n && known.includes(a.key) && v === current[a.role]) { left.push({ key: a.key, why: "refused" }); continue; }
    if (a.n && v === current[a.role] && !took.has(a.role)) { left.push({ key: a.key, why: "unasked" }); continue; }
    let s = null;
    try {
      s = await auth.open(a, v); results.push({ key: a.key, label: a.label, ok: true });
      if (!a.n && v === current[a.role]) took.add(a.role);
    } catch (e) {
      if (a.n && leaveBehind(e)) { left.push({ key: a.key, why: leftWhy(e) }); continue; }
      results.push({ key: a.key, label: a.label, ok: false, why: whyOf(e), code: e && e.code });
      return { ok: false, results, left };
    } finally { if (s) await auth.close(s); }
  }
  return { ok: true, results, left };
}

// Make one account have the new value. Safe to repeat.
//   state: "done" (already changed: only check the new value), "inProgress" (it
//   may have changed before that was recorded: new first, then old), or "todo"
//   (old; if it refuses that, the new one once: it may have been set another
//   way, break-it F114, so "takes neither" means both were tried).
export async function converge(auth, a, oldValue, newValue, state = "todo") {
  const tryOpen = async (v) => { try { return await auth.open(a, v); } catch (e) { if (isRefusal(e)) return null; throw e; } };
  if (state === "done" || state === "inProgress") {
    const s = await tryOpen(newValue);
    if (s) { await auth.close(s); return "already"; }
    // recorded as changed, but it doesn't take the new value: someone changed
    // it another way since (code "not-first-value")
    if (state === "done") { const e = new Error(`${a.label} doesn't accept the new password.`); e.code = "not-first-value"; e.account = a.key; throw e; }
  }
  // sign in seconds before the change; one retry if Firebase still asks for a
  // recent sign-in
  for (let attempt = 0; attempt < 2; attempt++) {
    const s = await tryOpen(oldValue);
    if (!s && state === "todo" && attempt === 0) { const n = await tryOpen(newValue); if (n) { await auth.close(n); return "already"; } }
    if (!s) { const e = new Error(`${a.label} didn't accept the current password.`); e.code = "refused"; e.account = a.key; throw e; }
    try { await auth.update(s, newValue); return "changed"; }
    catch (e) { if (!(isRecent(e) && attempt === 0)) throw e; }
    finally { await auth.close(s); }
  }
  return "changed";
}

// Step 3, each account in order. progress: { done: [keys], inProgress: key|null,
// unsure: [keys] } as recorded in the vault (pending), or empty; "unsure"
// accounts (the check after a change didn't confirm them) are tried with the
// new value first, like the one in progress. record(p) saves progress before
// and after each account. -> { changed: [keys], failedAt: key|null, error }
// The pool (break-it, rebuilt Dec 2026): voting ed@ goes first, so a pool
// account is reached only after an own account of the role took this change's
// old or new value in this run (a problem on an own account stops the run). A
// pool account that refuses, is paused or switched off is left behind
// (skipped, with why in left) and the run goes on. One skipped before is tried
// once per run like one in progress: the new value (once per press, even if
// refused before: it may have been repaired), then the old one only if it was
// not refused in this tab; a pool account is never sent any other value it
// refused in this tab (so at most two wrong tries per press, and one after the
// first). skipNow: left behind by Check in this same run, not asked.
// -> { changed, done, skipped, left: [{ key, why }], failedAt, error }
export async function applyChange(auth, roles, current, next, { overrides = {}, progress = {}, record = async () => {}, guard = null, skipNow = [] } = {}) {
  const done = new Set(progress.done || []), unsure = new Set(progress.unsure || []), skipped = new Set([...(progress.skipped || []), ...skipNow]);
  const changed = [], left = [];
  const out = (failedAt, error) => ({ changed, done: [...done], skipped: [...skipped], left, failedAt, error });
  // a value this pool account refused in this tab is refused again without
  // asking, except the new value once per press for one left behind before
  // (Finish after the repair)
  const again = new Set(progress.skipped || []);
  const pool = !guard ? auth : { open: (b, v) => ((v === next[b.role].value && again.delete(b.key)) || !guard.refusedBefore(b.key, v) ? auth.open(b, v) : Promise.reject(refusal({ known: true }))),
    update: (s, v) => auth.update(s, v), close: (s) => auth.close(s) };
  for (const a of accountsFor(roles)) {
    // this device looks paused: no more sign-ins until the stop is over (review round 4)
    if (guard && guard.throttled) return out(a.key, devicePaused());
    if (skipNow.includes(a.key)) { skipped.add(a.key); continue; }
    // unsure first: such an account is also recorded as done (round 1 L-M1)
    const state = progress.inProgress === a.key || unsure.has(a.key) || skipped.has(a.key) ? "inProgress" : done.has(a.key) ? "done" : "todo";
    try {
      await record({ done: [...done], inProgress: a.key, skipped: [...skipped] });
      await converge(a.n ? pool : auth, a, currentFor(a, current, overrides), next[a.role].value, state);
      done.add(a.key); changed.push(a.key); skipped.delete(a.key);
      await record({ done: [...done], inProgress: null, settled: a.key, skipped: [...skipped] });
    } catch (e) {
      if (!a.n || !leaveBehind(e) || (guard && guard.throttled)) return out(a.key, guard && guard.throttled ? devicePaused() : e);
      done.delete(a.key); skipped.add(a.key); left.push({ key: a.key, why: leftWhy(e) });
      try { await record({ done: [...done], inProgress: null, settled: a.key, skipped: [...skipped] }); }
      catch (w) { return out(a.key, w); }
    }
  }
  return out(null, null);
}

// Step 4: sign in to every changed account with the new value (not the
// accounts left behind: skip).
// -> [{ key, why }] for each account that didn't confirm it ("refused",
// "throttled", "disabled" or "error": a network problem is not a mismatch)
export async function verify(auth, roles, next, guard = null, skip = []) {
  const bad = [];
  for (const a of accountsFor(roles)) {
    if (skip.includes(a.key)) continue;
    // this device looks paused: no more sign-ins (each may keep a pause going); Finish checks them
    if (guard && guard.throttled) { bad.push({ key: a.key, why: "throttled", code: "auth/too-many-requests" }); continue; }
    let s = null;
    try { s = await auth.open(a, next[a.role].value); } catch (e) { bad.push({ key: a.key, why: whyOf(e), code: e && e.code }); } finally { if (s) await auth.close(s); }
  }
  return bad;
}

// "The ED password is new in Motion Voting but still old in Physician Hiring."
export function halfDoneText(roles, done) {
  const lines = [];
  for (const r of roles) {
    const accts = ACCOUNTS.filter((a) => a.role === r), w = ROLE_WORD[r];
    const newIn = [], oldIn = [], part = [];
    for (const p of [...new Set(accts.map((a) => a.project))]) {
      const mine = accts.filter((a) => a.project === p), k = mine.filter((a) => done.includes(a.key)).length;
      if (k === mine.length) newIn.push(TOOL_OF[p]);
      else if (k === 0) oldIn.push(TOOL_OF[p]);
      else part.push(`${k} of ${TOOL_OF[p]}'s ${mine.length} ${w} accounts`);
    }
    // "new in 3 of Motion Voting's 40 ED accounts but still old in the rest and Physician Hiring"
    const isNew = [...newIn, ...part], isOld = [...(part.length ? ["the rest"] : []), ...oldIn];
    if (isNew.length && isOld.length) lines.push(`The ${w} password is new in ${list(isNew)} but still old in ${list(isOld)}.`);
  }
  return lines;
}

// ---- the background-check guard (B.5.2, B.6.4) ----------------------------------
// Remembers, in memory only, which value each account refused, so a stored
// value is not tried again by a background check until a person types the one
// in use; and which accounts Firebase paused ("too many requests").
// Firebase pauses ONE account after wrong passwords: tested 2026-12-12, the
// other accounts still signed in from the same Mac, and the pause lifted within
// about 4 minutes. So one paused account is skipped for 5 minutes (on every
// path: a try while paused may keep it paused) and the rest go on. Paused
// accounts in a row, with no other answer between, look like this device or
// network when they are in two tools (separate Firebase projects) or are three
// different accounts: then every background check stops for 15 minutes
// (throttled). Voters' wrong passwords can pause two neighbouring Motion Voting
// accounts; that alone is not this device (review round 2).
// Break-it F322: anyone can pause a few pool accounts on purpose (each takes
// wrong passwords from the public sign-in page), so paused pool accounts never
// count toward the stop. Three of them in a row only ask for a probe: one
// sign-in to an own account of the role (Physician Hiring's first) with the
// value it took earlier in this tab (guarded). If that one is paused too, this
// device is paused and every check stops; if it answers, the pool accounts are
// only named. A value an own account refused since it took it is never sent
// (break-it v2 round 4: it went again on every three paused pool accounts, and
// a check refused it unasked and stopped the device); when there is no value
// left to send and an own account of the role refused one in this tab (an
// answer, not a pause: every value known refused since, or first use's form
// value, break-it v2 round 8), there is no probe and the pool accounts are only
// named. With no own account ever answering in this tab, it stops as before.
export const PAUSE_MS = 5 * 60000, STOP_MS = 15 * 60000;
export function makeGuard({ now = () => Date.now() } = {}) {
  const refused = new Map();   // account key -> Set of refused values (memory only)
  const took = new Map();      // account key -> the value it last took in this tab (memory only; the probe)
  const outdated = new Set();  // own accounts that refused the value they took (the probe has nothing to send them)
  const paused = new Map();    // account key -> until (ms)
  const row = new Map();       // own account key -> when paused, since the last other answer
  let poolRow = 0;             // pool accounts paused since the last other answer
  let stopUntil = 0;
  return {
    probing: false,
    get throttled() { return now() < stopUntil; },
    get probeDue() { return now() >= stopUntil && poolRow >= 3; },
    isPaused: (key) => (paused.get(key) || 0) > now(),
    notePaused(key) {
      const t = now();
      paused.set(key, t + PAUSE_MS);
      if (isPool(key)) { poolRow++; return; }
      if (this.probing) { stopUntil = t + STOP_MS; return; }
      row.set(key, t);
      for (const [k, at] of row) if (t - at >= PAUSE_MS) row.delete(k);
      const tools = new Set([...row.keys()].map((k) => k.split(":")[0]));
      if (tools.size >= 2 || row.size >= 3) stopUntil = t + STOP_MS;
    },
    probeFailed() { stopUntil = now() + STOP_MS; },
    answered: () => { row.clear(); poolRow = 0; },
    lastTook: (key) => took.get(key),
    refusedBefore: (key, v) => !!(refused.get(key) && refused.get(key).has(v)),
    noteRefused: (key, v) => {
      if (!refused.has(key)) refused.set(key, new Set());
      refused.get(key).add(v);
      if (took.get(key) === v) { took.delete(key); outdated.add(key); }
    },
    accepted: (key, v) => { if (refused.has(key)) refused.get(key).delete(v); took.set(key, v); outdated.delete(key); },
    tookOutdated: (key) => outdated.has(key),
    refusedAny: (key) => !!(refused.get(key) && refused.get(key).size),
    forget: (key) => { refused.delete(key); },
    clear() { refused.clear(); took.clear(); outdated.clear(); paused.clear(); row.clear(); poolRow = 0; stopUntil = 0; },
  };
}

// The adapter with the guard around it. skipKnown: a value this account
// already refused is refused again without asking Firebase (background checks
// and Check first); the change itself always really asks, and only records.
export function guarded(auth, guard, { skipKnown = false } = {}) {
  if (!guard) return auth;
  const ad = {
    async open(a, pw) {
      if (skipKnown && guard.refusedBefore(a.key, pw)) throw refusal({ known: true });
      // paused a moment ago: not asked again until the pause is over, on any
      // path (each try while paused may keep it paused)
      if (guard.isPaused(a.key)) throw fail("auth/too-many-requests", "paused", { known: true });
      // three pool accounts paused in a row: is it this device? (F322)
      if (a.n && guard.probeDue) await probe(a.role);
      if (guard.throttled) throw fail("auth/too-many-requests", "paused", { known: true, device: true });
      try { const inner = await auth.open(a, pw); guard.accepted(a.key, pw); guard.answered(); return { inner, key: a.key }; }
      catch (e) {
        if (isRefusal(e)) { guard.noteRefused(a.key, pw); guard.answered(); }
        if (isThrottle(e)) guard.notePaused(a.key);
        throw e;
      }
    },
    async update(s, v) {
      try { await auth.update(s.inner, v); } catch (e) { if (isThrottle(e)) guard.notePaused(s.key); throw e; }
      guard.accepted(s.key, v);
    },
    async close(s) { if (s) await auth.close(s.inner); },
  };
  // one sign-in to an own account of the role, Physician Hiring's first, with
  // the value it took in this tab and has not refused since; a pause there is
  // this device (notePaused)
  async function probe(role) {
    const own = accountsFor([role]).filter((x) => !x.n && !x.main && !guard.isPaused(x.key));
    const b = own.filter((x) => guard.lastTook(x.key) !== undefined && !guard.refusedBefore(x.key, guard.lastTook(x.key)))
      .sort((x, y) => (y.project === "hiring") - (x.project === "hiring"))[0];
    // nothing it may send: an own account refused a value in this tab (every
    // value known was refused since, or first use's form value: an answer, not a
    // pause), so the pool accounts are only named; none ever answered: stop
    if (!b) { if (!own.some((x) => guard.tookOutdated(x.key) || guard.refusedAny(x.key))) guard.probeFailed(); return; }
    let s = null;
    guard.probing = true;
    try { s = await ad.open(b, guard.lastTook(b.key)); } catch { /* the guard noted the answer */ }
    finally { guard.probing = false; if (s) await ad.close(s); }
    // asked, but no answer either way (a lost connection): stop as before
    if (guard.probeDue) guard.probeFailed();
  }
  return ad;
}

// ---- the open vault in this tab ---------------------------------------------------
// The value each lock object of this tab was made from (memory only), so that
// checking a lock's pending.next costs no extra PBKDF2 when this tab made it.
const MADE_FROM = new WeakMap();
const madeFrom = (lock, value) => { if (lock) MADE_FROM.set(lock, value); return lock; };

// Holds the decrypted content, the document number (gen) last seen, and the
// lock keys this tab can seal with (in memory only). Every write goes through
// write(): a transaction that stops with "changed-elsewhere" if another device
// wrote meanwhile (store.js).
export class Session {
  constructor({ store, mainValue }) {
    this.store = store;
    this.mainValue = mainValue;   // the Leadership value this tab signed in with
    this.doc = null; this.gen = 0; this.content = null; this.locks = [];
  }

  // Learn the content and which of the document's locks this tab can seal.
  // The OLD lock of a Leadership change is the one without pending.next.
  // Round 1 S-M1: a lock may hold a Leadership pending.next only if that very
  // value is the lock's own key. Anyone who knows only the OLD Leadership
  // password could otherwise plant a "change" under the OLD lock with a new
  // value they chose, and Finish would set every Leadership account to it. A
  // next that doesn't open its own lock is dropped: that content is the
  // honest "nothing changed yet" state (Go on with the new value, or Cancel).
  async adopt(doc, known) {
    const mine = []; let best = null;
    for (const l of doc.locks) {
      const k = (known || []).find((x) => x && x.salt === l.salt && x.iter === l.iter);
      if (!k) continue;
      const r = await openWithLocks({ ...doc, locks: [l] }, [k]);
      if (!r) continue;
      let content = r.content;
      const p0 = content.pending;
      if (p0 && p0.role === "leadership" && p0.next) {
        let honest;
        if (MADE_FROM.has(k)) honest = MADE_FROM.get(k) === p0.next;
        else {
          let nl = null;
          try { nl = await makeLock(String(p0.next), { salt: l.salt, iter: l.iter }); } catch { nl = null; }
          honest = !!(nl && (await openWithLocks({ ...doc, locks: [l] }, [nl])));
          if (honest) madeFrom(k, p0.next);
        }
        if (!honest) content = withoutNext(content);
      }
      const p = content.pending;
      const hide = !!(p && p.role === "leadership" && !p.next);
      const { hideNext, ...lock } = k;
      const kept = hide ? { ...lock, hideNext: true } : lock;
      if (MADE_FROM.has(k)) madeFrom(kept, MADE_FROM.get(k));
      mine.push(kept);
      if (!best || !hide) best = content;
    }
    if (!best) throw fail("locked-out", "This page can't open the saved copy any more. Sign in again.");
    this.doc = doc; this.gen = doc.gen; this.content = best; this.locks = mine;
    return this;
  }

  // the document has a lock this tab can't seal (the other one of a change)
  get missingLock() { return !!this.doc && this.locks.length < this.doc.locks.length; }

  // mutate(copy) -> the new content. opts.locks: the locks to seal with
  // (default: this tab's). opts.cancel: allowed to drop the NEW lock.
  async write(mutate, opts = {}) {
    const locks = opts.locks || this.locks;
    const p = this.content && this.content.pending;
    // a tab that opened only the OLD lock of a Leadership change must never
    // write without the NEW one (it would lose the new value); only Cancel
    if (this.missingLock && locks.length < this.doc.locks.length && !(p && p.next) && !opts.cancel)
      throw fail("needs-next", "Type the new Admin password first.");
    let made = null;
    const doc = await this.store.write(this.gen, async () => {
      made = mutate(clone(this.content));
      return { v: 1, gen: this.gen + 1, locks: await seal(made, locks, this.gen + 1) };
    });
    const { pad, ...rest } = made;
    this.doc = doc; this.gen = doc.gen; this.content = { ...rest, v: 1, gen: doc.gen }; this.locks = locks;
    return this.content;
  }

  // After "changed-elsewhere": read the latest and open it with the keys this
  // tab has (no password). Throws "locked-out" if none opens it any more.
  async reload() {
    const doc = await this.store.read();
    if (!doc) throw fail("locked-out", "The saved copy is gone. Sign in again.");
    return this.adopt(doc, this.locks);
  }

  // A Leadership change started elsewhere and this tab opened the OLD lock:
  // the new password, typed again, must open the NEW lock ("Go on").
  async unlockNext(typed) {
    const p = this.content && this.content.pending;
    if (!p || p.role !== "leadership" || p.next || !this.missingLock) throw fail("not-needed", "Nothing to unlock.");
    const mineSalts = new Set(this.locks.map((l) => l.salt));
    const other = this.doc.locks.find((l) => !mineSalts.has(l.salt));
    let lock;
    try { lock = await makeLock(String(typed || ""), { salt: other.salt, iter: other.iter }); } catch { lock = null; }
    const r = lock && (await openWithLocks({ ...this.doc, locks: [other] }, [lock]));
    if (!r || !r.content.pending || r.content.pending.next !== typed) throw fail("not-next", "That is not the new Admin password typed when the change started.");
    await this.adopt(this.doc, [...this.locks, madeFrom(lock, typed)]);
    return this;
  }

  // drop keys and values (idle, hidden, log out)
  close() { this.content = null; this.locks = []; this.mainValue = null; this.doc = null; }
}

// One read of vault/main, then one PBKDF2 per lock until one opens.
// -> { state: "open", session } | { state: "first-use", expectGen: 0 }
//  | { state: "locked", reason: "old-password" | "refused", expectGen }
export async function openSession({ store, password }) {
  const doc = await store.read();
  if (!doc) return { state: "first-use", expectGen: 0 };
  let opened;
  try { opened = await openVault(doc, password); }
  catch (e) {
    if (e && e.code === "vault-refused") return { state: "locked", reason: "refused", expectGen: Number.isInteger(doc.gen) ? doc.gen : null };
    throw e;
  }
  if (!opened) return { state: "locked", reason: "old-password", expectGen: doc.gen };
  const session = new Session({ store, mainValue: password });
  await session.adopt(doc, [madeFrom(opened.lock, password)]);
  return { state: "open", session };
}

// ---- what each account should accept now (B.6.4) -------------------------------
// -> [{ value, kind }] in the order to try. For the role of a pending change it
// is the finishing order: done with next; in progress and unsure with next,
// then old; the rest with old. With only the OLD lock open (no next), done
// accounts are not checked at all.
export function expectedFor(content, a) {
  const p = content.pending;
  if (!p || p.role !== a.role) return [{ value: content.roles[a.role], kind: "old" }];
  const old = { value: currentFor(a, content.roles, p.from || {}), kind: "old" };
  const nxt = p.next ? { value: p.next, kind: "next" } : null;
  if (p.inProgress === a.key || [...(p.unsure || []), ...(p.skipped || [])].includes(a.key)) return nxt ? [nxt, old] : [old];
  if ((p.done || []).includes(a.key)) return nxt ? [nxt] : [];
  return [old];
}

// The quiet check when the page opens: one account at a time, closed at once.
// -> { results: [{ key, role, ok, why, kind, finishing, skipped }],
//      stale: { <role>: [keys] }, left: { <role>: [keys] }, finishing: [keys],
//      paused: [keys], stopped: "throttled" | null }
// A refusal for the role of a pending change goes on the Finish line
// (finishing), never into stale. onResult(r) is called after each account.
// An account Firebase paused is listed in paused and the check goes on; it
// stops only when the guard says this device is paused (two in a row).
// roles: only these roles' accounts (the page checks one row at a time).
// The pool (break-it, rebuilt Dec 2026): the role's own accounts go first, and
// only they can put the role in stale. A pool account is asked the saved value
// only once an own account of its role took it in this check, and never while
// a change of its role is pending (Finish deals with those). One that refuses
// it is left behind (left), as is one in left (keys the page remembers from
// an earlier check of this same saved copy: not asked again), and so is one
// that is switched off (break-it v2 round 4: one a change left behind that
// way was named nowhere after Finish without it, still on the old value).
export async function quietCheck({ auth, session, guard }, { onResult = () => {}, roles = ROLES, left = [] } = {}) {
  const content = session.content;
  const ad = guarded(auth, guard, { skipKnown: true });
  const out = { results: [], stale: {}, left: {}, finishing: [], paused: [], stopped: null };
  const inUse = new Set();   // roles whose saved value an own account took in this check
  const note = (r) => {
    out.results.push(r);
    if (!r.ok && r.why === "refused") {
      if (r.finishing) out.finishing.push(r.key);
      else { const to = isPool(r.key) ? out.left : out.stale; (to[r.role] = to[r.role] || []).push(r.key); }
    } else if (!r.ok && r.why === "disabled" && isPool(r.key) && !r.finishing) (out.left[r.role] = out.left[r.role] || []).push(r.key);
    onResult(r);
  };
  for (const a of ownFirst(ACCOUNTS.filter((x) => roles.includes(x.role)))) {
    const tries = expectedFor(content, a);
    if (!tries.length) continue;
    const finishing = !!(content.pending && content.pending.role === a.role);
    if (a.n && !inUse.has(a.role)) continue;   // (never while its role's change is pending: see inUse)
    if (a.n && left.includes(a.key)) { note({ key: a.key, role: a.role, ok: false, why: "refused", kind: null, finishing, skipped: true }); continue; }
    if (a.main) {
      // signed in to it a moment ago with mainValue: no sign-in needed
      const hit = tries.find((t) => t.value === session.mainValue);
      note({ key: a.key, role: a.role, ok: !!hit, why: hit ? null : "refused", kind: hit ? hit.kind : null, finishing });
      continue;
    }
    if (guard && guard.throttled) { out.stopped = "throttled"; break; }
    if (guard && guard.isPaused(a.key)) {
      // paused a moment ago: not asked again until the pause is over
      out.paused.push(a.key);
      note({ key: a.key, role: a.role, ok: false, why: "throttled", kind: null, finishing, skipped: true });
      continue;
    }
    let res = null;
    for (const t of tries) {
      let s = null;
      try { s = await ad.open(a, t.value); res = { key: a.key, role: a.role, ok: true, why: null, kind: t.kind, finishing }; break; }
      catch (e) {
        // (the guard's stop, found by a pool probe: this account was not asked)
        if (e && e.device) { out.stopped = "throttled"; break; }
        res = { key: a.key, role: a.role, ok: false, why: whyOf(e), code: e && e.code, kind: null, finishing, ...(e && e.known ? { skipped: true } : {}) };
        if (!isRefusal(e)) break;
      } finally { if (s) await ad.close(s); }
    }
    if (out.stopped) break;
    note(res);
    if (res.ok && !a.n && !finishing) inUse.add(a.role);
    if (res && res.why === "throttled") {
      out.paused.push(a.key);
      if (!guard || guard.throttled) { out.stopped = "throttled"; break; }
    }
  }
  return out;
}

// ---- a change, start to finish (B.5.3) ------------------------------------------
// ctx: { auth, session, guard, now }
//   blockedBy(content, role): null, or the message why Change is off
export function blockedBy(content, role) {
  const p = content && content.pending;
  if (!p) return null;
  if (p.role !== role) return `Finish or cancel the ${ROLE_WORD[p.role]} change first.`;
  return "Finish this change first.";
}

// keep only accounts of the role whose value differs from the saved one
const cleanFrom = (content, role, from) => Object.fromEntries(Object.entries(from || {})
  .filter(([k, v]) => { const a = byKey(k); return a && a.role === role && v && v !== content.roles[role]; }));

// 1. Check first: each account of the role with its current value. Nothing changes.
// known: { <account key>: value } every account value this tab already knows
// differs from the saved one, for ANY role (the rows' "not the same in every
// tool", pending.from). The other roles' hiring accounts are proven with those,
// so two roles whose hiring accounts both differ don't stop each other's
// Check (round 2 N-M1). left: pool accounts the page found left behind (not asked).
export async function checkFirst({ auth, session, guard }, role, from = {}, known = {}, left = []) {
  const c = session.content;
  const others = Object.fromEntries(Object.entries({ ...((c.pending && c.pending.from) || {}), ...known })
    .filter(([k, v]) => { const a = byKey(k); return a && a.role !== role && v && v !== c.roles[a.role]; }));
  return preflight(guarded(auth, guard, { skipKnown: true }), [role], c.roles, { ...others, ...cleanFrom(c, role, from) }, [], left);
}

// 2. Start (one write): pending, and for Leadership the NEW lock (the OLD lock
// is marked hideNext, so it never holds the new value).
export async function startChange({ session, now = today }, role, value, from = {}) {
  const c = session.content;
  if (c.pending) throw fail("pending-other", blockedBy(c, role));
  const errs = validateChange(c, role, value, value, from);
  if (errs.length) throw fail("invalid", errs[0], { errors: errs });
  let locks = session.locks;
  if (role === "leadership") {
    if (session.locks.length !== 1) throw fail("bad-locks", "Reload the page and try again.");
    const { hideNext, ...old } = session.locks[0];
    const oldLock = { ...old, hideNext: true };
    if (MADE_FROM.has(session.locks[0])) madeFrom(oldLock, MADE_FROM.get(session.locks[0]));
    locks = [oldLock, madeFrom(await makeLock(value), value)];
  }
  const f = cleanFrom(c, role, from);
  return session.write((x) => {
    x.pending = { role, next: value, ...(Object.keys(f).length ? { from: f } : {}), startedAt: now(), done: [], inProgress: null, unsure: [] };
    return x;
  }, { locks });
}

// 3 to 5: each account in order (inProgress written first, then done), verify,
// finish. The write recording this page's own account as done drops the OLD
// lock. Used for a new change and for Finish (from the recorded progress).
// -> { ok: true } | { ok: false, stage: "change" | "verify" | "finish", failedAt, error, done, bad }
//  | { ok: false, stage: "partial", done, skipped, left }: every account but the
//    pool accounts left behind has the new value; the change stays pending
//    (Finish tries them again, finishWithout saves it without them)
// skipNow: pool accounts Check left behind in this same run (not asked again)
export async function runChange({ auth, session, guard, now = today, onProgress = () => {} }, { skipNow = [] } = {}) {
  const p0 = session.content.pending;
  if (!p0) return { ok: true, stage: "none" };
  if (!p0.next) throw fail("needs-next", "Type the new Admin password first.");
  const role = p0.role, next = { [role]: { value: p0.next } };
  const ad = guarded(auth, guard);
  const record = async (prog) => {
    const dropOld = role === "leadership" && prog.done.includes(MAIN_KEY) && session.locks.some((l) => l.hideNext);
    await session.write((x) => {
      const { skipped, ...rest } = x.pending, sk = prog.skipped || skipped || [];
      // an account left behind is not "not confirmed" any more: Finish tries it as one
      const unsure = (x.pending.unsure || []).filter((k) => k !== prog.settled && !sk.includes(k));
      x.pending = { ...rest, done: prog.done, inProgress: prog.inProgress, unsure, ...(sk.length ? { skipped: sk } : {}) };
      return x;
    }, dropOld ? { locks: session.locks.filter((l) => !l.hideNext) } : {});
    if (role === "leadership" && prog.done.includes(MAIN_KEY)) session.mainValue = p0.next;
    onProgress({ done: prog.done, inProgress: prog.inProgress });
  };
  const r = await applyChange(ad, [role], session.content.roles, next, { overrides: p0.from || {}, progress: p0, record, guard, skipNow });
  if (r.failedAt) return { ok: false, stage: "change", ...r };
  onProgress({ done: r.done, inProgress: null, verifying: true });
  const bad = await verify(ad, [role], next, guard, r.skipped);
  if (bad.length) {
    // not confirmed is not the same as wrong: Finish tries those with the new
    // value first. They stay in done (they may well have it: no Cancel now)
    // and are listed in unsure beside it (round 1 L-M1).
    const keys = bad.map((b) => b.key);
    const doneNow = r.done;
    let error = null;
    try {
      await session.write((x) => { x.pending = { ...x.pending, done: doneNow, inProgress: null, unsure: keys }; return x; });
    } catch (e) { error = e; }
    const why = bad.find((b) => b.why !== "refused") || bad[0];
    if (!error && guard && guard.throttled) error = devicePaused();
    return { ok: false, stage: "verify", failedAt: why.key, done: doneNow, bad,
      error: error || Object.assign(new Error("verify"), { code: why.why === "refused" ? "mismatch" : why.code || why.why }) };
  }
  if (r.skipped.length) return { ok: false, stage: "partial", failedAt: null, done: r.done, skipped: r.skipped, left: r.left, error: null };
  try {
    await session.write((x) => { x.roles[role] = p0.next; x.changedAt = { ...(x.changedAt || {}), [role]: now() }; x.pending = null; return x; });
  } catch (e) { return { ok: false, stage: "finish", failedAt: null, done: r.done, error: e }; }
  if (role === "leadership") session.mainValue = p0.next;
  return { ok: true };
}

// Change now: Check first, Start, then run. -> { ok, stage, ... }; a refusal
// at Check is { ok: false, stage: "check", results } (the stale flow).
// left: pool accounts the page already found left behind (quietCheck's left)
export async function changePassword(ctx, role, value, { from = {}, known = {}, left = [] } = {}) {
  // this device looks paused: nothing is sent and nothing starts (review round 5)
  const paused = () => ({ ok: false, stage: "paused", failedAt: null, done: [], error: devicePaused() });
  if (ctx.guard && ctx.guard.throttled) return paused();
  const pre = await checkFirst(ctx, role, from, known, left);
  if (!pre.ok && ctx.guard && ctx.guard.throttled) return paused();
  if (!pre.ok) {
    // a refusal may only mean another device changed a password meanwhile:
    // one read of the vault tells (then it is "changed elsewhere", not stale)
    let live = null;
    try { live = await ctx.session.store.read(); } catch { live = null; }
    if (live && live.gen !== ctx.session.gen) throw fail("changed-elsewhere", TEXT.changedElsewhere);
    return { ok: false, stage: "check", results: pre.results };
  }
  await startChange(ctx, role, value, from);
  // Check didn't send the saved value to a pool account no own account took it
  // from ("unasked": both own accounts were on other values). That is not left
  // behind: the change asks it after voting ed@ took its value, like the rest
  // (break-it v2: skipping it left all 39 behind as "changed outside").
  const leftNow = pre.left.filter((x) => x.why !== "unasked");
  const r = await runChange(ctx, { skipNow: leftNow.map((x) => x.key) });
  // the partial step names every account left behind, Check's too
  return r.stage === "partial" ? { ...r, left: [...leftNow, ...r.left] } : r;
}

// Finish the change: pending.next from the vault, nothing typed (except the
// one Leadership case: unlockNext first).
export async function finishChange(ctx) {
  const p = ctx.session.content.pending;
  if (!p) return { ok: true, stage: "none" };
  if (!p.next) throw fail("needs-next", "Type the new Admin password first.");
  return runChange(ctx);
}

// Cancel only while nothing was touched: done empty and nothing in progress.
// One write drops pending (and for Leadership the NEW lock).
export function canCancel(session) {
  const p = session.content && session.content.pending;
  // (an account left behind is skipped only after ed@ was done or in progress)
  if (!p || (p.done || []).length || p.inProgress || (p.unsure || []).length) return false;
  // Leadership: only a tab holding the OLD lock can keep it (a tab that opened
  // only the NEW one can't seal the OLD one again)
  if (p.role === "leadership") return session.locks.some((l) => l.hideNext);
  return true;
}
export async function cancelChange({ session }) {
  if (!canCancel(session)) throw fail("cannot-cancel", "This change can't be cancelled any more, because an account already has the new password. Press Finish the change.");
  const p = session.content.pending;
  let locks = session.locks;
  if (p.role === "leadership") {
    const old = session.locks.find((l) => l.hideNext) || session.locks[0];
    const { hideNext, ...plainLock } = old;
    locks = [plainLock];
  }
  return session.write((x) => { x.pending = null; return x; }, { locks, cancel: true });
}

// A change is partial when every account of its role has the new value except
// pool accounts left behind (pending.skipped), and nothing is in progress or
// unconfirmed. It can't be cancelled, and while it is pending no other change
// can start, so someone keeping one pool account paused could hold every Admin
// and Guest change up. So it can be finished without them: the new value is
// saved, and the quiet check names each one as left behind afterwards (it
// doesn't take the saved value). Show and Copy give the new value meanwhile.
function partialNow(p) {
  if (!p || !p.next || p.inProgress || (p.unsure || []).length || !(p.skipped || []).length) return false;
  const done = new Set(p.done || []), sk = new Set(p.skipped);
  return accountsFor([p.role]).every((a) => done.has(a.key) || (sk.has(a.key) && a.n));
}
export const canLeaveBehind = (session) => partialNow(session.content && session.content.pending);
export async function finishWithout({ session, now = today }) {
  if (!canLeaveBehind(session)) throw fail("cannot-leave", "Finish this change first.");
  return session.write((x) => {
    x.roles[x.pending.role] = x.pending.next; x.changedAt = { ...(x.changedAt || {}), [x.pending.role]: now() }; x.pending = null;
    return x;
  });
}
// what Show and Copy give for a role (the new value while its change is partial)
export function shownValue(content, role) {
  const p = content && content.pending;
  return p && p.role === role && partialNow(p) ? p.next : content.roles[role];
}

// Part way, an account accepts neither the saved value nor the new one: a
// person types the one in use; it goes into pending.from (one write).
// -> { outcome: "refused" | "saved" | "already" | "throttled" | "error" }
export async function fixAccount({ auth, session, guard }, key, typed) {
  const p = session.content.pending, a = byKey(key);
  if (!p || !a || a.role !== p.role || a.main) throw fail("not-needed", "Nothing to fix.");
  if (guard) guard.forget(key);
  const ad = guarded(auth, guard);
  let s = null;
  try { s = await ad.open(a, typed); }
  catch (e) { return { outcome: isRefusal(e) ? "refused" : whyOf(e) === "throttled" ? "throttled" : "error", error: e }; }
  finally { if (s) await ad.close(s); }
  if (typed === p.next) return { outcome: "already" };
  await session.write((x) => { x.pending = { ...x.pending, from: { ...(x.pending.from || {}), [key]: typed } }; return x; });
  return { outcome: "saved" };
}

// ---- the stale flow (B.5.5) ------------------------------------------------------
// A person typed the value in use for one account of a role (never the role of
// a pending change). status: { <key>: "ok" | "refused" } from the quiet check.
// known: { <key>: value } accounts already found. -> {
//   outcome: "refused"     (that didn't work either; nothing saved)
//          | "need-more"   (keys: other accounts of the role still unknown)
//          | "ok"          (it is the saved value after all)
//          | "save"        (every account takes value, unlike the other roles: saveStale)
//          | "same-as-other" (otherRole: not saved; open Change with from)
//          | "differ"      (the accounts differ, or the own accounts agree on a
//                           value the pool was never asked against: open Change with from)
//          | "throttled" | "error" (key: the account that answered so),
//   known, from, value }
export async function checkTyped({ auth, session, guard }, role, key, typed, { status = {}, known = {} } = {}) {
  const c = session.content, a = byKey(key);
  if (!a || a.role !== role) throw fail("not-needed", "Nothing to check.");
  // never during a pending change: not for its role (that row offers Finish),
  // and not for another (round 1 m4: the result could not be saved anyway)
  if (c.pending && c.pending.role === role) throw fail("pending-role", "Finish this change first.");
  if (c.pending) throw fail("pending-other", blockedBy(c, role));
  const k = { ...known };
  const unasked = [];   // pool accounts never sent the saved value (no own account took it)
  const ad = guarded(auth, guard);
  const tryOne = async (acct, v) => {
    if (acct.main) return v === session.mainValue ? "ok" : "refused";
    // a pool account is never sent a value it refused in this tab (as preflight
    // and applyChange: break-it v2 round 6, each press sent all 39 again)
    if (acct.n && guard && guard.refusedBefore(acct.key, v)) return "refused";
    let s = null;
    try { s = await ad.open(acct, v); return "ok"; }
    // a switched-off pool account answers "disabled": it is left behind like one
    // that refuses (R1/R2), never "No connection" (break-it v2, round 5)
    catch (e) { const w = whyOf(e); return isRefusal(e) ? "refused" : w === "throttled" ? "throttled" : w === "disabled" && acct.n ? "disabled" : "error"; }
    finally { if (s) await ad.close(s); }
  };
  if (guard && guard.throttled) return { outcome: "throttled", known: k };   // this device looks paused: nothing sent
  if (guard) guard.forget(key);      // a person typed it
  const first = await tryOne(a, typed);
  if (first !== "ok") return { outcome: first === "disabled" ? "error" : first, known: k, key };
  k[key] = typed;
  const unknown = [];
  // the values (other than the saved one) the own accounts were found on, the
  // pool account's own project first, then the typed one
  const poolTries = (b) => {
    const own = Object.keys(k).filter((x) => !isPool(x) && byKey(x) && !byKey(x).main)
      .sort((x, y) => (byKey(y).project === b.project) - (byKey(x).project === b.project) || (y === key) - (x === key));
    return [...new Set(own.map((x) => k[x]))].filter((v) => v !== c.roles[role]);
  };
  // the own accounts first: a pool account is sent the saved value only once one
  // of them took it (or, below, once another pool account took a value they were
  // found on), and one that takes neither is left behind (named by the
  // quiet check the page runs again right after saving), never a dialog of its own
  for (const b of ownFirst(accountsFor([role]))) {
    if (b.key in k) continue;
    if (b.main) { k[b.key] = session.mainValue; continue; }
    if (status[b.key] === "ok") { k[b.key] = c.roles[role]; continue; }
    // the pool only once every own account is known: its answers would be
    // thrown away with "need-more", and asked again on the next press (round 6)
    if (b.n && unknown.length) break;
    // refused (or not checked yet): try the typed value once; a pool account
    // also each other value an own account was found on, its own project's
    // first (the next press of a "need-more" types another own account's value)
    let t = "refused";
    for (const v of b.n ? poolTries(b) : [typed]) {
      t = await tryOne(b, v);
      if (t === "ok") { k[b.key] = v; break; }
      if (t !== "refused") break;
    }
    if (t === "ok") continue;
    if (t === "error") return { outcome: t, known: k, key: b.key };
    if (b.n) {
      if (t === "refused" && status[b.key] !== "refused") {
        if (Object.keys(k).some((x) => !isPool(x) && k[x] === c.roles[role])) {
          const t2 = await tryOne(b, c.roles[role]);
          if (t2 === "ok") k[b.key] = c.roles[role];
          if (t2 === "error") return { outcome: t2, known: k, key: b.key };
        } else unasked.push(b.key);
      }
      continue;
    }
    if (t !== "refused") return { outcome: t, known: k, key: b.key };
    if (status[b.key] !== "refused") {
      const t2 = await tryOne(b, c.roles[role]);
      if (t2 === "ok") { k[b.key] = c.roles[role]; continue; }
      if (t2 !== "refused") return { outcome: t2, known: k, key: b.key };
    }
    unknown.push(b.key);
  }
  if (unknown.length) return { outcome: "need-more", keys: unknown, known: k };
  // some pool account took a value the own accounts were found on: the outside
  // reset reached the pool but maybe not all of it, so the rest are asked the
  // saved value now. One that takes it makes the accounts differ (Change moves
  // it); one that takes neither is left behind (break-it v2 round 9: one pool
  // account taking it was enough to save it, stranding the other 38)
  if (unasked.length && Object.keys(k).some((x) => isPool(x) && k[x] !== c.roles[role])) {
    for (const key of unasked.splice(0)) {
      const t2 = await tryOne(byKey(key), c.roles[role]);
      if (t2 === "ok") k[key] = c.roles[role];
      if (t2 === "error") return { outcome: t2, known: k, key };
    }
  }
  return sortOut(c, role, k, unasked);
}

// unasked: pool accounts that refused the typed value and were never sent the
// saved value, because no own account took it and no pool account took the
// typed one (checkTyped asks them the saved value when one did: round 9). The
// outside reset did not reach the pool, so it is most likely still on the
// saved value: the typed one is not saved for the role ("save" would leave
// all 39 behind on the old password: break-it v2, own accounts both reset to
// the same value). Change opens instead, and asks them the saved value after
// voting ed@ (preflight's "unasked").
function sortOut(c, role, k, unasked = []) {
  // (pool accounts left behind are not in k)
  const keys = accountsFor([role]).map((b) => b.key).filter((x) => x in k);
  const values = [...new Set(keys.map((x) => k[x]))];
  const from = Object.fromEntries(keys.filter((x) => k[x] !== c.roles[role]).map((x) => [x, k[x]]));
  if (values.length > 1) return { outcome: "differ", known: k, from };
  const v = values[0];
  if (v === c.roles[role]) return { outcome: "ok", known: k };
  const otherRole = ROLES.find((o) => o !== role && c.roles[o] === v);
  if (otherRole) return { outcome: "same-as-other", otherRole, known: k, from };
  if (unasked.length) return { outcome: "differ", known: k, from };
  return { outcome: "save", value: v, known: k };
}

// After a reload (another device wrote): the roles whose remembered "the
// tools disagree" values may be out of date, because that role's saved value
// or date moved, or a change of it started, finished or was cancelled
// elsewhere (round 3). The page forgets those values; the quiet check finds
// the truth again.
export function movedRoles(before, after) {
  const pRole = (c) => (c && c.pending ? c.pending.role : null);
  const at = (c, r) => ((c && c.changedAt) || {})[r] ?? null;
  return ROLES.filter((r) => !before || !after
    || before.roles[r] !== after.roles[r] || at(before, r) !== at(after, r)
    || (pRole(before) === r) !== (pRole(after) === r) || pRole(after) === r);
}

// "save": the role's saved value becomes the one every account takes (one
// write). Its "changed" date is not known, so it is cleared.
export async function saveStale({ session }, role, value) {
  const c = session.content;
  if (c.pending) throw fail("pending-other", blockedBy(c, role));
  if (ROLES.some((o) => o !== role && c.roles[o] === value)) throw fail("invalid", sameAsText(role, ROLES.find((o) => o !== role && c.roles[o] === value)));
  return session.write((x) => { x.roles[role] = value; x.changedAt = { ...(x.changedAt || {}), [role]: null }; return x; });
}

// ---- first use and recovery (B.5.6) ------------------------------------------------
// No vault (expectGen 0), or no lock opens with the signed-in password
// (expectGen = the document's gen; the new copy replaces it).
// The role's own accounts are asked first, then the pool (ownFirst, as the
// checks); a device stop is "throttled" with no key (TEXT.throttled).
// typed: { ed, guest } in use now. overrides: { <key>: value } typed for one
// account in the stale dialog. proven: { <key>: value } accounts already
// proven (not tried again). leave: save even if pool accounts refuse (they are
// left behind; the dialog's "Save without"). -> {
//   outcome: "refused" (keys, own accounts first; when all are pool accounts,
//            the dialog can save without them) | "form-wrong" (role: no account takes the form's value)
//          | "same" (roles)
//          | "saved" (session, differ, left: pool accounts paused or switched
//            off, and with leave those that took none of the values: left behind)
//          | "throttled" | "disabled" | "error" (key), proven }
// differ: { <role>: from } for a role whose accounts take different values:
// open its Change with that from straight away (the change's start write
// records it; if cancelled, the quiet check finds it again).
export async function firstUse({ auth, store, guard, mainValue, expectGen = 0 }, typed, { overrides = {}, proven = {}, leave = false } = {}) {
  const current = { leadership: mainValue, ed: typed.ed, guest: typed.guest };
  const errs = validateCurrent(ROLES, current);
  if (errs.length) return { outcome: "invalid", errors: errs, proven };
  const ad = guarded(auth, guard);
  const pr = { ...proven };
  const toolOf = (a) => `${a.role} ${a.project}`;
  const formNo = {};          // tool -> accounts that refused the form's value in this call
  const opened = new Set();   // tools whose cut-off accounts are tried after all
  let cut = {};               // tool -> accounts not sent the form's value (the cap)
  const wrongNow = new Set(); // accounts that refused a value in this call: at most one wrong try each per press
  const gone = new Set();     // pool accounts paused or switched off in this call: left behind
  // accounts of a's tool that refused the form's value, in this call or before (the guard)
  const noOf = (a, form) => Math.max(formNo[toolOf(a)] || 0,
    guard ? accountsFor([a.role]).filter((b) => b.project === a.project && guard.refusedBefore(b.key, form)).length : 0);
  const tryOne = async (a, v) => {
    let s = null;
    try { s = await ad.open(a, v); pr[a.key] = v; return null; }
    catch (e) {
      // this device looks paused (the guard's stop): said as such, never as this account's pause
      if (e && e.device) return { outcome: "throttled", key: null, proven: pr };
      const why = whyOf(e);
      // a pool account paused or switched off is left behind (typing a value can't help)
      if (why !== "refused" && a.n && leaveBehind(e)) { wrongNow.add(a.key); gone.add(a.key); return "refused"; }
      if (why !== "refused") return { outcome: why === "rules" ? "error" : why, key: a.key, proven: pr };
      if (v === current[a.role]) formNo[toolOf(a)] = (formNo[toolOf(a)] || 0) + 1;
      wrongNow.add(a.key);
      return "refused";
    } finally { if (s) await ad.close(s); }
  };
  const sweep = async () => {
    const refused = []; cut = {};
    // the role's own accounts first, then the pool (as quietCheck and preflight):
    // the F322 probe then has an own account's answer (break-it v2 round 8:
    // three paused pool accounts asked before committee@ stopped this device)
    for (const a of ownFirst(ACCOUNTS)) {
      if (a.key in pr) continue;
      if (a.main) { pr[a.key] = mainValue; continue; }
      const mine = accountsFor([a.role]), form = current[a.role], typedHere = overrides[a.key], tool = toolOf(a);
      // what a person typed for this account, then a value another account of
      // its role already took (the dialog's answer for one ED account is tried on
      // the other refused ones: review 2026-12-12, a typo once meant 21 prompts),
      // then the form's value
      const tries = [...new Set([typedHere, ...mine.filter((b) => b.key in pr).map((b) => pr[b.key]), form].filter(Boolean))];
      let took = false;
      for (const v of tries) {
        // at most one wrong try per account per press (review round 4)
        if (wrongNow.has(a.key)) break;
        // never resend a value this account already refused (only a value typed for it)
        if (v !== typedHere && guard && guard.refusedBefore(a.key, v)) continue;
        // the form's value refused by two accounts of this role in this tool (now
        // or on an earlier press), and taken by none of them, is probably mistyped:
        // not sent to the tool's other accounts (each wrong try counts toward
        // Firebase pausing that account)
        if (v === form && v !== typedHere && !opened.has(tool) && noOf(a, form) >= 2
          && !mine.some((b) => b.project === a.project && pr[b.key] === form)) { (cut[tool] = cut[tool] || []).push(a.key); continue; }
        const r = await tryOne(a, v);
        if (r === null) { took = true; break; }
        if (r !== "refused") return { stop: r };
      }
      if (!took) refused.push(a.key);
    }
    return { refused };
  };
  let res = await sweep();
  if (res.stop) return res.stop;
  // Before calling the form's value wrong, ask the LAST account of a cut-off tool
  // once: a password change that stopped part way leaves the first accounts on
  // the new value and the rest on the old one (review round 2).
  // Asked: the last cut-off account that has had no wrong try in this press and
  // never refused the form's value; not when the tool already refused it three
  // times and no account of the role took it (the same typo pressed again).
  let again = false;
  for (const [tool, keys] of Object.entries(cut)) {
    const [role] = tool.split(" "), form = current[role];
    const ask = [...keys].reverse().map(byKey).find((b) => !wrongNow.has(b.key) && !(guard && guard.refusedBefore(b.key, form)));
    if (!ask) continue;
    if (noOf(ask, form) >= 3 && !accountsFor([role]).some((b) => pr[b.key] === form)) continue;
    const r = await tryOne(ask, form);
    if (r === null) { opened.add(tool); again = true; } else if (r !== "refused") return r;
  }
  if (again) { res = await sweep(); if (res.stop) return res.stop; }
  const refused = res.refused;
  // no account of a role takes the form's value and none was typed for one:
  // the form's field is wrong (said on the form, not one dialog per account)
  for (const r of ["ed", "guest"]) {
    const mine = accountsFor([r]);
    if (mine.every((b) => refused.includes(b.key) && !overrides[b.key])) return { outcome: "form-wrong", role: r, proven: pr };
  }
  // only the own accounts decide (break-it v2). A pool account paused or switched
  // off is left behind. One that refuses is asked about in the dialog (its answer
  // may cover the others, say after a change that stopped part way), but never
  // blocks: with leave (the dialog's "Save without"), it is left behind too. The
  // quiet check names them once the copy is saved (repair: add-ed-accounts.py).
  // The own accounts come first: the dialog asks about keys[0], and offers
  // "Save without" only once just extra accounts are left (break-it v2 round 7:
  // one unknown extra account asked before hiring committee@ blocked the copy).
  const ask = ownFirst(refused.map(byKey)).map((a) => a.key).filter((k) => !gone.has(k));
  if (ask.some((k) => !isPool(k)) || (ask.length && !leave)) return { outcome: "refused", keys: ask, proven: pr };
  const left = refused.filter((k) => isPool(k));
  const roles = {}, differ = {};
  for (const r of ROLES) {
    const keys = accountsFor([r]).map((a) => a.key).filter((k) => k in pr);
    const vals = keys.map((k) => pr[k]);
    // Leadership is the value that signed in; else the typed one if an account
    // takes it, else the first account's
    roles[r] = r === "leadership" ? mainValue : vals.includes(current[r]) ? current[r] : vals[0];
    const from = Object.fromEntries(keys.filter((k) => pr[k] !== roles[r]).map((k) => [k, pr[k]]));
    if (Object.keys(from).length) differ[r] = from;
  }
  if (new Set(Object.values(roles)).size !== 3) return { outcome: "same", roles: ROLES.filter((r) => ROLES.some((o) => o !== r && roles[o] === roles[r])), proven: pr };
  const lock = await makeLock(mainValue);
  const content = { roles, pending: null, changedAt: { leadership: null, ed: null, guest: null } };
  const gen = (expectGen || 0) + 1;
  const doc = await store.write(expectGen || 0, async () => ({ v: 1, gen, locks: await seal(content, [lock], gen) }));
  const session = new Session({ store, mainValue });
  await session.adopt(doc, [madeFrom(lock, mainValue)]);
  return { outcome: "saved", session, differ, left, proven: pr };
}

// ---- the Firebase adapter -----------------------------------------------------------
// Helpers are separate Firebase apps whose sign-in lives in MEMORY only
// (initializeAuth with inMemoryPersistence, never getAuth), closed and deleted
// at once. Only the pinned account counts: a sign-in that lands on another uid
// is a refusal. The page's own Leadership account is checked by
// re-authenticating the signed-in user (known by uid, never by email).
//   sdk: { initializeApp, deleteApp, initializeAuth, inMemoryPersistence,
//          signInWithEmailAndPassword, updatePassword, signOut,
//          reauthenticateWithCredential, EmailAuthProvider }
export function makeFirebaseAdapter(sdk, { mainAuth, configs = CONFIGS, connect = null }) {
  let n = 0;
  return {
    async open(a, password) {
      if (!a.uid) throw fail("not-set-up", "This page is not ready yet.");
      if (a.main) {
        const user = mainAuth && mainAuth.currentUser;
        if (!user || user.uid !== a.uid) throw fail("signed-out", "You were logged out.");
        await sdk.reauthenticateWithCredential(user, sdk.EmailAuthProvider.credential(user.email || a.email, password));
        return { main: true, user };
      }
      const app = sdk.initializeApp(configs[a.project], `pw-${Date.now().toString(36)}-${n++}`);
      const auth = sdk.initializeAuth(app, { persistence: sdk.inMemoryPersistence });
      if (connect) connect(auth, a.project);
      try {
        const cred = await sdk.signInWithEmailAndPassword(auth, a.email, password);
        if (!cred || !cred.user || cred.user.uid !== a.uid) throw refusal();
        return { app, auth, user: cred.user };
      } catch (e) { try { await sdk.signOut(auth); } catch { /* none */ } try { await sdk.deleteApp(app); } catch { /* gone */ } throw e; }
    },
    async update(s, value) { await sdk.updatePassword(s.user, value); },
    async close(s) {
      if (!s || s.main) return;
      try { await sdk.signOut(s.auth); } catch { /* already */ }
      try { await sdk.deleteApp(s.app); } catch { /* already */ }
    },
  };
}

// ---- the gate (B.6.2) -----------------------------------------------------------------
// Sign in this page's own app (initializeAuth with inMemoryPersistence, set up
// by the page) as the Leadership account; only the pinned uid counts.
// (account and ready are for the tests; the page passes neither)
export async function signInGate(sdk, mainAuth, password, { account = byKey(MAIN_KEY), ready = isSetUp } = {}) {
  const a = account;
  if (!a.uid || !ready()) throw fail("not-set-up", "This page is not ready yet.");
  const cred = await sdk.signInWithEmailAndPassword(mainAuth, a.email, password);
  if (!cred || !cred.user || cred.user.uid !== a.uid) {
    try { await sdk.signOut(mainAuth); } catch { /* local anyway */ }
    throw refusal();
  }
  return cred.user;
}

export function signInError(e) {
  const c = (e && e.code) || "";
  if (c === "not-set-up") return "This page is not ready yet. Ask the person who looks after the ED tools to finish setting it up.";
  if (c === "app/sdk-unreachable")
    return "Couldn't load the sign-in service. A hospital network, VPN or content blocker may be blocking www.gstatic.com. Try mobile data.";
  if (c.includes("too-many-requests")) return TEXT.throttled;   // one wording everywhere
  if (c.includes("network")) return "Network problem. Check your connection and try again.";
  if (c.includes("user-disabled")) return "The Admin account is switched off. The department account can switch it back on in the Firebase console.";
  if (isRefusal(e)) return "Incorrect password.";
  return "Couldn't sign in. Please try again.";
}

// 3 wrong passwords on this device, then a wait that grows (break-it F253: about
// 10 wrong tries pause the one Admin account for everyone, Patient Hub
// statistics included): 30 seconds after the 3rd, 2 minutes after the 6th, 10
// minutes after the 9th and each later 3. A right password starts again, and so
// does an hour with no wrong try (counted from the last wrong try or the end of
// the last wait, whichever is later). ls: { get, set, del } (the page's guarded
// localStorage). Only counts and times are kept: { n, block, until, at }.
export const GATE_KEY = "ed_pw_gate";
export const GATE_WAITS = Object.freeze([TIMING.gatePauseMs, 2 * 60000, 10 * 60000]);
function gateState(ls) { try { const g = JSON.parse(ls.get(GATE_KEY) || "{}"); return g && typeof g === "object" ? g : {}; } catch { return {}; } }
export const gatePausedFor = (ls, now = Date.now()) => Math.max(0, (Number(gateState(ls).until) || 0) - now);
// -> the wait it started, in ms (0: none)
export function gateWrong(ls, now = Date.now()) {
  const o = gateState(ls);
  const g = { n: Number(o.n) || 0, block: Number(o.block) || 0, until: Number(o.until) || 0, at: Number(o.at) || 0 };
  const last = Math.max(g.at, g.until);
  if (last && now - last > 60 * 60000) { g.n = 0; g.block = 0; }
  g.n += 1; g.at = now;
  let wait = 0;
  if (g.n >= 3) { wait = GATE_WAITS[Math.min(g.block, GATE_WAITS.length - 1)]; g.n = 0; g.block += 1; g.until = now + wait; }
  ls.set(GATE_KEY, JSON.stringify(g));
  return wait;
}
export const gateRight = (ls) => ls.del(GATE_KEY);
// Values the gate refused on this page load, in memory only, held back (not
// sent again) for a minute: a browser filling in a saved wrong password, pressed
// again, adds no wrong try. Only a minute: the Admin password may be changing
// to that very value on another device.
export function makeGate({ now = () => Date.now(), holdMs = 60000 } = {}) {
  const at = new Map();   // value -> when it was refused (memory only)
  return {
    refused: (v) => { at.set(v, now()); },
    held: (v) => at.has(v) && now() - at.get(v) < holdMs,
    clear: () => { at.clear(); },
  };
}
const waitWords = (ms) => (ms >= 60000 ? `${Math.round(ms / 60000)} minute${Math.round(ms / 60000) === 1 ? "" : "s"}` : `${Math.round(ms / 1000)} seconds`);
// wait: the wait in ms that just started (0: none)
export const gateWrongText = (wait) => "Incorrect password. This page needs the Admin password."
  + (wait ? ` To protect the accounts, wait ${waitWords(wait)} before trying again. Wrong tries also pause Patient Hub statistics.` : "");

// ---- words for the page (all plain, no value in any of them) ---------------------------
const shortDay = (iso) => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""; };
export const longDay = (iso) => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : ""; };
const toolTitle = (a) => TOOL_TITLE[a.project];
// "Motion Voting's ED account", or "Motion Voting's ED account 3" for one of the thirty-nine more
export function accountName(key) {
  const a = byKey(key);
  return `${toolTitle(a)}'s ${ROLE_WORD[a.role]} account${a.n ? ` ${a.n}` : ""}`;
}
// where to find it in the Firebase console (names the email when a tool has
// several accounts of that role)
const several = (a) => !!a && ACCOUNTS.filter((b) => b.project === a.project && b.role === a.role).length > 1;
const consoleWhere = (a) => `project ${PROJECT_ID[a ? a.project : "admin"]}, Authentication, Users${several(a) ? `, ${a.email}` : ""}`;
// one or more accounts Firebase paused after wrong passwords (per account, not
// the device: see makeGuard)
// end: what to do (the page's banner: it checks again by itself)
export function pausedText(keys, end = "Wait, then try again.") {
  const names = keys.map((k) => accountName(k));
  const one = names.length === 1;
  return `${list(names)} ${one ? "is" : "are"} paused by Firebase after too many wrong passwords. This lifts by itself within about 5 minutes. ${end}`;
}
export const PAUSED_BANNER_END = "This page checks again then.";

export const TEXT = Object.freeze({
  intro: "Change a password here and it changes in every tool.",
  gateTitle: "ED tools passwords",
  opening: "Opening...",
  firstUse: "First time here. Type the ED and Guest passwords in use now. This page checks them with every tool, then keeps an encrypted copy so anyone with the Admin password can see them here.",
  recovery: "The saved copy was made with an older Admin password. Type the ED and Guest passwords in use now to make a new copy.",
  refusedDoc: "The saved copy can't be opened. Type the ED and Guest passwords in use now to make a new copy.",
  changedElsewhere: "This was just changed on another device. Here is the latest.",
  signedOut: "You were logged out, probably because a password changed.",
  hint: "At least 6 characters. Three or four plain words work well, with no quotes or dashes. Not one in use now.",
  keepOpen: "Keep the screen on and this page in front until it says Done.",
  gateRepeat: "That password was refused a moment ago. If the Admin password was just changed, try again in a minute.",
  tellPeople: "Tell people in person or by phone. Never email a password.",
  typedWrong: "That didn't work either. Check it was typed right.",
  notNext: "That is not the new Admin password typed when the change started.",
  throttled: "Firebase has paused sign-ins from this device for about 15 minutes. Wait, then try once.",
  frame: "Open this page on its own.",
  typedEarlier: "You typed this earlier on this page. Choose a different new password.",
  notReady: "This page is not ready yet. Ask the person who looks after the ED tools to finish setting it up.",
  idleOut: "You were logged out after 10 minutes without use. Log in again to go on.",
  hiddenOut: "You were logged out after 5 minutes with the page in the background. Log in again to go on.",
  loggedOut: "You are logged out.",
  sameInUse: "Two of the passwords you typed are the same. The Admin, ED and Guest passwords must all be different. Check each was typed right. If two tools really use the same one, ask the person who looks after the ED tools.",
  brokenCopy: "The saved copy can't be opened or replaced from this page. Ask the person who looks after the ED tools.",
  noConnection: "Couldn't reach the sign-in service. Check the connection and try again.",
  noSave: "Couldn't save. Check the connection and try again.",
  savedStale: "Saved. This page now has the password every tool uses.",
  sameAsSaved: "That is the password saved here, so nothing needs to change.",
  goOn: "An Admin change was started on another device and nothing has changed yet. To go on, type the new Admin password again. Or cancel the change.",
  cancelAsk: "Nothing has changed in any tool yet. Cancel this change?",
});

// while a change runs (break-it F252: an iPhone that locks pauses the page and
// stops the change part way; an ED change is about 125 sign-ins)
export const keepOpenText = (role) => (role === "ed" ? TEXT.keepOpen.replace(/\.$/, " (about 3 minutes).") : TEXT.keepOpen);

// "Motion Voting's ED account 3", or "Motion Voting's ED accounts 3 and 7"
function poolNames(keys) {
  const as = keys.map(byKey);
  if (as.length > 1 && as.every((a) => a.n)) return `${toolTitle(as[0])}'s ${ROLE_WORD[as[0].role]} accounts ${list(as.map((a) => String(a.n)))}`;
  return list(keys.map(accountName));
}
// The row: pool accounts that refuse the saved value (quietCheck's left). They
// never make the row out of date and never switch Change off.
export function leftText(keys) {
  const one = keys.length === 1;
  return `${poolNames(keys)} ${one ? "does" : "do"} not take the saved password: ${one ? "it was" : "they were"} changed outside this page or switched off, or a change left ${one ? "it" : "them"} behind. Repair: add-ed-accounts.py --apply --from-file (it also switches an account back on), see RUNBOOK. Then press ${leftButton(keys)}.`;
}
export const leftButton = (keys) => (keys.length === 1 ? "Check it again" : "Check them again");
// A change that left pool accounts behind (stage "partial"). left: [{ key, why }]
export function partialText(left = []) {
  const of = (w) => left.filter((x) => x.why === w).map((x) => x.key);
  const out = [];
  const say = (keys, why) => { if (keys.length) out.push(`${poolNames(keys)} ${keys.length === 1 ? "was" : "were"} left behind: ${why(keys.length === 1)}`); };
  say(of("throttled"), (one) => `Firebase paused ${one ? "it" : "them"} after too many wrong passwords. Press Finish the change in about 5 minutes.`);
  say(of("disabled"), (one) => `${one ? "it is" : "they are"} switched off. Switch ${one ? "it" : "them"} on in the Firebase console (${consoleWhere(byKey(of("disabled")[0]))}), then press Finish the change.`);
  // Finish without first (break-it v2): the repair script compares its file with
  // the saved copy and, while a change is unfinished, says to press Finish the
  // change first, which can't finish while the account refuses
  say(of("refused"), (one) => `${one ? "it was" : "they were"} changed outside this page. To repair ${one ? "it" : "them"}, first press ${withoutLabel(left.map((x) => x.key))}, then run add-ed-accounts.py --apply --from-file with the new ED password (see RUNBOOK), then press ${leftButton(of("refused"))} on the ED row.`);
  out.push(`Every other account has the new password. To stop waiting, finish without ${left.length === 1 ? "it" : "them"}: the new password is saved here and ${left.length === 1 ? "it stays" : "they stay"} named on the ED row until repaired.`);
  return out.join(" ");
}
export const withoutLabel = (keys = []) => (keys.length === 1 ? "Finish without it" : "Finish without them");
// before Finish without (done: after it, on the Done step)
export function withoutText(keys = [], done = false) {
  const one = keys.length === 1, it = one ? "it" : "them";
  const after = `${poolNames(keys)} ${one ? "was" : "were"} left behind and may still take the old password. The ED row names ${it}, with the repair.`;
  return done ? after : `This saves the new ED password here, so other changes can go ahead. ${after}`;
}

export const roleTools = (r) => { const t = [...new Set(accountsFor([r]).filter((a) => !a.main).map((a) => TOOL_OF[a.project]))]; if (r === "leadership") t.push("the Patient Hub statistics page"); return t; };

// "Motion Voting's ED account doesn't accept the saved ED password. ..."
export function staleText(key, more = 0) {
  const a = byKey(key), w = ROLE_WORD[a.role];
  const also = more > 0 ? ` Neither ${more === 1 ? "does 1 other account" : `do ${more} other accounts`}.` : "";
  return `${accountName(key)} doesn't accept the saved ${w} password.${also} Someone may have changed it another way.`;
}
// first use: the dialog for an account that didn't take the typed value. keys:
// every account still not known; when all are extra ED accounts, the dialog
// can save without them (firstUse's leave)
export const firstUseCanLeave = (keys = []) => keys.length > 0 && keys.every((k) => isPool(k));
export const firstUseLeaveLabel = (keys = []) => (keys.length === 1 ? "Save without it" : "Save without them");
export function firstUseAskText(key, keys = [key]) {
  const a = byKey(key), w = ROLE_WORD[a.role];
  const base = `${accountName(key)} doesn't accept that ${w} password. Type the one it uses.`;
  if (!firstUseCanLeave(keys)) return base;
  const one = keys.length === 1;
  return `${base} If nobody knows it, press ${firstUseLeaveLabel(keys)}: ${one ? "it is" : `${poolNames(keys)} are`} then named on the ED row as left behind, with the repair.`;
}
// first use: no account takes the value typed on the form for this role
export const formWrongText = (role) => `No tool accepts that ${ROLE_WORD[role]} password. Check it was typed right.`;
export const staleRowText = (role) => `Not the same in every tool. Set a new ${ROLE_WORD[role]} password.`;
export function sameAsText(role, other) {
  const both = [...new Set(ACCOUNTS.filter((a) => !a.main && (a.role === role || a.role === other)).map((a) => a.project))]
    .filter((p) => ACCOUNTS.some((a) => a.project === p && a.role === role) && ACCOUNTS.some((a) => a.project === p && a.role === other));
  return `That is the same as the ${ROLE_WORD[other]} password, so ${list(both.map((p) => TOOL_OF[p]))} can't tell them apart. Set a new ${ROLE_WORD[role]} password now.`;
}
export function differText(role, from = {}) {
  const accts = accountsFor([role]), w = ROLE_WORD[role];
  // only one tool's own accounts disagree (say, one of Motion Voting's forty)
  const oddP = [...new Set(accts.filter((a) => a.key in from).map((a) => a.project))];
  if (oddP.length === 1 && accts.some((a) => a.project === oddP[0] && !(a.key in from)))
    return `Not all of ${TOOL_OF[oddP[0]]}'s ${w} accounts have the same password. Set one new ${w} password for every tool now.`;
  // the own accounts agree on one value and only pool accounts are left out (they
  // may still be on the saved one): the odd ones are in that tool
  const out = accts.filter((a) => !(a.key in from));
  if (out.length && out.every((a) => a.n) && new Set(Object.values(from)).size === 1)
    return `Not all of ${TOOL_OF[out[0].project]}'s ${w} accounts have the same password. Set one new ${w} password for every tool now.`;
  const tools = [...new Set(accts.map((a) => TOOL_OF[a.project]))];
  const t = list(tools.map((x, i) => (i === 0 ? x.charAt(0).toUpperCase() + x.slice(1) : x)));
  return `${t} have different ${ROLE_WORD[role]} passwords. Set one new ${ROLE_WORD[role]} password for ${tools.length > 2 ? "all of them" : "both"} now.`;
}
// the row's line while a change is pending
export function pendingText(content) {
  const p = content && content.pending;
  if (!p) return "";
  const w = ROLE_WORD[p.role], d = shortDay(p.startedAt);
  if (p.role === "leadership" && !p.next) return "An Admin change was started; nothing has changed yet.";
  const base = `A change of the ${w} password didn't finish${d ? ` (started ${d})` : ""}.`;
  if (partialNow(p)) return `${base} Every account but ${poolNames(p.skipped)} has the new password, so Show and Copy give the new one.`;
  if ((p.skipped || []).length) return `${base} ${poolNames(p.skipped)} ${p.skipped.length === 1 ? "was" : "were"} left behind.`;
  return base;
}
// a named account and the fix, once something changed (B.5.4)
export function failureText(error, key) {
  const a = byKey(key), code = String((error && error.code) || "");
  const who = a ? accountName(key) : "An account";
  if (code === "changed-elsewhere") return TEXT.changedElsewhere;
  if (code === "device-paused") return TEXT.throttled;
  if (code === "signed-out" || code === "locked-out") return TEXT.signedOut;
  if (isDisabled(error)) return `${who} is switched off. Switch it on in the Firebase console (${consoleWhere(a)}), then press Finish.`;
  if (isPasswordRule(error)) return `${who} refused the new password because of its own password rules. Ask the person who looks after the ED tools.`;
  if (isThrottle(error)) return a && !a.main ? pausedText([key], "Wait, then press Finish.") : TEXT.throttled;
  if (code === "refused") return `${who} doesn't accept the saved password or the new one. Someone may have changed it another way. Type the one in use.`;
  if (code === "not-first-value") return `${who} doesn't accept the new password any more. Someone may have changed it another way. Ask the person who looks after the ED tools.`;
  if (code === "mismatch") return `${who} didn't take the new password. Press Finish to try again.`;
  if (isNetwork(error)) return "The connection dropped. Press Finish to go on.";
  return "Something went wrong. Press Finish to try again.";
}
// An account of the pending role takes neither value (B.6.4, the Finish line).
// canType: the page can offer a field for the one in use (it can't before Go on).
export function neitherText(key, canType) {
  const t = failureText({ code: "refused" }, key);
  return canType ? t : t.replace(/ Type the one in use\.$/, " Press Go on first.");
}
// "Done": the copy-ready message (never the password) and where it works
export function doneText(role) {
  const w = ROLE_WORD[role];
  return {
    works: `The new ${w} password works in ${list(roleTools(role))}.`,
    note: `The ${w} password for the ED tools changed today. Ask ED leadership for the new one.`,
    tell: TEXT.tellPeople,
  };
}
// warnings in the Change dialog (from hiring)
export function changeWarnings(role) {
  const warn = [];
  if (role === "leadership" || role === "ed") warn.push("Everyone signed in with the old password will be asked for the new one within about an hour, including phones signed in to Motion Voting. Don't do this on a voting day.");
  if (role === "guest") warn.push("Applicants who have the old Guest password won't be able to sign in. Tell them the new one in person or by phone.");
  if (role === "leadership") warn.push("Patient Hub statistics follow this password automatically.");
  return warn;
}
// Check first (or first use) stopped before anything changed: why, in words.
// why: "refused" | "throttled" | "disabled" | "error"
export function checkFailText(why, key) {
  const a = byKey(key);
  const who = a ? accountName(key) : "An account";
  if (why === "throttled") return a && !a.main ? `Nothing was changed. ${pausedText([key])}` : TEXT.throttled;
  if (why === "disabled") return `${who} is switched off, so nothing was changed. Switch it on in the Firebase console (${consoleWhere(a)}), then try again.`;
  if (why === "refused" && a) return staleText(key);
  return "Couldn't reach the sign-in service, so nothing was changed. Check the connection and try again.";
}
