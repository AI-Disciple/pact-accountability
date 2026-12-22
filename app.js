/* Pact — accountability with stakes. Vanilla JS + Supabase. */
const cfg = window.APP_CONFIG || {};
const $app = document.getElementById("app");
const $overlay = document.getElementById("overlay");
const $toast = document.getElementById("toast");

const sb = cfg.SUPABASE_URL ? supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY) : null;

const S = {
  user: null, authMode: "choose", pacts: [], goals: [], checkins: [], names: {},
  pactId: null, urls: {}, joinCode: new URLSearchParams(location.search).get("join") || "", loaded: false,
};

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const DAY = 86400000;
const dnum = (s) => Math.round(Date.parse(s + "T00:00:00Z") / DAY);
const dstr = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const nice = (s) => new Date(s + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const initial = (n) => esc((n || "?").trim().charAt(0).toUpperCase());

let toastTimer;
function toast(msg) {
  $toast.textContent = msg; $toast.classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $toast.classList.remove("on"), 3200);
}
function sheet(html) { $overlay.innerHTML = `<div class="sheet"><div class="grab"></div>${html}</div>`; $overlay.classList.add("on"); }
function closeSheet() { $overlay.classList.remove("on"); $overlay.innerHTML = ""; }
function busy(btn, on) { if (!btn) return; btn.disabled = on; if (on) { btn.dataset.t = btn.innerHTML; btn.innerHTML = '<div class="spinner" style="width:20px;height:20px;border-width:2px"></div>'; } else if (btn.dataset.t) btn.innerHTML = btn.dataset.t; }

/* ---------- pact maths ---------- */
function periods(p) {
  if (!p.start_date) return [];
  const step = p.cadence === "weekly" ? 7 : 1, start = dnum(p.start_date), end = dnum(p.end_date), out = [];
  for (let k = start; k <= end; k += step) out.push({ key: dstr(k), first: k, last: Math.min(k + step - 1, end) });
  return out;
}
function stats(p, uid) {
  const today = dnum(todayStr()), ps = periods(p);
  const mine = S.checkins.filter((c) => c.pact_id === p.id && c.user_id === uid);
  const by = Object.fromEntries(mine.map((c) => [c.period, c]));
  let misses = 0, done = 0, streak = 0, current = null;
  const cells = ps.map((x) => {
    const ok = by[x.key]?.status === "approved", closed = x.last < today, now = x.first <= today && today <= x.last;
    if (ok) done++; else if (closed) misses++;
    if (now) current = { ...x, checkin: by[x.key] };
    return { ...x, ok, closed, now, rejected: by[x.key]?.status === "rejected" };
  });
  for (let i = cells.length - 1; i >= 0; i--) {
    const c = cells[i];
    if (c.first > today || (c.now && !c.ok)) continue;
    if (c.ok) streak++; else break;
  }
  return { cells, misses, done, streak, current, failed: misses > p.allowed_misses, total: ps.length };
}
function phase(p) {
  if (!p.partner) return "waiting";
  return dnum(todayStr()) > dnum(p.end_date) ? "finished" : "active";
}
const otherId = (p) => (p.creator === S.user.id ? p.partner : p.creator);
const goalOf = (p, uid) => S.goals.find((g) => g.pact_id === p.id && g.user_id === uid);
const unit = (p) => (p.cadence === "weekly" ? "week" : "day");
const isAnon = () => !!S.user?.is_anonymous;
const myName = () => { const md = S.user?.user_metadata || {}; return String(S.names[S.user?.id] || md.display_name || md.name || "").trim(); };
// Asked only when it's needed: the first time someone creates or joins a pact.
const nameField = () => myName() ? "" : `<label class="f"><span>Your name (your buddy sees this)</span><input type="text" name="myname" required maxlength="40" autocomplete="given-name" placeholder="Alex"></label>`;

