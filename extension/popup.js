// Twitch Chat Spike Tracker for Clips — popup
// Made by A.Gorevs · MIT License
const FIELDS = Object.keys(DEFAULTS);
const PRESETS = {
  few: { multiplier: 4, minMsgs: 12, cooldownSec: 90 },
  mid: { multiplier: 3, minMsgs: 8, cooldownSec: 45 },
  many: { multiplier: 2, minMsgs: 5, cooldownSec: 30 }
};
const $ = (id) => document.getElementById(id);
const all = (sel) => [...document.querySelectorAll(sel)];
let spikes = [], filter = "all", loaded = false, account = null, setupHidden = false;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u, re) => (u && re.test(u) ? u : "");
const CLIP_URL = /^https:\/\/(clips\.twitch\.tv\/|(www\.)?twitch\.tv\/[^/]+\/clip\/)/;
const VOD_URL = /^https:\/\/www\.twitch\.tv\/videos\//;
const STREAM_URL = /^https:\/\/(www\.twitch\.tv|(www\.)?kick\.com)\//;
const plural = (n, word) => `${n.toLocaleString("en")} ${word}${n === 1 ? "" : "s"}`;
function ask(type, extra) {
  return new Promise((done) => chrome.runtime.sendMessage({ type, ...extra }, (r) => done(chrome.runtime.lastError ? null : r)));
}
function say(id, text, kind) { const el = $(id); el.textContent = text; el.className = `msg ${kind || ""}${el.classList.contains("pad") ? " pad" : ""}`; }

