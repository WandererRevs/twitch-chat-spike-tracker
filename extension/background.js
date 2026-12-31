// Twitch Chat Spike Tracker for Clips — background worker
// Made by A.Gorevs · MIT License
// - reads Twitch chat directly (anonymous, read-only IRC) for live channels
// - moment type from chat text (funny / hype / shock / "clip it")
// - adaptive spike threshold per channel
// - auto-tracks the top live streams of a game (GTA VI) via Helix
// - auto-clips (Helix) with a visible reason when no clip is made, test clip, account check
// - phone alerts (ntfy), team mode without duplicate clips, daily report
const API = "https://api.twitch.tv/helix";
const IRC = "wss://irc-ws.chat.twitch.tv:443";
importScripts("shared.js");

const get = (keys) => new Promise((r) => chrome.storage.local.get(keys, r));
const set = (obj) => new Promise((r) => chrome.storage.local.set(obj, r));

// Storage updates run one after another. Otherwise two channels saving at the same moment overwrite each other.
let queue = Promise.resolve();
function locked(fn) { const p = queue.then(fn); queue = p.catch(() => {}); return p; }

let settings = { ...DEFAULTS };
const pageLive = {};    // Kick and VOD tabs report their own numbers
const tabSeen = {};     // channel -> last heartbeat from an open tab
let topChannels = [];   // from Helix (auto top)
let topInfo = { at: 0, error: "", gameId: "" };
const chans = {};
let ws = null, wsReady = false, wsStatus = "off", lastMsgAt = 0;
let bucketTimer = null, topTimer = null;
const idCache = {}, uptimeCache = {};
let instanceId = "";

// ---------------- settings ----------------
async function loadSettings() {
  const r = await get(["settings", "instanceId"]);
  settings = withDefaults(r.settings);
  instanceId = r.instanceId || Math.random().toString(36).slice(2, 10);
  if (!r.instanceId) await set({ instanceId });
}
function applySettings(next) {
  const before = settings;
  settings = next;
  if (before.bucketSec !== next.bucketSec) restartBuckets();
  if (["autoTop", "topGame", "topN", "topLang"].some((k) => before[k] !== next[k])) {
    clearTimeout(topTimer);
    topTimer = setTimeout(() => refreshTop(true), 1500); // wait until typing stops
  }
  syncChannels();
}
chrome.storage.onChanged.addListener((ch) => { if (ch.settings) applySettings(withDefaults(ch.settings.newValue)); });