/* ---------- data ---------- */
async function load() {
  const { data: pacts, error } = await sb.from("ab_pacts").select("*").order("created_at", { ascending: false });
  if (error) { toast(error.message); return; }
  const ids = pacts.map((p) => p.id);
  const uids = [...new Set([S.user.id, ...pacts.flatMap((p) => [p.creator, p.partner])].filter(Boolean))];
  const [g, c, pr] = await Promise.all([
    ids.length ? sb.from("ab_goals").select("*").in("pact_id", ids) : { data: [] },
    ids.length ? sb.from("ab_checkins").select("*").in("pact_id", ids).order("created_at", { ascending: false }) : { data: [] },
    uids.length ? sb.from("ab_profiles").select("id,name").in("id", uids) : { data: [] },
  ]);
  S.pacts = pacts; S.goals = g.data || []; S.checkins = c.data || [];
  S.names = Object.fromEntries((pr.data || []).map((x) => [x.id, x.name]));
  S.loaded = true;
  if (S.pactId) await loadUrls(S.pactId);
}
async function loadUrls(pid) {
  const paths = S.checkins.filter((c) => c.pact_id === pid && !S.urls[c.image_path]).map((c) => c.image_path);
  if (!paths.length) return;
  const { data } = await sb.storage.from("ab-proofs").createSignedUrls(paths, 3600);
  (data || []).forEach((d) => { if (d.signedUrl) S.urls[d.path] = d.signedUrl; });
}
async function refresh() { await load(); render(); }

/* ---------- views ---------- */
function render() {
  if (!sb) { $app.innerHTML = `<div class="card empty stack"><h2>Almost there</h2><p class="mute">Add your Supabase URL and key to <b>config.js</b> to start.</p></div>`; return; }
  if (!S.user || S.showSignIn) return renderAuth();
  if (!S.loaded) { $app.innerHTML = `<div class="boot"><div class="spinner"></div></div>`; return; }
  const p = S.pacts.find((x) => x.id === S.pactId);
  p ? renderPact(p) : renderHome();
}

// First screen for anyone without a session. Nothing is created until they pick an option.
// Someone already using Pact without an account only gets the sign-in form here (S.showSignIn).
function renderAuth() {
  const mode = S.user ? "signin" : S.authMode, up = mode === "signup";
  $app.innerHTML = `<div class="view stack">
    <div class="brand"><i>◆</i>Pact</div>
    <div class="hero stack"><h1>Keep your word.<br><em>Or pay up.</em></h1>
      <p class="mute">Two people. Two goals. One stake. Send photo proof and an AI referee decides if it counts.</p></div>
    ${S.joinCode ? `<div class="chip accent">Invite ${esc(S.joinCode.toUpperCase())} is waiting for you</div>` : ""}
    ${S.authError ? `<p class="mute small" role="alert">${esc(S.authError)}</p>` : ""}
    ${mode === "choose" ? `<div class="card stack">
      <button class="btn" data-act="auth-mode" data-mode="signup">Create an account</button>
      <button class="btn ghost" data-act="start-anon">Use Pact without an account</button>
      <p class="mute small">Without an account, your pacts only open in this browser. You can add an email later.</p>
    </div>
    <div style="text-align:center"><button class="btn link" data-act="auth-mode" data-mode="signin">I already have an account</button></div>`
    : `<form id="auth" class="card stack">
      <label class="f"><span>Email</span><input type="email" name="email" required autocomplete="email" placeholder="you@example.com"></label>
      <label class="f"><span>Password</span><input type="password" name="password" required minlength="6" autocomplete="${up ? "new-password" : "current-password"}" placeholder="${up ? "At least 6 characters" : "Your password"}"></label>
      <button class="btn">${up ? "Create account" : "Sign in"}</button>
    </form>
    <div style="text-align:center">${S.user ? `<button class="btn link" data-act="back-to-app">Back to my pacts</button>` : `<button class="btn link" data-act="auth-mode" data-mode="choose">Back</button>`}</div>`}
  </div>`;
}