// ---------- settings ----------
function collect() {
  const s = {};
  for (const k of FIELDS) {
    const el = $(k);
    if (el.type === "checkbox") s[k] = el.checked;
    else if (el.type === "number") { // keep numbers inside their limits
      const n = el.value === "" || isNaN(el.value) ? DEFAULTS[k] : Number(el.value);
      s[k] = Math.min(Number(el.max), Math.max(Number(el.min), n));
    } else s[k] = el.value.trim();
  }
  return s;
}
let savedTimer;
function save() {
  if (!loaded) return Promise.resolve(); // never write an empty form over real settings
  refreshForm();
  return new Promise((done) => chrome.storage.local.set({ settings: collect() }, () => {
    $("saved").textContent = "Saved";
    clearTimeout(savedTimer); savedTimer = setTimeout(() => ($("saved").textContent = ""), 1500);
    done();
  }));
}
const watchList = () => $("alwaysTrack").value.split(/[\s,;]+/).map((x) => x.replace(/^[@#]/, "").toLowerCase()).filter(Boolean);

// summaries, dependent options and the checklist follow the form
function refreshForm() {
  const s = collect();
  all("[data-needs]").forEach((box) => {
    const on = s[box.dataset.needs] && !(box.parentElement.closest("[data-needs]") && !s[box.parentElement.closest("[data-needs]").dataset.needs]);
    box.classList.toggle("off", !on);
    box.querySelectorAll("input,button").forEach((el) => { if (el.closest("[data-needs]") === box) el.disabled = !on; });
  });
  const n = watchList().length, connected = !!(account && account.connected);
  $("sumWatch").textContent = [n ? plural(n, "streamer") : "", s.autoTop ? "top streams" : ""].filter(Boolean).join(" + ") || "Open tabs";
  $("sumClip").textContent = !connected ? "Not connected" : s.autoClip ? "On" : "Off";
  $("sumPhone").textContent = s.phoneAlerts ? "On" : "Off";
  const preset = Object.keys(PRESETS).find((p) => Object.entries(PRESETS[p]).every(([k, v]) => s[k] === v));
  all("#presets button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.p === preset)));
  $("sumSens").textContent = { few: "Only big", mid: "Balanced", many: "Catch more" }[preset] || "Custom";
  const done = { stepWatch: n > 0 || s.autoTop || spikes.length > 0, stepPhone: s.phoneAlerts, stepClip: connected && s.autoClip };
  for (const k in done) $(k).classList.toggle("done", !!done[k]);
  $("setup").hidden = setupHidden || Object.values(done).every(Boolean);
}
FIELDS.forEach((k) => {
  const el = $(k);
  el.addEventListener("change", () => { save(); if (el.type === "number") el.value = collect()[k]; });
  if (el.type === "text" || el.tagName === "TEXTAREA") el.addEventListener("input", save); // the popup can close at any moment
});
all("#presets button").forEach((b) => (b.onclick = () => { for (const [k, v] of Object.entries(PRESETS[b.dataset.p])) $(k).value = v; save(); }));
all("[data-copy]").forEach((b) => (b.onclick = async () => {
  const el = $(b.dataset.copy);
  try { await navigator.clipboard.writeText(el.value ?? el.textContent); b.textContent = "Copied"; } catch (e) { b.textContent = "Failed"; }
  setTimeout(() => (b.textContent = "Copy"), 1500);
}));
// dangerous buttons ask once more
function confirmClick(id, sure, run) {
  const b = $(id), text = b.textContent;
  let t = null;
  const reset = () => { clearTimeout(t); t = null; b.textContent = text; b.className = "quiet"; };
  b.onclick = () => {
    if (t) { reset(); run(); return; }
    b.textContent = sure; b.className = "sure"; t = setTimeout(reset, 4000);
  };
}
// run something slow: block the button and show the result under it
async function busy(btn, msgId, wait, run) {
  btn.disabled = true; say(msgId, wait);
  try { await run(); } finally { btn.disabled = false; refreshForm(); }
}

// ---------- moments ----------
function ago(time) {
  const m = Math.floor((Date.now() - new Date(time)) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ago`;
  return new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
function momentHtml(s) {
  const clip = safeUrl(s.clipUrl, CLIP_URL), vod = safeUrl(s.vodUrl, VOD_URL), link = safeUrl(s.link, STREAM_URL);
  const [url, label] = clip ? [clip, "Open clip"] : vod ? [vod, "Open moment"] : [link, s.kind === "vod" ? "Open moment" : "Open stream"];
  let why = "", warn = false;
  if (!clip && s.platform === "twitch" && s.kind === "live") {
    const st = s.clipStatus;
    if (!st) why = Date.now() - new Date(s.time) < 120e3 ? "Working on it…" : "";
    else if (!/auto-clip is off/.test(st)) { why = "No clip: " + st; warn = !/teammate|clips are off for|weak spike/.test(st); }
  }
  const where = s.platform === "kick" ? "Kick" : "Twitch";
  return `<article class="item">
    <span class="ico" title="${esc(TYPE_NAME[s.type] || "buzz")}">${TYPE_ICON[s.type] || "💬"}</span>
    <div><div class="who">${esc(s.channel)} <span title="${esc(new Date(s.time).toLocaleString())}">${where} · ${esc(ago(s.time))}</span></div>
    <div class="what"><b>×${esc(s.ratio)}</b> chat speed${s.streamTime ? ` · at ${esc(s.streamTime)}` : ""}${s.clipAsk ? " · 📎 “clip it”" : ""}</div></div>
    ${url ? `<a class="btn ${clip ? "main" : ""}" href="${esc(url)}" target="_blank" rel="noopener">${label}</a>` : "<span></span>"}
    ${why ? `<div class="why ${warn ? "warn" : ""}">${esc(why)}</div>` : ""}
  </article>`;
}
function renderMoments() {
  const rows = spikes.filter((s) => filter === "all" || (filter === "ask" ? s.clipAsk : filter === "clipped" ? s.clipUrl : s.type === filter));
  $("filters").hidden = $("listActions").hidden = !spikes.length;
  $("count").textContent = rows.length > 200 ? `Newest 200 of ${rows.length}` : filter === "all" ? plural(rows.length, "moment") : `${rows.length} of ${spikes.length}`;
  $("list").innerHTML = rows.length ? rows.slice(-200).reverse().map(momentHtml).join("")
    : spikes.length ? '<div class="empty"><b>Nothing here</b>No moments of this kind yet.</div>'
    : '<div class="empty"><b>No moments yet</b>When a chat suddenly speeds up, the moment appears here.<br><button id="goLive" class="main">Add a streamer</button></div>';
  if ($("goLive")) $("goLive").onclick = () => { openTab("live"); $("addName").focus(); };
}
all("#filters button").forEach((b) => (b.onclick = () => {
  filter = b.dataset.f;
  all("#filters button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  renderMoments();
}));
confirmClick("clear", "Delete all moments?", () => ask("clearSpikes"));
$("hideSetup").onclick = () => { setupHidden = true; chrome.storage.local.set({ setupHidden: true }); refreshForm(); };
all("[data-go]").forEach((b) => (b.onclick = () => { openTab("settings"); $(b.dataset.go).open = true; $(b.dataset.go).scrollIntoView(); }));

$("csv").onclick = () => {
  const cols = ["time", "platform", "channel", "kind", "type", "clipAsk", "perMin", "ratio", "streamTime", "clipStart", "link", "clipUrl", "vodUrl", "clipStatus", "source"];
  const cell = (v) => `"${String(v ?? "").replace(/^[=+\-@\t]/, "'$&").replace(/"/g, '""')}"`; // spreadsheets must not run it as a formula
  const csv = [cols.join(",")].concat(spikes.map((x) => cols.map((c) => cell(x[c])).join(","))).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv" }));
  a.download = `vs-spikes-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

// ---------- live ----------
const SOURCE = { list: "your list", tab: "open tab", top: "top stream" };
async function renderLive() {
  const r = await ask("live"), st = $("status");
  if (!r) { st.textContent = "Restarting…"; st.className = "status wait"; return; }
  const rows = r.channels, twitch = rows.some((c) => c.platform === "twitch");
  const bad = twitch && r.ws !== "connected";
  st.textContent = bad ? "Connecting…" : rows.length ? `Watching ${plural(rows.length, "stream")}` : "Not watching";
  st.className = "status " + (bad ? "wait" : rows.length ? "on" : "");
  if ($("live").hidden) return;
  $("topStatus").textContent = !r.top.on ? "" : r.top.error ? `Top streams: ${r.top.error}` : `Top streams: ${r.top.count || 0} found`;
  const fill = (c) => (c.warming || !c.need ? 0 : Math.min(1, c.ratio / c.need));
  rows.sort((a, b) => fill(b) - fill(a) || a.channel.localeCompare(b.channel));
  $("liveHint").hidden = !rows.length;
  const html = rows.map((c) => `<div class="chan"><div class="line"><b>${esc(c.channel)}</b><small>${esc(SOURCE[c.source] || "")}</small>
      <span class="muted">${c.warming ? "learning chat speed…" : `×${c.ratio.toFixed(1)} of ×${c.need.toFixed(1)}`} · ${c.perMin}/min</span>
      ${c.source === "list" ? `<button class="quiet" data-stop="${esc(c.channel)}" aria-label="Stop watching ${esc(c.channel)}" title="Stop watching">✕</button>` : ""}</div>
      <div class="bar ${fill(c) >= 0.8 ? "hot" : ""}"><i style="width:${Math.round(fill(c) * 100)}%"></i></div></div>`).join("")
    || '<div class="empty"><b>Not watching anyone</b>Add a streamer above or open a stream in Chrome.</div>';
  const focus = document.activeElement && document.activeElement.dataset.stop;
  $("liveList").innerHTML = html;
  if (focus) all("[data-stop]").filter((b) => b.dataset.stop === focus).forEach((b) => b.focus());
}
$("liveList").onclick = async (e) => {
  const name = e.target.dataset.stop;
  if (!name) return;
  $("alwaysTrack").value = watchList().filter((x) => x !== name).join(", ");
  await save(); say("addMsg", `Removed ${name}.`); renderLive();
};
$("addForm").onsubmit = async (e) => {
  e.preventDefault();
  const raw = $("addName").value.trim().toLowerCase();
  if (/kick\.com/.test(raw)) return say("addMsg", "Kick streams are watched when you open them in Chrome.", "bad");
  const name = raw.replace(/^(https?:\/\/)?((www|m)\.)?twitch\.tv\//, "").replace(/[/?#].*$/, "").replace(/^@/, "");
  if (!/^[a-z0-9_]{2,25}$/.test(name)) return say("addMsg", "Enter a Twitch name, for example ohnepixel.", "bad");
  if (watchList().includes(name)) return say("addMsg", `${name} is already on your list.`);
  $("alwaysTrack").value = [...watchList(), name].join(", ");
  $("addName").value = "";
  await save(); say("addMsg", `Added ${name}.`, "ok"); setTimeout(renderLive, 200);
};

// ---------- stats ----------
const duration = (sec) => { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
function renderStats() {
  chrome.storage.local.get("chanStats", (r) => {
    const today = new Date().toDateString(), now = spikes.filter((s) => new Date(s.time).toDateString() === today);
    $("sToday").textContent = now.length;
    $("sTotal").textContent = spikes.length;
    $("sClips").textContent = spikes.filter((s) => s.clipUrl).length;
    $("typeLine").textContent = now.length ? "Today: " + ["funny", "hype", "shock", "general"].map((t) => `${TYPE_ICON[t]} ${now.filter((s) => (s.type || "general") === t).length}`).join("   ") : "";
    const byKey = {};
    const row = (platform, channel) => (byKey[platform + ":" + channel] ||= { platform, channel, sec: 0, msgs: 0, spikes: 0 });
    Object.values(r.chanStats || {}).forEach((s) => Object.assign(row(s.platform, s.channel), { sec: s.sec, msgs: s.msgs }));
    spikes.forEach((s) => row(s.platform, s.channel).spikes++);
    const rows = Object.values(byKey);
    $("sHours").textContent = (rows.reduce((a, s) => a + s.sec, 0) / 3600).toFixed(1);
    rows.forEach((s) => (s.rate = s.sec >= 1800 ? s.spikes / (s.sec / 3600) : null)); // under 30 min says little
    rows.sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1) || b.spikes - a.spikes);
    $("chanTable").innerHTML = rows.map((s) => `<tr><td>${esc(s.channel)}${s.platform === "kick" ? " (Kick)" : ""}</td><td>${duration(s.sec)}</td>
      <td>${s.sec ? Math.round(s.msgs / (s.sec / 60)) : "–"}</td><td>${s.spikes}</td>
      <td${s.rate === null ? ' title="Needs 30 minutes of watching"' : ""}>${s.rate === null ? "–" : s.rate.toFixed(1)}</td></tr>`).join("")
      || '<tr><td colspan="5" class="muted">Appears after a few minutes of watching.</td></tr>';
    const hours = new Array(24).fill(0);
    spikes.forEach((s) => hours[new Date(s.time).getHours()]++);
    const max = Math.max(1, ...hours);
    $("hours").innerHTML = hours.map((v, i) => `<div title="${String(i).padStart(2, "0")}:00: ${plural(v, "moment")}" style="height:${(v / max) * 100}%"></div>`).join("");
  });
}
confirmClick("resetStats", "Reset? Moments are kept", async () => { await ask("clearStats"); renderStats(); });
$("reportNow").onclick = (e) => busy(e.target, "reportMsg", "Sending…", async () => {
  await save();
  const r = await ask("reportNow");
  say("reportMsg", r && r.ok ? "Sent to your ntfy topic." : `Not sent: ${(r && r.error) || "no answer"}`, r && r.ok ? "ok" : "bad");
});

// ---------- Twitch and phone ----------
function renderAccount(a) {
  account = a;
  const el = $("acct"), on = !!(a && a.connected);
  const days = on && a.expiresAt ? Math.max(0, Math.round((a.expiresAt - Date.now()) / 864e5)) : null;
  const problem = on && (a.canClip === false ? "Clips are not allowed for this login. Disconnect and connect again." : a.clientMatch === false ? "The Client ID was changed. Disconnect and connect again." : "");
  el.textContent = !on ? (a && /expired|offline/.test(a.reason || "") ? `Twitch: ${a.reason}` : "Connect your Twitch account to make clips. You do this once.")
    : problem || `Connected${a.login ? " as " + a.login : ""}${days === null ? "" : ` · ${plural(days, "day")} left`}`;
  el.className = "note " + (problem ? "bad" : on ? "ok" : "");
  $("twitchSetup").hidden = on && !problem;
  $("connect").textContent = on ? "Disconnect" : "Connect Twitch";
  $("connect").className = on ? "" : "main";
  $("testClip").hidden = !on;
  refreshForm();
}
$("connect").onclick = (e) => busy(e.target, "clipMsg", "", async () => {
  if (account && account.connected) { await ask("disconnectTwitch"); renderAccount({ connected: false }); return say("clipMsg", "Disconnected."); }
  if (!$("twitchClientId").value.trim()) { $("twitchClientId").focus(); return say("clipMsg", "Add your Client ID first.", "bad"); }
  await save();
  say("clipMsg", "Finish the login in the Twitch window. If this popup closes, open it again after that.");
  const r = await ask("connectTwitch");
  if (r && r.ok) { renderAccount(r.account); say("clipMsg", "Connected.", "ok"); }
  else say("clipMsg", `Could not connect: ${(r && r.error) || "no answer"}`, "bad");
});
$("testClip").onclick = (e) => busy(e.target, "clipMsg", "Making a clip. This can take up to a minute…", async () => {
  await save();
  const [tab] = await new Promise((done) => chrome.tabs.query({ active: true, lastFocusedWindow: true }, done));
  let channel = "";
  try { const u = new URL(tab.url); if (u.hostname === "www.twitch.tv") channel = u.pathname.split("/")[1] || ""; } catch (err) {}
  const r = await ask("testClip", { channel }), url = r && safeUrl(r.clipUrl, CLIP_URL);
  if (!url) return say("clipMsg", `No clip: ${(r && r.error) || "no answer"}`, "bad");
  say("clipMsg", "It works. ", "ok");
  $("clipMsg").insertAdjacentHTML("beforeend", `<a href="${esc(url)}" target="_blank" rel="noopener">Open the test clip</a>`);
});
$("testPhone").onclick = (e) => busy(e.target, "phoneMsg", "Sending…", async () => {
  await save();
  const r = await ask("testPhone");
  if (r && r.ok) say("phoneMsg", "Sent. Check your phone." + ($("phoneAlerts").checked ? "" : " Turn on the switch above to get real alerts."), "ok");
  else say("phoneMsg", `Not sent: ${(r && r.error) || "no answer"}`, "bad");
});
$("refreshTop").onclick = (e) => busy(e.target, "topMsg", "Updating…", async () => {
  await save();
  const r = await ask("refreshTop");
  say("topMsg", !r || r.error ? `Not updated: ${(r && r.error) || "no answer"}` : `Found ${plural(r.list.length, "stream")}.`, !r || r.error ? "bad" : "ok");
});

// ---------- tabs ----------
const tabs = all("[role=tab]");
function openTab(id) {
  tabs.forEach((t) => {
    const on = t.getAttribute("aria-controls") === id;
    t.setAttribute("aria-selected", String(on)); t.tabIndex = on ? 0 : -1;
    $(t.getAttribute("aria-controls")).hidden = !on;
  });
  document.querySelector("main").scrollTop = 0;
  if (id === "stats") renderStats();
  if (id === "live") renderLive();
}
tabs.forEach((t, i) => {
  t.onclick = () => openTab(t.getAttribute("aria-controls"));
  t.onkeydown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) { const next = tabs[(i + step + tabs.length) % tabs.length]; next.focus(); next.click(); }
  };
});

// ---------- start ----------
$("ver").textContent = "v" + chrome.runtime.getManifest().version;
$("redirect").textContent = chrome.identity.getRedirectURL();
chrome.storage.onChanged.addListener((ch) => {
  if (!ch.spikes) return;
  spikes = ch.spikes.newValue || [];
  renderMoments(); refreshForm(); ask("seen");
  if (!$("stats").hidden) renderStats();
});
chrome.storage.local.get(["spikes", "settings", "setupHidden", "twitchAccount", "twitchToken"], (r) => {
  spikes = r.spikes || []; setupHidden = !!r.setupHidden;
  const s = withDefaults(r.settings);
  if (!s.ntfyTopic) s.ntfyTopic = "vs-spikes-" + [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  FIELDS.forEach((k) => { const el = $(k); if (el.type === "checkbox") el.checked = !!s[k]; else el.value = s[k]; });
  loaded = true;
  if (!r.settings || r.settings.ntfyTopic !== s.ntfyTopic || r.settings.phoneAlerts !== s.phoneAlerts) chrome.storage.local.set({ settings: collect() });
  renderAccount(r.twitchToken ? r.twitchAccount || { connected: true } : { connected: false });
  renderMoments();
  ask("seen");
  ask("twitchStatus").then((a) => a && renderAccount(a));
  renderLive(); setInterval(renderLive, 2000);
});