const validName = (s) => /^[a-z0-9_]{2,25}$/.test(s);
function alwaysList() {
  return (settings.alwaysTrack || "").split(/[\s,;]+/).map((s) => s.trim().toLowerCase().replace(/^#|^@/, "")).filter(validName);
}
function sourceOf(c) {
  if (alwaysList().includes(c)) return "list";
  if (tabSeen[c] && Date.now() - tabSeen[c] < 90e3) return "tab";
  if (settings.autoTop && topChannels.includes(c)) return "top";
  return "";
}
function wantedChannels() {
  const now = Date.now();
  const fromTabs = Object.keys(tabSeen).filter((c) => now - tabSeen[c] < 90e3);
  const top = settings.autoTop ? topChannels : [];
  return [...new Set([...alwaysList(), ...fromTabs, ...top])].slice(0, 80);
}

// ---------------- short-term state survives worker restarts ----------------
const newChan = () => ({ cur: 0, cats: newCats(), history: [], lastSpikeAt: 0, lastSpikeId: 0,
  lastType: "", acc: { sec: 0, msgs: 0, peak: 0 }, joined: false, perMin: 0, ratio: 0, need: 0, needMsgs: 0 });
async function restoreState() {
  try {
    const r = await chrome.storage.session.get(["chans", "tabSeen", "topChannels", "topInfo", "savedAt"]);
    if (!r.savedAt || Date.now() - r.savedAt > 5 * 60e3) return; // too old: chat has moved on
    Object.assign(tabSeen, r.tabSeen || {});
    topChannels = r.topChannels || [];
    topInfo = r.topInfo || topInfo;
    for (const [c, s] of Object.entries(r.chans || {})) {
      chans[c] = Object.assign(newChan(), { history: s.history || [], lastSpikeAt: s.lastSpikeAt || 0, lastSpikeId: s.lastSpikeId || 0, lastType: s.lastType || "" });
    }
  } catch (e) {}
}
function persistState() {
  const slim = {};
  for (const [c, s] of Object.entries(chans)) slim[c] = { history: s.history.slice(-60), lastSpikeAt: s.lastSpikeAt, lastSpikeId: s.lastSpikeId, lastType: s.lastType };
  try { chrome.storage.session.set({ chans: slim, tabSeen, topChannels, topInfo, savedAt: Date.now() }); } catch (e) {}
}

// ---------------- IRC ----------------
function connect() {
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  wsReady = false; wsStatus = "connecting";
  let sock;
  try { sock = ws = new WebSocket(IRC); } catch (e) { wsStatus = "error"; return; }
  sock.onopen = () => {
    sock.send("CAP REQ :twitch.tv/commands");
    sock.send("NICK justinfan" + Math.floor(10000 + Math.random() * 80000));
  };
  sock.onmessage = (ev) => {
    lastMsgAt = Date.now();
    for (const line of String(ev.data).split("\r\n")) {
      if (!line) continue;
      if (line.startsWith("PING")) { sock.send("PONG :tmi.twitch.tv"); continue; }
      const m = line.match(/ PRIVMSG #([a-z0-9_]+) :(.*)$/);
      if (m) { const c = chans[m[1]]; if (c) { c.cur++; classify(m[2], c.cats); } continue; }
      if (/ 001 /.test(line)) { wsReady = true; wsStatus = "connected"; Object.values(chans).forEach((c) => (c.joined = false)); syncChannels(); }
      if (line.includes("RECONNECT")) { try { sock.close(); } catch (e) {} }
    }
  };
  sock.onclose = () => {
    if (sock !== ws) return; // an old connection closing must not touch the new one
    wsReady = false;
    const want = wantedChannels().length;
    wsStatus = want ? "reconnecting" : "off";
    if (want) setTimeout(connect, 3000);
  };
  sock.onerror = () => { if (sock === ws) wsStatus = "error"; };
}

function syncChannels() {
  const want = new Set(wantedChannels());
  for (const c of want) if (!chans[c]) chans[c] = newChan();
  if (!want.size && !Object.keys(chans).length) return;
  if (want.size) connect();
  let delay = 0;
  for (const [c, s] of Object.entries(chans)) {
    if (want.has(c) && !s.joined && wsReady) {
      s.joined = true;
      setTimeout(() => ws && ws.readyState === 1 && ws.send("JOIN #" + c), delay);
      delay += 600; // stay well under Twitch's join rate limit
    }
    if (!want.has(c)) {
      if (s.joined && ws && ws.readyState === 1) ws.send("PART #" + c);
      flushStats(c);
      delete chans[c];
    }
  }
}

// ---------------- spike detection ----------------
function restartBuckets() {
  if (bucketTimer) clearInterval(bucketTimer);
  bucketTimer = setInterval(tickAll, settings.bucketSec * 1000);
}

let lastTick = Date.now();
function tickAll() {
  const now = Date.now();
  const elapsed = Math.max(1, (now - lastTick) / 1000);
  lastTick = now;
  const scale = Math.min(1, settings.bucketSec / elapsed); // worker was slowed down → normalise counts
  for (const [c, s] of Object.entries(chans)) {
    if (!s.joined) continue;
    const n = Math.round(s.cur * scale);
    const cats = s.cats;
    s.cur = 0; s.cats = newCats();
    const v = judge(s.history, n, cats, settings);
    const cool = now - s.lastSpikeAt > settings.cooldownSec * 1000;
    s.history.push(n);
    if (s.history.length > 120) s.history.shift();
    s.ratio = v.ratio;
    s.need = v.need;
    s.needMsgs = v.needMsgs;
    s.perMin = Math.round(n * 60 / settings.bucketSec);
    s.acc.sec += settings.bucketSec; s.acc.msgs += n; s.acc.peak = Math.max(s.acc.peak, s.perMin);
    if (s.acc.sec >= 60) flushStats(c);
    if (cool && v.hit) {
      const mt = momentType(cats, n);
      s.lastSpikeAt = now; s.lastSpikeId = now; s.lastType = mt.type;
      logSpike(c, n, v.ratio, now, mt, v.trigger).catch((e) => console.warn("spike failed", e));
    }
  }
  persistState();
  syncChannels();
}

async function flushStats(c) {
  const s = chans[c];
  if (!s || !s.acc.sec) return;
  const add = s.acc; s.acc = { sec: 0, msgs: 0, peak: 0 };
  await addStats("twitch", c, add);
}
function addStats(platform, channel, add) {
  return locked(async () => {
    const all = (await get("chanStats")).chanStats || {};
    const key = platform + ":" + channel;
    const st = all[key] || { platform, channel, sec: 0, msgs: 0, peakPerMin: 0 };
    st.sec += add.sec; st.msgs += add.msgs; st.peakPerMin = Math.max(st.peakPerMin, add.peak); st.lastSeen = Date.now();
    all[key] = st;
    await set({ chanStats: all });
  });
}

// ---------------- Twitch API ----------------
async function getToken() { return (await get("twitchToken")).twitchToken || null; }

async function twitch(path, token, method = "GET") {
  const res = await fetch(API + path, { method, headers: { Authorization: "Bearer " + token, "Client-Id": settings.twitchClientId } });
  let data = null;
  try { data = await res.json(); } catch (e) {}
  if (res.status === 401) await handleExpired();
  return { status: res.status, data };
}

let expiredNotified = false;
async function handleExpired() {
  await set({ twitchToken: null, twitchAccount: null });
  if (!expiredNotified) { expiredNotified = true; notifyPhone("⚠️ Twitch disconnected", "Open the extension → Settings → Connect Twitch", null); }
}

async function validateToken() {
  const token = await getToken();
  if (!token) return { connected: false, reason: "not connected" };
  try {
    const res = await fetch("https://id.twitch.tv/oauth2/validate", { headers: { Authorization: "OAuth " + token } });
    if (res.status === 401) { await handleExpired(); return { connected: false, reason: "login expired" }; }
    const d = await res.json();
    const acc = { connected: true, login: d.login, userId: d.user_id, expiresAt: Date.now() + (d.expires_in || 0) * 1000,
      canClip: (d.scopes || []).includes("clips:edit"), clientMatch: !settings.twitchClientId || d.client_id === settings.twitchClientId };
    await set({ twitchAccount: acc });
    return acc;
  } catch (e) { return { connected: !!token, reason: "could not check (offline?)" }; }
}

async function uptimeSec(channel) {
  const token = await getToken();
  if (!token || !settings.twitchClientId) return null;
  const cached = uptimeCache[channel];
  if (cached && Date.now() - cached.at < 10 * 60e3) return cached.started ? (Date.now() - cached.started) / 1000 : null;
  const r = await twitch(`/streams?user_login=${channel}`, token);
  const st = r.data && r.data.data && r.data.data[0];
  uptimeCache[channel] = { at: Date.now(), started: st ? Date.parse(st.started_at) : null };
  return st ? (Date.now() - Date.parse(st.started_at)) / 1000 : null;
}

async function refreshTop(force) {
  if (!settings.autoTop) { topChannels = []; return; }
  if (!force && Date.now() - topInfo.at < 9 * 60e3) return;
  const token = await getToken();
  if (!token || !settings.twitchClientId) { topInfo = { ...topInfo, at: Date.now(), error: "connect Twitch first" }; return; }
  try {
    let gameId = topInfo.gameName === settings.topGame ? topInfo.gameId : "";
    if (!gameId) {
      const g = await twitch(`/games?name=${encodeURIComponent(settings.topGame)}`, token);
      gameId = g.data && g.data.data && g.data.data[0] && g.data.data[0].id;
      if (!gameId) {
        const s = await twitch(`/search/categories?query=${encodeURIComponent(settings.topGame)}&first=5`, token);
        gameId = s.data && s.data.data && s.data.data[0] && s.data.data[0].id;
      }
    }
    if (!gameId) { topInfo = { at: Date.now(), error: "game not found: " + settings.topGame, gameId: "" }; return; }
    let q = `/streams?game_id=${gameId}&type=live&first=${Math.min(100, Math.max(1, settings.topN || 20))}`;
    for (const l of settings.topLang.toLowerCase().split(/[\s,;]+/).filter(Boolean)) q += `&language=${encodeURIComponent(l)}`;
    const r = await twitch(q, token);
    const list = ((r.data && r.data.data) || []).map((s) => s.user_login.toLowerCase()).filter(validName);
    topChannels = list;
    topInfo = { at: Date.now(), error: list.length ? "" : "no live streams", gameId, gameName: settings.topGame, count: list.length };
    syncChannels();
    persistState();
  } catch (e) { topInfo = { ...topInfo, at: Date.now(), error: "Twitch API error" }; }
}

async function createClip(channel, token, title) {
  const login = channel.toLowerCase();
  if (!idCache[login]) {
    const u = await twitch(`/users?login=${encodeURIComponent(login)}`, token);
    if (u.status === 401) return { error: "Twitch login expired — reconnect" };
    const id = u.data && u.data.data && u.data.data[0] && u.data.data[0].id;
    if (!id) return { error: "streamer not found: " + login };
    idCache[login] = id;
  }
  const bid = idCache[login];
  const t = encodeURIComponent((title || `${channel} moment`).slice(0, 100));
  let r = await twitch(`/clips?broadcaster_id=${bid}&duration=${settings.clipDuration || 60}&title=${t}`, token, "POST");
  if (r.status === 400) r = await twitch(`/clips?broadcaster_id=${bid}`, token, "POST"); // API without duration/title
  if (r.status >= 500) { await new Promise((x) => setTimeout(x, 2000)); r = await twitch(`/clips?broadcaster_id=${bid}`, token, "POST"); }
  if (r.status === 429) { await new Promise((x) => setTimeout(x, 20000)); r = await twitch(`/clips?broadcaster_id=${bid}&duration=${settings.clipDuration || 60}`, token, "POST"); }
  if (r.status === 401) return { error: "Twitch login expired — reconnect" };
  if (r.status === 403) return { error: "channel restricts clips (followers/subs only?) or clips are off" };
  if (r.status === 404) return { error: "streamer is offline" };
  if (r.status === 429) return { error: "Twitch rate limit — too many clips" };
  const c = r.data && r.data.data && r.data.data[0];
  if (!c) return { error: `clip was not created (HTTP ${r.status}${r.data && r.data.message ? ": " + r.data.message : ""})` };
  // Twitch needs ~15–60 s to process a new clip; only report it when it really exists
  for (let i = 0; i < 9; i++) {
    await new Promise((x) => setTimeout(x, i === 0 ? 12000 : 6000));
    const g = await twitch(`/clips?id=${encodeURIComponent(c.id)}`, token);
    const got = g.data && g.data.data && g.data.data[0];
    if (got) return { clipUrl: got.url || "https://clips.twitch.tv/" + c.id, editUrl: c.edit_url, thumb: got.thumbnail_url };
  }
  return { error: "Twitch did not process the clip within a minute (the stream may be delayed) — check your Creator Dashboard later", pendingUrl: "https://clips.twitch.tv/" + c.id };
}

// why would a clip NOT be made? (null = go ahead)
async function clipBlocker(entry) {
  if (entry.platform !== "twitch") return "Kick has no clips API — alert only";
  if (entry.kind !== "live") return "VOD — clips are only made on live streams";
  if (!settings.autoClip) return "auto-clip is off";
  if (!settings.twitchClientId) return "no Twitch Client ID in Settings";
  if (!(await getToken())) return "Twitch is not connected";
  const allowed = { funny: settings.clipFunny, hype: settings.clipHype, shock: settings.clipShock, general: settings.clipGeneral };
  if (!(allowed[entry.type] || (entry.clipAsk && settings.clipAsk))) return `clips are off for type "${TYPE_NAME[entry.type]}"`;
  if (settings.clipMinRatio > 0 && !(entry.clipAsk && settings.clipAsk) && entry.ratio < settings.clipMinRatio)
    return `weak spike (x${entry.ratio} < x${settings.clipMinRatio})`;
  return null;
}

// Take one place in the hourly limit. Checked and saved in one step, so many spikes at once cannot go over it
function takeClipSlot() {
  return locked(async () => {
    const log = ((await get("clipLog")).clipLog || []).filter((t) => t > Date.now() - 3600e3);
    if (log.length >= settings.maxClipsPerHour) return null;
    const slot = Date.now() + Math.random();
    await set({ clipLog: [...log, slot] });
    return slot;
  });
}
const freeClipSlot = (slot) => locked(async () => set({ clipLog: ((await get("clipLog")).clipLog || []).filter((t) => t !== slot) }));

// ---------------- team mode: one clip per moment across all teammates ----------------
const syncTopic = () => settings.ntfyTopic ? settings.ntfyTopic + "-sync" : "";
async function teamClaim(channel) {
  if (!settings.teamMode || !syncTopic()) return { mine: true };
  const claimId = instanceId + "-" + Date.now();
  try {
    await fetch("https://ntfy.sh/", { method: "POST", body: JSON.stringify({ topic: syncTopic(), title: "claim", message: claimId, tags: ["claim", channel], priority: 1 }) });
    await new Promise((x) => setTimeout(x, 3000));
    const res = await fetch(`https://ntfy.sh/${encodeURIComponent(syncTopic())}/json?poll=1&since=120s`);
    const lines = (await res.text()).split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
    const claims = lines.filter((m) => m.title === "claim" && (m.tags || []).includes(channel) && Date.now() / 1000 - m.time < 75)
      .sort((a, b) => a.time - b.time || String(a.message).localeCompare(String(b.message)));
    const done = lines.find((m) => m.title === "clip" && (m.tags || []).includes(channel) && Date.now() / 1000 - m.time < 75);
    if (done) return { mine: false, clipUrl: done.click || "" };
    if (claims.length && claims[0].message !== claimId) return { mine: false };
    return { mine: true };
  } catch (e) { return { mine: true }; }
}
async function teamDone(channel, clipUrl) {
  if (!settings.teamMode || !syncTopic() || !clipUrl) return;
  try { await fetch("https://ntfy.sh/", { method: "POST", body: JSON.stringify({ topic: syncTopic(), title: "clip", message: instanceId, tags: ["clip", channel], click: clipUrl, priority: 1 }) }); } catch (e) {}
}

// link to the moment in the live stream's recording (VOD), so nothing is lost when no clip is made
async function vodLink(channel, atMs) {
  try {
    const token = await getToken();
    if (!token || !settings.twitchClientId) return null;
    const login = channel.toLowerCase();
    if (!idCache[login]) {
      const u = await twitch(`/users?login=${encodeURIComponent(login)}`, token);
      const id = u.data && u.data.data && u.data.data[0] && u.data.data[0].id;
      if (!id) return null;
      idCache[login] = id;
    }
    const v = await twitch(`/videos?user_id=${idCache[login]}&type=archive&first=1`, token);
    const vid = v.data && v.data.data && v.data.data[0];
    if (!vid) return null;
    const off = (atMs - Date.parse(vid.created_at)) / 1000 - settings.bucketSec - settings.leadSec;
    if (off < 0 || off > 48 * 3600) return null; // not the current broadcast
    return `https://www.twitch.tv/videos/${vid.id}?t=${fmtTime(off)}`;
  } catch (e) { return null; }
}

// ---------------- spikes ----------------
async function logSpike(channel, n, ratio, now, mt, trigger) {
  let streamTime = "", clipStart = "";
  try {
    const up = await uptimeSec(channel);
    if (up !== null) { streamTime = fmtTime(up - settings.bucketSec); clipStart = fmtTime(up - settings.bucketSec - settings.leadSec); }
  } catch (e) {}
  const entry = {
    id: `${now}-${channel}`, at: now, time: new Date(now).toISOString(), platform: "twitch", channel, msgs: n,
    perMin: Math.round(n * 60 / settings.bucketSec), ratio: Math.round(ratio * 10) / 10,
    kind: "live", streamTime, clipStart, link: "https://www.twitch.tv/" + channel, title: channel,
    type: mt.type, clipAsk: mt.clipAsk, trigger, source: sourceOf(channel) || "tab"
  };
  await saveSpike(entry);
  await onSpike(entry);
}

async function saveSpike(entry) {
  await locked(async () => {
    const list = (await get("spikes")).spikes || [];
    list.push(entry);
    await set({ spikes: list.slice(-1000), unseen: ((await get("unseen")).unseen || 0) + 1 });
  });
  updateBadge();
}
async function updateBadge() {
  const n = (await get("unseen")).unseen || 0;
  try {
    await chrome.action.setBadgeBackgroundColor({ color: "#e0246f" });
    await chrome.action.setBadgeText({ text: n ? (n > 99 ? "99+" : String(n)) : "" });
  } catch (e) {}
}
function updateSpike(id, patch) {
  return locked(async () => {
    const list = (await get("spikes")).spikes || [];
    const s = list.find((x) => x.id === id);
    if (s) { Object.assign(s, patch); await set({ spikes: list }); }
  });
}

async function autoClip(entry) {
  const slot = await takeClipSlot();
  if (!slot) return { clipStatus: "hourly clip limit reached" };
  let res;
  try {
    res = await createClip(entry.channel, await getToken(), `${TYPE_ICON[entry.type]} ${entry.channel} ${TYPE_NAME[entry.type]} x${entry.ratio}`);
  } catch (e) { await freeClipSlot(slot); throw e; }
  if (!res.clipUrl) {
    if (!res.pendingUrl) await freeClipSlot(slot); // nothing was made
    return { clipStatus: res.error };
  }
  await teamDone(entry.channel, res.clipUrl);
  return { clipUrl: res.clipUrl, editUrl: res.editUrl, clipStatus: "clipped" };
}

async function onSpike(entry) {
  entry.type = entry.type || "general";
  let clip = null, skipAlert = false;
  try {
    const blocker = await clipBlocker(entry);
    if (blocker) clip = { clipStatus: blocker };
    else {
      const team = await teamClaim(entry.channel);
      if (!team.mine) {
        clip = { clipStatus: "a teammate is clipping this moment", clipUrl: team.clipUrl || undefined };
        skipAlert = true; // the teammate's extension sends the phone alert
      } else clip = await autoClip(entry);
    }
  } catch (e) { clip = { clipStatus: "could not reach Twitch — check your connection" }; }
  if (!clip.clipUrl && entry.platform === "twitch" && entry.kind === "live") {
    const vod = await vodLink(entry.channel, entry.at);
    if (vod) clip.vodUrl = vod;
  }
  await updateSpike(entry.id, clip);
  if (skipAlert) return;
  const ask = entry.clipAsk ? " · 📎 chat wants a clip" : "";
  const title = `${TYPE_ICON[entry.type]} ${entry.channel}: ${TYPE_NAME[entry.type]} x${entry.ratio}${ask}`;
  let body = `${entry.perMin} msg/min` + (entry.streamTime ? ` · at ${entry.streamTime}` : "");
  if (clip.clipUrl) body += "\n✂️ Clip ready — tap to open";
  else if (clip.clipStatus && entry.platform === "twitch" && entry.kind === "live") body += "\n⚠️ No clip: " + clip.clipStatus;
  if (!clip.clipUrl && clip.vodUrl) body += "\n📼 Moment in the stream recording — tap to open";
  await notifyPhone(title, body, clip.clipUrl || clip.vodUrl || entry.link);
}

// ---------------- phone ----------------
async function notifyPhone(title, body, click, force) {
  if (!settings.ntfyTopic || !(settings.phoneAlerts || force)) return { ok: false, error: "phone alerts are off" };
  try {
    const msg = { topic: settings.ntfyTopic, title, message: body, tags: [], priority: 4 };
    if (click) msg.click = click;
    const res = await fetch("https://ntfy.sh/", { method: "POST", body: JSON.stringify(msg) });
    if (res.ok) return { ok: true };
    return { ok: false, error: res.status === 429 ? "ntfy limit reached, try later" : `ntfy refused the message (${res.status})` };
  } catch (e) { return { ok: false, error: "could not reach ntfy.sh" }; }
}

async function buildReport(dayStr) {
  const r = await get(["spikes"]);
  const day = dayStr || new Date().toDateString();
  const sp = (r.spikes || []).filter((s) => new Date(s.time).toDateString() === day);
  const clips = sp.filter((s) => s.clipUrl);
  const byCh = {};
  sp.forEach((s) => (byCh[s.channel] = (byCh[s.channel] || 0) + 1));
  const top = Object.entries(byCh).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, n]) => `${c} (${n})`).join(", ");
  const types = ["funny", "hype", "shock", "general"].map((t) => `${TYPE_ICON[t]}${sp.filter((s) => s.type === t).length}`).join(" ");
  const best = [...sp].sort((a, b) => b.ratio - a.ratio)[0];
  let body = `Spikes: ${sp.length} · clips: ${clips.length}\n${types}`;
  if (top) body += `\nTop streamers: ${top}`;
  if (best) body += `\nBest moment: ${best.channel} x${best.ratio}`;
  return { title: "📊 VS daily report", body, click: best ? best.clipUrl || best.link : null };
}
async function maybeSendReport() {
  if (!settings.report || !settings.phoneAlerts || !settings.ntfyTopic) return;
  const now = new Date();
  if (now.getHours() !== Number(settings.reportHour)) return;
  const key = now.toDateString();
  const r = await get("lastReport");
  if (r.lastReport === key) return;
  const rep = await buildReport(key);
  await set({ lastReport: key });
  await notifyPhone(rep.title, rep.body, rep.click);
}