function statusChip(p) {
  const ph = phase(p);
  if (ph === "waiting") return `<span class="chip warn">Waiting for partner</span>`;
  if (ph === "finished") return `<span class="chip">Finished</span>`;
  const st = stats(p, S.user.id);
  if (st.failed) return `<span class="chip bad">Out of strikes</span>`;
  if (st.current?.checkin?.status === "approved") return `<span class="chip good">✓ Done this ${unit(p)}</span>`;
  return `<span class="chip accent">Proof due</span>`;
}

function renderHome() {
  const md = S.user.user_metadata || {};
  const name = String(md.display_name || md.name || S.names[S.user.id] || "").trim().split(/\s+/)[0];
  const list = S.pacts.map((p) => {
    const g = goalOf(p, S.user.id), o = otherId(p);
    return `<button class="card stack" data-act="open" data-id="${p.id}">
      <div class="row between"><span class="mute small">${o ? "with " + esc(S.names[o] || "partner") : "Invite code " + esc(p.code)}</span>${statusChip(p)}</div>
      <h3>${esc(g?.title || "")}</h3>
      <div class="mute small">Stake: ${esc(p.stake)}</div></button>`;
  }).join("");
  $app.innerHTML = `<div class="view stack">
    <div class="row between"><div class="brand"><i>◆</i>Pact</div>
      <div class="row"><button class="icon-btn" data-act="refresh" aria-label="Refresh">↻</button><button class="icon-btn" data-act="account" aria-label="Account">⚙</button></div></div>
    <div style="padding:14px 0 4px"><h1>Hey ${esc(name || "there")}</h1><p class="mute">Your pacts</p></div>
    ${list || `<div class="card empty stack"><div style="font-size:40px">🤝</div><h2>No pact yet</h2><p class="mute">Start one and send the code to your buddy, or join theirs.</p></div>`}
    <div class="cta"><div class="row"><button class="btn ghost" data-act="join">Join with code</button><button class="btn" data-act="create">New pact</button></div></div>
  </div>`;
}

function playerCard(p, uid, me) {
  const g = goalOf(p, uid), st = stats(p, uid), ph = phase(p);
  let chip = "";
  if (ph === "active") {
    const ck = st.current?.checkin;
    chip = st.failed ? `<span class="chip bad">Out of strikes</span>`
      : ck?.status === "approved" ? `<span class="chip good">✓ Verified</span>`
      : ck?.status === "rejected" ? `<span class="chip bad">Proof rejected</span>` : `<span class="chip warn">Not yet</span>`;
  }
  const dots = st.cells.map((c) => `<i class="${c.ok ? "ok" : c.closed ? "miss" : ""} ${c.now ? "now" : ""} ${c.rejected && !c.closed ? "rej" : ""}" title="${nice(c.key)}"></i>`).join("");
  return `<div class="card player ${me ? "me" : ""}">
    <div class="row"><div class="avatar">${initial(S.names[uid])}</div>
      <div class="grow"><div class="row between"><span class="mute small">${me ? "You" : esc(S.names[uid] || "Partner")}</span>${chip}</div>
      <div class="goal">${esc(g?.title || "")}</div></div></div>
    <div class="mute small" style="margin-top:8px">Proof: ${esc(g?.proof_hint || "")}</div>
    <div class="stats"><div><div class="num">${st.streak}</div><small>streak</small></div>
      <div><div class="num">${st.done}/${st.total}</div><small>verified</small></div>
      <div><div class="num" style="${st.failed ? "color:var(--bad)" : ""}">${st.misses}/${p.allowed_misses}</div><small>strikes used</small></div></div>
    ${dots ? `<div class="dots">${dots}</div>` : ""}
  </div>`;
}

function resultBanner(p) {
  const me = stats(p, S.user.id), o = stats(p, otherId(p)), on = esc(S.names[otherId(p)] || "Your partner");
  if (!me.failed && o.failed) return `<div class="card banner stake"><div class="big">🏆</div><h2>You win the stake</h2><p>${on} owes you: <b>${esc(p.stake)}</b></p></div>`;
  if (me.failed && !o.failed) return `<div class="card banner"><div class="big">💸</div><h2>You lost this one</h2><p class="mute">You owe ${on}: <b style="color:var(--text)">${esc(p.stake)}</b></p></div>`;
  if (!me.failed) return `<div class="card banner"><div class="big">🎉</div><h2>You both kept your word</h2><p class="mute">Nobody pays. Go again?</p></div>`;
  return `<div class="card banner"><div class="big">🫠</div><h2>You both slipped</h2><p class="mute">It's a draw, the stake is off.</p></div>`;
}

