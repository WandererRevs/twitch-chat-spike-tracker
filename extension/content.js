// Twitch Chat Spike Tracker for Clips — page script for twitch.tv and kick.com
// Made by A.Gorevs · MIT License
// Twitch live: the background worker reads the chat, this script only shows the graph.
// Kick and Twitch VODs: messages are counted here, from the page.
(() => {
  if (window.__vsChatSpike) return;
  window.__vsChatSpike = true;

  const SELECTORS = [
    '[data-a-target="chat-line-message"]', ".chat-line__message",                // Twitch chat
    ".vod-message", '[data-test-selector="comment-message-selector"]',            // Twitch VOD replay
    "#chatroom-messages [data-index]", "[data-chat-entry]"                        // Kick chat
  ];
  const RESERVED = new Set(["videos", "directory", "settings", "p", "downloads", "jobs", "turbo", "search", "subscriptions",
    "inventory", "wallet", "drops", "friends", "messages", "following", "prime", "store", "moderator", "u", "clip", "clips", "embed",
    "popout", "login", "signup", "browse", "category", "categories", "dashboard", "terms-of-service", "privacy-policy"]);
  const isKick = location.hostname.endsWith("kick.com");

  let settings = { ...DEFAULTS };
  let stopMode = null, modeKey = "";

  // ---------- what kind of page is this? ----------
  function pageInfo() {
    const parts = location.pathname.split("/").filter(Boolean).map((x) => x.toLowerCase());
    const [a, b] = parts;
    if (!a) return null;
    if (isKick) {
      if (RESERVED.has(a)) return null;
      return { mode: "page", platform: "kick", channel: a, vod: b === "videos" && parts.length > 2 };
    }
    if (a === "videos" && b) return { mode: "page", platform: "twitch", channel: "", vod: true };
    const name = (a === "popout" || a === "moderator") ? b : a;
    if (!name || (name === a && RESERVED.has(a))) return null;
    if (name === a && ["videos", "clips", "clip", "schedule", "about"].includes(b)) return null;
    return /^[a-z0-9_]{2,25}$/.test(name) ? { mode: "live", platform: "twitch", channel: name } : null;
  }
  // Twitch and Kick change pages without reloading, so check the address regularly
  function route() {
    const info = pageInfo();
    const key = info ? info.mode + location.pathname : "";
    if (key === modeKey) return;
    modeKey = key;
    if (stopMode) stopMode();
    stopMode = !info ? null : info.mode === "live" ? startLive(info) : startPage(info);
  }

  function send(msg, cb) {
    try {
      chrome.runtime.sendMessage(msg, (res) => { const failed = chrome.runtime.lastError; if (cb) cb(failed ? null : res); });
      return true;
    } catch (e) { return false; } // the extension was updated or removed
  }

  // ---------- graph on the stream page ----------
  function makeBox() {
    const box = document.createElement("div");
    box.id = "vs-chat-spike";
    const root = box.attachShadow({ mode: "open" }); // the site's styles cannot break it
    root.innerHTML = `<style>
      :host { position: fixed; left: 12px; bottom: 12px; z-index: 2147483647; }
      button { display: block; box-sizing: border-box; width: 196px; margin: 0; padding: 8px 10px; text-align: left; cursor: pointer;
        font: 12px/1.35 system-ui, "Segoe UI", sans-serif; color: #f4f2f7; background: rgba(20,18,26,.94);
        border: 1px solid #3b3647; border-radius: 10px; box-shadow: 0 4px 16px rgba(0,0,0,.45); }
      button:hover { border-color: #6d6580; } button:focus-visible { outline: 2px solid #ff5fa2; outline-offset: 2px; }
      b { display: block; font-size: 13px; font-weight: 600; } small { font-size: 11px; color: #b5afc2; }
      canvas { display: block; width: 174px; height: 34px; margin-top: 6px; }
      .mini { width: auto; padding: 5px 10px; } .mini small, .mini canvas { display: none; }
      .spike { background: #c81e5b; border-color: #ff8fbd; } .spike small { color: #fff; }
    </style><button type="button"><b></b><small></small><canvas width="348" height="68"></canvas></button>`;
    const btn = root.querySelector("button"), head = root.querySelector("b"), sub = root.querySelector("small"), cv = root.querySelector("canvas");
    let mini = false, flash = null;
    const setMini = (v) => {
      mini = v; btn.classList.toggle("mini", v);
      btn.title = v ? "Show the chat graph" : "Make the chat graph small";
      btn.setAttribute("aria-expanded", String(!v));
    };
    setMini(false);
    try { chrome.storage.local.get("boxMini", (r) => setMini(!!(r && r.boxMini))); } catch (e) {}
    btn.onclick = () => { setMini(!mini); try { chrome.storage.local.set({ boxMini: mini }); } catch (e) {} };
    const api = {
      say(title, detail) {
        if (!flash) { head.textContent = title; sub.textContent = detail || ""; }
        api.show();
      },
      show() {
        box.style.display = settings.overlay ? "" : "none";
        if (document.body && !box.isConnected) document.body.appendChild(box);
      },
      numbers(d) {
        if (d.warming) api.say("Learning chat speed…", `${d.perMin} messages/min`);
        else api.say(`Chat speed ×${d.ratio.toFixed(1)}`, `Spike at ×${d.need.toFixed(1)} · ${d.perMin} messages/min`);
        const data = d.history || [], g = cv.getContext("2d"), max = Math.max(4, d.needMsgs || 0, ...data), w = cv.width / 34;
        g.clearRect(0, 0, cv.width, cv.height);
        data.forEach((v, i) => {
          const h = Math.max(2, (v / max) * cv.height);
          g.fillStyle = d.needMsgs && v >= d.needMsgs ? "#ff5fa2" : "#8f86a3";
          g.fillRect(i * w, cv.height - h, w - 2, h);
        });
        if (d.needMsgs) { g.fillStyle = "rgba(255,255,255,.55)"; g.fillRect(0, cv.height - (d.needMsgs / max) * cv.height, cv.width, 2); }
      },
      spike(type) {
        clearTimeout(flash); flash = null;
        api.say(`${TYPE_ICON[type] || "🔥"} Spike!`, "Saved in the extension");
        btn.classList.add("spike");
        flash = setTimeout(() => { flash = null; btn.classList.remove("spike"); }, 3000);
        if (settings.sound) beep();
      },
      remove() { clearTimeout(flash); box.remove(); }
    };
    return api;
  }
  function beep() {
    try {
      const ac = new AudioContext(), o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(ac.destination);
      o.start(); o.stop(ac.currentTime + 0.25); o.onended = () => ac.close();
    } catch (e) {}
  }

  // ---------- Twitch live ----------
  function startLive(info) {
    const box = makeBox();
    let lastId = null, stopped = false;
    box.say("Connecting to chat…");
    function beat() {
      const ok = send({ type: "heartbeat", channel: info.channel }, (res) => {
        if (stopped) return;
        if (!res) return box.say("Restarting…");
        if (res.ws !== "connected") box.say("Connecting to chat…");
        else box.numbers(res);
        if (lastId !== null && res.lastSpikeId && res.lastSpikeId !== lastId) box.spike(res.lastType);
        lastId = res.lastSpikeId || 0;
      });
      if (!ok) { clearInterval(timer); box.say("Extension updated", "Reload this page to go on"); }
    }
    const timer = setInterval(beat, 3000);
    beat();
    return () => { stopped = true; clearInterval(timer); box.remove(); };
  }

  // ---------- Kick and VODs ----------
  function startPage(info) {
    const box = makeBox();
    const started = Date.now();
    let counted = new WeakSet(), current = 0, seen = 0, cats = newCats(), history = [];
    let lastSpikeAt = 0, skip = 0, lastTick = Date.now(), acc = { sec: 0, msgs: 0, peak: 0 }, timer = null, windowSec = 0;
    const selector = () => SELECTORS.concat(settings.extraSelector || []).join(",");
    let sel = selector();
    box.say("Looking for chat…");

    function count(el) {
      let list;
      try { list = [...(el.matches(sel) ? [el] : []), ...el.querySelectorAll(sel)]; }
      catch (e) { sel = SELECTORS.join(","); return; } // the custom selector is not valid
      for (const m of list) {
        if (counted.has(m)) continue;
        // a match inside a counted message is the same message
        if (m.parentElement && m.parentElement.closest(sel)) continue;
        counted.add(m); current++; seen++;
        let text = m.textContent || "";
        m.querySelectorAll("img[alt]").forEach((i) => (text += " " + i.alt));
        classify(text, cats);
      }
    }
    const observer = new MutationObserver((muts) => {
      for (const m of muts) for (const node of m.addedNodes) if (node.nodeType === 1 && node.id !== "vs-chat-spike") count(node);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });

    const channel = () => {
      if (info.channel) return info.channel;
      const a = document.querySelector('a[data-a-target="user-channel-header-item"], .channel-info-content h1');
      return (a && a.textContent.trim().slice(0, 40)) || "twitch-vod";
    };
    const video = () => { const v = [...document.querySelectorAll("video")]; return v.find((x) => x.duration && !x.paused) || v[0] || null; };
    function position() {
      const v = info.vod && video();
      if (!v) return { kind: info.vod ? "vod" : "live", at: "", clipStart: "", link: location.origin + location.pathname };
      const at = v.currentTime - settings.bucketSec, start = Math.max(0, at - settings.leadSec);
      const link = location.origin + location.pathname + (info.platform === "twitch" ? `?t=${fmtTime(start)}` : "");
      return { kind: "vod", at: fmtTime(at), clipStart: fmtTime(start), link };
    }
    function flush() {
      if (!acc.sec) return;
      send({ type: "pageStats", platform: info.platform, channel: channel(), add: acc });
      acc = { sec: 0, msgs: 0, peak: 0 };
    }

    function tick() {
      const now = Date.now(), scale = Math.min(1, settings.bucketSec / Math.max(1, (now - lastTick) / 1000)); // slowed-down tab
      lastTick = now;
      const n = Math.round(current * scale), c = cats;
      current = 0; cats = newCats();
      if (skip > 0) { skip--; return; }
      const v = info.vod && video();
      if (v && v.paused) return box.say("Paused", "Play the video to go on");
      if (!seen) return box.say(now - started > 25e3 ? "No chat found" : "Looking for chat…", now - started > 25e3 ? "Open the chat on this page" : "");

      const r = judge(history, n, c, settings), perMin = Math.round(n * 60 / settings.bucketSec);
      const hit = r.hit && now - lastSpikeAt > settings.cooldownSec * 1000;
      history.push(n);
      if (history.length > 120) history.shift();
      acc.sec += settings.bucketSec; acc.msgs += n; acc.peak = Math.max(acc.peak, perMin);
      if (acc.sec >= 60) flush();
      const row = { channel: channel(), platform: info.platform, perMin, ratio: r.ratio, need: r.need, warming: history.length < WARMUP };
      send({ type: "pageLive", platform: info.platform, row });
      box.numbers({ ...row, history: history.slice(-34), needMsgs: r.needMsgs, warming: !r.ready });
      if (!hit) return;
      lastSpikeAt = now;
      const pos = position(), mt = momentType(c, n);
      box.spike(mt.type);
      send({ type: "pageSpike", entry: {
        id: `${now}-${row.channel}`, at: now, time: new Date(now).toISOString(), platform: info.platform, channel: row.channel,
        msgs: n, perMin, ratio: Math.round(r.ratio * 10) / 10, kind: pos.kind, streamTime: pos.at, clipStart: pos.clipStart,
        link: pos.link, title: document.title, type: mt.type, clipAsk: mt.clipAsk, trigger: r.trigger, source: "tab" } });
    }
    // jumping in a VOD loads many old messages at once: not a spike
    const onSeek = () => { current = 0; cats = newCats(); skip = 2; };
    const apply = () => {
      sel = selector(); box.show();
      if (windowSec === settings.bucketSec) return;
      windowSec = settings.bucketSec; clearInterval(timer); timer = setInterval(tick, windowSec * 1000);
    };
    apply();
    onSettings = apply;
    document.addEventListener("seeking", onSeek, true);
    window.addEventListener("pagehide", flush);
    return () => {
      flush(); onSettings = null; clearInterval(timer); observer.disconnect(); box.remove();
      document.removeEventListener("seeking", onSeek, true); window.removeEventListener("pagehide", flush);
    };
  }

  // ---------- start ----------
  let onSettings = null;
  function begin(saved) { settings = withDefaults(saved); route(); setInterval(route, 1000); }
  try {
    chrome.storage.local.get("settings", (r) => begin(r && r.settings));
    chrome.storage.onChanged.addListener((ch) => { if (ch.settings) { settings = withDefaults(ch.settings.newValue); if (onSettings) onSettings(); } });
  } catch (e) { begin(); }
})();