// ---------------- connect Twitch ----------------
async function connectTwitch() {
  if (!settings.twitchClientId) throw new Error("Add your Twitch Client ID in Settings first");
  const state = crypto.randomUUID();
  const url = "https://id.twitch.tv/oauth2/authorize?" + new URLSearchParams({
    client_id: settings.twitchClientId, redirect_uri: chrome.identity.getRedirectURL(),
    response_type: "token", scope: "clips:edit", force_verify: "true", state
  });
  const redirect = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
  const back = new URLSearchParams(new URL(redirect).hash.slice(1));
  if (back.get("state") !== state) throw new Error("Twitch login could not be verified, try again");
  const token = back.get("access_token");
  if (!token) throw new Error("Twitch did not return a token");
  await set({ twitchToken: token });
  expiredNotified = false;
  const acc = await validateToken();
  refreshTop(true);
  return acc;
}

// ---------------- messages ----------------
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    await ready;
    if (msg.type === "pageSpike") { reply({ ok: true }); await saveSpike(msg.entry); await onSpike(msg.entry); return; }
    if (msg.type === "pageStats") { await addStats(msg.platform, msg.channel, msg.add); reply({ ok: true }); return; }
    if (msg.type === "pageLive") { pageLive[msg.platform + ":" + msg.row.channel] = { ...msg.row, at: Date.now() }; reply({ ok: true }); return; }
    if (msg.type === "clearSpikes") { await locked(() => set({ spikes: [], unseen: 0 })); updateBadge(); reply({ ok: true }); return; }
    if (msg.type === "clearStats") { await locked(() => set({ chanStats: {} })); reply({ ok: true }); return; }
    if (msg.type === "seen") { await locked(() => set({ unseen: 0 })); updateBadge(); reply({ ok: true }); return; }
    // the popup saves its settings right before these: read them again so the newest values are used
    if (["connectTwitch", "testClip", "testPhone", "reportNow", "refreshTop"].includes(msg.type)) applySettings(withDefaults((await get("settings")).settings));
    if (msg.type === "heartbeat") {
      const c = String(msg.channel || "").toLowerCase();
      if (validName(c)) {
        const isNew = !tabSeen[c] || Date.now() - tabSeen[c] > 90e3;
        tabSeen[c] = Date.now();
        if (isNew || !chans[c]) syncChannels();
      }
      const s = chans[c];
      reply({ ok: true, ws: wsStatus, perMin: s ? s.perMin : 0, ratio: s ? s.ratio : 0, need: s ? s.need : 0,
        history: s ? s.history.slice(-34) : [], warming: !s || s.history.length < WARMUP, lastSpikeId: s ? s.lastSpikeId : 0,
        lastType: s ? s.lastType : "", needMsgs: s ? s.needMsgs : 0 });
      return;
    }
    if (msg.type === "live") {
      const pages = Object.values(pageLive).filter((p) => Date.now() - p.at < 90e3).map((p) => ({ ...p, source: "tab" }));
      reply({ ws: wsStatus, top: { ...topInfo, on: settings.autoTop }, channels: Object.entries(chans).map(([c, s]) => ({
        platform: "twitch", channel: c, perMin: s.perMin, ratio: s.ratio, need: s.need, warming: s.history.length < WARMUP, source: sourceOf(c) })).concat(pages) });
      return;
    }
    if (msg.type === "connectTwitch") {
      try { const acc = await connectTwitch(); reply({ ok: true, account: acc }); } catch (e) { reply({ ok: false, error: String(e.message || e) }); }
      return;
    }
    if (msg.type === "disconnectTwitch") { await set({ twitchToken: null, twitchAccount: null }); reply({ ok: true }); return; }
    if (msg.type === "twitchStatus") { reply(await validateToken()); return; }
    if (msg.type === "testClip") {
      const token = await getToken();
      if (!settings.twitchClientId) { reply({ ok: false, error: "no Twitch Client ID in Settings" }); return; }
      if (!token) { reply({ ok: false, error: "Twitch is not connected" }); return; }
      const c = String(msg.channel || "").toLowerCase();
      if (!validName(c)) { reply({ ok: false, error: "open a live Twitch stream in the active tab first" }); return; }
      let res;
      try { res = await createClip(c, token, `VS test clip ${c}`); } catch (e) { res = { error: "could not reach Twitch — check your connection" }; }
      reply(res.clipUrl ? { ok: true, clipUrl: res.clipUrl } : { ok: false, error: res.error });
      return;
    }
    if (msg.type === "testPhone") { reply(await notifyPhone("VS test ✅", "Notifications work!", null, true)); return; }
    if (msg.type === "reportNow") { const rep = await buildReport(); reply(await notifyPhone(rep.title, rep.body, rep.click, true)); return; }
    if (msg.type === "refreshTop") { await refreshTop(true); reply({ ...topInfo, list: topChannels }); return; }
    reply({});
  })().catch((e) => { console.warn(msg.type, e); reply({ ok: false, error: "something went wrong, try again" }); });
  return true;
});

// keep the worker and the chat connection alive; refresh top streams; daily report; check login
for (const [name, periodInMinutes] of [["vs-keepalive", 0.5], ["vs-hourly", 60]]) {
  chrome.alarms.get(name, (a) => { if (!a) chrome.alarms.create(name, { periodInMinutes }); });
}
chrome.alarms.onAlarm.addListener(async (a) => {
  await ready;
  if (a.name === "vs-keepalive") {
    await refreshTop(false);
    if (wantedChannels().length) {
      if (!ws || ws.readyState > 1 || Date.now() - lastMsgAt > 6 * 60e3) { try { ws && ws.close(); } catch (e) {} ws = null; connect(); }
      else syncChannels();
    }
    await maybeSendReport();
  }
  if (a.name === "vs-hourly") await validateToken();
});

const ready = (async () => { await loadSettings(); await restoreState(); restartBuckets(); syncChannels(); refreshTop(false); updateBadge(); })();