function renderPact(p) {
  const ph = phase(p), back = `<button class="icon-btn" data-act="home" aria-label="Back">←</button>`;
  if (ph === "waiting") {
    $app.innerHTML = `<div class="view stack"><div class="row between">${back}<button class="icon-btn" data-act="refresh" aria-label="Refresh">↻</button></div>
      <div class="card stack" style="text-align:center"><p class="mute">Send this code to your buddy</p><div class="code">${esc(p.code)}</div>
        <button class="btn" data-act="share" data-code="${esc(p.code)}">Share invite</button>
        <p class="mute small">The pact starts the day they join and runs for ${p.duration_days} days.</p></div>
      <div class="card stake"><div class="lbl">The stake</div><div class="val">${esc(p.stake)}</div></div>
      ${playerCard(p, S.user.id, true)}</div>`;
    return;
  }
  const o = otherId(p), me = stats(p, S.user.id), today = dnum(todayStr());
  const start = dnum(p.start_date), end = dnum(p.end_date), dayN = Math.min(today - start + 1, p.duration_days);
  const proofs = S.checkins.filter((c) => c.pact_id === p.id).slice(0, 30).map((c) => `<div class="proof">
      ${S.urls[c.image_path] ? `<a href="${esc(S.urls[c.image_path])}" target="_blank" rel="noopener"><img src="${esc(S.urls[c.image_path])}" alt="Proof photo" loading="lazy"></a>` : `<div class="ph"></div>`}
      <div class="grow"><div class="row between"><b>${c.user_id === S.user.id ? "You" : esc(S.names[c.user_id] || "Partner")}</b>
        <span class="chip ${c.status === "approved" ? "good" : "bad"}">${c.status === "approved" ? "✓ Approved" : "✕ Rejected"}</span></div>
        <div class="mute small">${nice(c.period)}${p.cadence === "weekly" ? " week" : ""}</div>
        <div class="small" style="margin-top:4px">${esc(c.reason || "")}</div></div></div>`).join("");
  let cta = "";
  if (ph === "active") {
    const ck = me.current?.checkin;
    cta = ck?.status === "approved"
      ? `<button class="btn ghost" disabled>✓ Proof verified for this ${unit(p)}</button>`
      : `<label class="btn" id="proofBtn">${ck ? "Try again with a new photo" : `Submit ${p.cadence === "weekly" ? "this week's" : "today's"} proof`}<input type="file" id="proofFile" accept="image/*" hidden></label>`;
  }
  $app.innerHTML = `<div class="view stack">
    <div class="row between">${back}<span class="mute small">${ph === "finished" ? "Ended " + nice(p.end_date) : `${nice(p.start_date)} – ${nice(p.end_date)} · ${p.cadence}`}</span><button class="icon-btn" data-act="refresh" aria-label="Refresh">↻</button></div>
    ${ph === "finished" ? resultBanner(p) : `<div class="card stake"><div class="lbl">On the line</div><div class="val">${esc(p.stake)}</div>
      <div class="row between small" style="margin-top:10px"><b>Day ${dayN} of ${p.duration_days}</b><span>${Math.max(end - today, 0)} days left</span></div>
      <div class="bar"><i style="width:${Math.round((dayN / p.duration_days) * 100)}%"></i></div></div>`}
    ${playerCard(p, S.user.id, true)}${playerCard(p, o, false)}
    <div class="card"><h3 style="margin-bottom:14px">Proof feed</h3>${proofs || `<p class="mute small">No proof submitted yet. First one sets the tone.</p>`}</div>
    ${cta ? `<div class="cta"><div>${cta}</div></div>` : ""}
  </div>`;
}

/* ---------- sheets ---------- */
function createSheet() {
  sheet(`<form id="create" class="stack"><h2>New pact</h2>
    ${nameField()}
    <label class="f"><span>Your goal</span><input type="text" name="goal" required maxlength="200" placeholder="In bed by 11pm"></label>
    <label class="f"><span>How you'll prove it (the AI referee checks this)</span><textarea name="hint" required maxlength="300" placeholder="Screenshot of my sleep tracker showing bedtime before 11pm"></textarea></label>
    <div class="f"><label class="f"><span>Proof every</span></label><div class="seg">
      <label><input type="radio" name="cadence" value="daily" checked><span>Day</span></label>
      <label><input type="radio" name="cadence" value="weekly"><span>Week</span></label></div></div>
    <div><label class="f"><span>Runs for</span></label><div class="seg">
      ${[7, 14, 30, 60].map((d, i) => `<label><input type="radio" name="duration" value="${d}" ${i === 1 ? "checked" : ""}><span>${d} days</span></label>`).join("")}</div></div>
    <div><label class="f"><span>Misses allowed before you lose</span></label><div class="seg">
      ${[0, 1, 2, 3].map((d) => `<label><input type="radio" name="allowed" value="${d}" ${d === 0 ? "checked" : ""}><span>${d}</span></label>`).join("")}</div></div>
    <label class="f"><span>The stake (loser owes the winner)</span><input type="text" name="stake" required maxlength="200" placeholder="Dinner at a place of the winner's choice"></label>
    <button class="btn">Create & get invite code</button>
    <p class="mute small" style="text-align:center">Your buddy adds their own goal when they join.</p></form>`);
}
function joinSheet(code = "") {
  sheet(`<form id="joinFind" class="stack"><h2>Join a pact</h2>
    <label class="f"><span>Invite code</span><input type="text" name="code" required maxlength="6" value="${esc(code)}" autocapitalize="characters" autocomplete="off" placeholder="A1B2C3" style="text-transform:uppercase;letter-spacing:.2em;font-weight:700"></label>
    <button class="btn">Find pact</button></form>`);
}
function joinConfirmSheet(code, pv) {
  sheet(`<form id="joinDo" class="stack" data-code="${esc(code)}"><h2>${esc(pv.creator_name)} challenges you</h2>
    <div class="card stake"><div class="lbl">The stake</div><div class="val">${esc(pv.stake)}</div></div>
    <p class="mute small">Their goal: <b style="color:var(--text)">${esc(pv.creator_goal)}</b><br>Proof every ${pv.cadence === "weekly" ? "week" : "day"} for ${pv.duration_days} days · ${pv.allowed_misses} misses allowed</p>
    ${nameField()}
    <label class="f"><span>Your goal</span><input type="text" name="goal" required maxlength="200" placeholder="Gym 4 times a week"></label>
    <label class="f"><span>How you'll prove it</span><textarea name="hint" required maxlength="300" placeholder="Photo of the gym check-in screen with today's date"></textarea></label>
    <button class="btn">Accept the stake & start</button></form>`);
}

function accountSheet() {
  const keep = isAnon()
    ? `<form id="saveAccount" class="card stack"><h3>Keep your pacts</h3>
        <p class="mute small">Right now Pact knows you only on this device. Add an email and password to open your pacts on any phone or computer.</p>
        <label class="f"><span>Email</span><input type="email" name="email" required autocomplete="email" placeholder="you@example.com"></label>
        <label class="f"><span>Password</span><input type="password" name="password" required minlength="6" autocomplete="new-password" placeholder="At least 6 characters"></label>
        <button class="btn">Save my account</button></form>
      <div style="text-align:center"><button class="btn link" data-act="use-existing">I already have an account</button></div>`
    : `<div class="card stack"><p class="mute small">Saved as <b style="color:var(--text)">${esc(S.user.email)}</b>. Sign in with it on any device.</p>
        <button class="btn ghost" data-act="signout">Sign out</button></div>`;
  sheet(`<div class="stack"><h2>Account</h2>
    <form id="setName" class="stack"><label class="f"><span>Your name</span><input type="text" name="myname" required maxlength="40" value="${esc(myName())}" autocomplete="given-name" placeholder="Alex"></label>
      <button class="btn ghost">Save name</button></form>
    ${keep}</div>`);
}

/* ---------- actions ---------- */
async function submitProof(file, p) {
  const btn = document.getElementById("proofBtn");
  sheet(`<div class="verdict stack"><div class="spinner" style="margin:10px auto"></div><h2>The referee is checking…</h2><p class="mute">Hang tight, this takes a few seconds.</p></div>`);
  try {
    const blob = await shrink(file);
    const path = `${p.id}/${S.user.id}/${todayStr()}-${Date.now()}.jpg`;
    const up = await sb.storage.from("ab-proofs").upload(path, blob, { contentType: blob.type || "image/jpeg" });
    if (up.error) throw new Error(up.error.message);
    const { data, error } = await sb.functions.invoke("verify-proof", { body: { pact_id: p.id, path, local_date: todayStr() } });
    if (error) {
      let msg = error.message;
      try { msg = (await error.context.json()).error || msg; } catch (_) { /* keep default */ }
      throw new Error(msg);
    }
    sheet(`<div class="verdict stack"><div class="big">${data.approved ? "✅" : "❌"}</div><h2>${data.approved ? "Proof accepted" : "Not convinced"}</h2>
      <p class="mute">${esc(data.reason)}</p><button class="btn" data-act="close">${data.approved ? "Nice" : "Okay"}</button></div>`);
    await refresh();
  } catch (e) {
    sheet(`<div class="verdict stack"><div class="big">⚠️</div><h2>Couldn't check that</h2><p class="mute">${esc(e.message)}</p><button class="btn" data-act="close">Close</button></div>`);
  }
  if (btn) btn.blur();
}
async function shrink(file) {
  try {
    const bmp = await createImageBitmap(file), max = 1568, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const cv = document.createElement("canvas"); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
    const out = await new Promise((r) => cv.toBlob(r, "image/jpeg", 0.85));
    if (out) return out;
  } catch (_) { /* fall through to the original file */ }
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("Please use a JPG or PNG photo.");
  return file;
}

async function saveName(name) {
  const { error } = await sb.rpc("ab_set_name", { p_name: name });
  if (error) throw error;
  S.names[S.user.id] = name.trim().slice(0, 40);
}
// Turns this device's anonymous user into a normal account, keeping every pact.
async function saveAccount(email, password) {
  const { data, error } = await sb.auth.updateUser({ email });
  if (error) throw new Error(/already/i.test(error.message) ? "That email already has a Pact account. Use “I already have an account” to sign in to it." : error.message);
  if (data.user?.email !== email) { closeSheet(); toast("Check your inbox and confirm your email, then come back to set a password."); return; }
  const { error: pwError } = await sb.auth.updateUser({ password });
  if (pwError) throw pwError;
  closeSheet(); toast("Account saved. Sign in with this email on any device.");
}
async function startAnonymous() {
  S.authError = ""; S.showSignIn = false;
  const { error } = await sb.auth.signInAnonymously();
  if (error) { S.authError = "Couldn't start without an account right now. Create one instead, or try again in a minute."; render(); }
}

document.addEventListener("click", async (e) => {
  if (e.target === $overlay) return closeSheet();
  const el = e.target.closest("[data-act]"); if (!el) return;
  const act = el.dataset.act;
  if (act === "start-anon") { busy(el, true); await startAnonymous(); }
  else if (act === "auth-mode") { S.authError = ""; S.authMode = el.dataset.mode; render(); }
  else if (act === "account") accountSheet();
  else if (act === "back-to-app") { S.showSignIn = false; render(); }
  else if (act === "use-existing") {
    if (!confirm("Sign in to your saved account? Pacts you started on this device without an account stay here and won't move over.")) return;
    closeSheet(); S.authError = ""; S.showSignIn = true; render();
  }
  else if (act === "signout") { closeSheet(); await sb.auth.signOut(); }
  else if (act === "refresh") { busy(el, true); await refresh(); toast("Up to date"); }
  else if (act === "home") { S.pactId = null; render(); }
  else if (act === "open") { S.pactId = el.dataset.id; render(); await loadUrls(S.pactId); render(); }
  else if (act === "create") createSheet();
  else if (act === "join") joinSheet();
  else if (act === "close") closeSheet();
  else if (act === "share") {
    const url = `${location.origin}${location.pathname}?join=${el.dataset.code}`;
    const text = `Join my pact. Code: ${el.dataset.code}`;
    if (navigator.share) navigator.share({ title: "Pact", text, url }).catch(() => {});
    else { await navigator.clipboard.writeText(`${text} ${url}`); toast("Invite copied"); }
  }
});

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, v = Object.fromEntries(new FormData(f)), btn = f.querySelector("button.btn");
  busy(btn, true);
  try {
    if (f.id === "auth" && !S.user && S.authMode === "signup") {
      const { data, error } = await sb.auth.signUp({ email: v.email.trim(), password: v.password, options: { emailRedirectTo: location.href } });
      if (error) throw new Error(/already/i.test(error.message) ? "That email already has an account. Go back and sign in instead." : error.message);
      if (!data.session) { toast("Check your inbox to confirm your email, then sign in."); S.authMode = "signin"; render(); }
    } else if (f.id === "auth") {
      S.showSignIn = false;
      const { error } = await sb.auth.signInWithPassword({ email: v.email, password: v.password });
      if (error) { S.showSignIn = !!S.user; throw new Error(error.message === "Invalid login credentials" ? "That email and password don't match." : error.message); }
    } else if (f.id === "setName") {
      await saveName(v.myname); closeSheet(); render(); toast("Name saved");
    } else if (f.id === "saveAccount") {
      await saveAccount(v.email.trim(), v.password);
    } else if (f.id === "create") {
      if (v.myname) await saveName(v.myname);
      const { data, error } = await sb.rpc("ab_create_pact", { p_stake: v.stake, p_cadence: v.cadence, p_duration: +v.duration, p_allowed: +v.allowed, p_goal: v.goal, p_hint: v.hint });
      if (error) throw error;
      closeSheet(); S.pactId = data; await refresh();
    } else if (f.id === "joinFind") {
      const code = v.code.trim().toUpperCase();
      const { data, error } = await sb.rpc("ab_preview_pact", { p_code: code });
      if (error) throw error;
      if (!data) throw new Error("No open pact with that code.");
      if (data.own) throw new Error("That's your own pact. Send the code to your buddy.");
      joinConfirmSheet(code, data);
    } else if (f.id === "joinDo") {
      if (v.myname) await saveName(v.myname);
      const { data, error } = await sb.rpc("ab_join_pact", { p_code: f.dataset.code, p_goal: v.goal, p_hint: v.hint, p_today: todayStr() });
      if (error) throw error;
      closeSheet(); S.joinCode = ""; history.replaceState(null, "", location.pathname); S.pactId = data; await refresh(); toast("Pact started. Good luck!");
    }
  } catch (err) { toast(err.message || "Something went wrong"); }
  busy(btn, false);
});

document.addEventListener("change", (e) => {
  if (e.target.id !== "proofFile" || !e.target.files[0]) return;
  const p = S.pacts.find((x) => x.id === S.pactId);
  if (p) submitProof(e.target.files[0], p);
});
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.user && S.loaded && !$overlay.classList.contains("on")) refresh(); });

/* ---------- boot ---------- */
if (!sb) render();
else {
  sb.auth.onAuthStateChange((_evt, session) => {
    const was = S.user?.id; S.user = session?.user || null;
    if (!S.user) { S.loaded = false; S.pactId = null; S.authMode = "choose"; render(); return; }
  if (was === S.user.id) return;
  render();
    setTimeout(async () => { await refresh(); if (S.joinCode) joinSheet(S.joinCode); }, 0);
  });
}
