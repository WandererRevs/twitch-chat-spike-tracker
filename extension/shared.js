// Twitch Chat Spike Tracker for Clips — shared by the background worker, the page script and the popup
// Made by A.Gorevs · MIT License
const DEFAULTS = {
  bucketSec: 10, multiplier: 3, minMsgs: 8, cooldownSec: 45, leadSec: 25, sound: true, overlay: true, extraSelector: "",
  autoThreshold: true, clipAskMin: 5,
  phoneAlerts: false, ntfyTopic: "", teamMode: false, report: true, reportHour: 23,
  autoClip: false, twitchClientId: "", clipDuration: 60, maxClipsPerHour: 10,
  clipFunny: true, clipHype: true, clipShock: true, clipGeneral: true, clipAsk: true, clipMinRatio: 0,
  alwaysTrack: "", autoTop: false, topGame: "Grand Theft Auto VI", topN: 20, topLang: ""
};
const TYPE_ICON = { funny: "😂", hype: "🔥", shock: "😱", general: "💬" };
const TYPE_NAME = { funny: "funny", hype: "hype", shock: "shock", general: "buzz" };
const WARMUP = 6; // windows needed before the normal chat speed is known

// Saved settings on top of the defaults. Phone alerts got their own switch in 1.5: keep them on for people who used them.
function withDefaults(saved) {
  const s = { ...DEFAULTS, ...(saved || {}) };
  if (saved && saved.phoneAlerts === undefined && saved.ntfyTopic) s.phoneAlerts = true;
  return s;
}

// ---------------- chat text → moment type ----------------
const CATS = {
  funny: /\b(KEKW|KEKWait|LUL|LULW|OMEGALUL|ICANT|LMAO|LMFAO|pepeLaugh|EleGiggle|4Head|xdd|XDD|XD|xD|LOL|lol|lmao|haha+|HAHA+|kekw)\b|😂|🤣|💀|ахах|хаха|АХАХ|ХАХА/,
  hype: /\b(W+|Ws|POG|Pog|PogChamp|POGGERS|PogU|Poggers|LETS+ GO+|LETSGO+|lets+ go+|HYPE|GOAT|EZ|GG|peepoClap|Clap|BANGER)\b|🔥|🐐|💯/,
  shock: /\b(WTF|wtf|monkaS|monkaW|NO WAY|no way|NAH+|nah+|OMG|omg|Aware|WAJAJA|DansGame|BRUH|bruh)\b|D:|😱|😳|\?{3,}|ЧТО|что\?{2,}/,
  clip: /\bclip(ped|\s+it|\s+that|\s+this)?\b|\bCLIP\b|клип/i
};
// Russian chat slang (separate regexes: \b does not work with Cyrillic, so use Unicode letter lookarounds)
const RU = {
  funny: /(?<!\p{L})(ору+|лол|кек\p{L}*|пх[пах]*|ахах\p{L}*|хаха\p{L}*|хах|ржу|ржака|ржач|угар\p{L}*|смешно|кринж\p{L}*|аха{2,}|ору{2,})(?!\p{L})/iu,
  hype: /(?<!\p{L})(имба|го+|гг|вау|топ|база|легенда|красава|красавчик|сила|мощь|пушка|кайф|изи|изич|победа|тащит|затащил\p{L}*)(?!\p{L})/iu,
  shock: /(?<!\p{L})(ЧТО+|ЧЁ+|шок|капец|пипец|жесть|ахуеть|охуеть|офигеть|нифига|ого+|ебать|бля+|ужас|крипово|страшно)(?!\p{L})|что\?{2,}|чё\?{2,}/u,
  clip: /клип/i
};
const newCats = () => ({ funny: 0, hype: 0, shock: 0, clip: 0 });
function classify(text, c) {
  for (const k in CATS) if (CATS[k].test(text) || RU[k].test(text)) c[k]++;
}
function momentType(cats, n) {
  const best = ["funny", "hype", "shock"].sort((a, b) => cats[b] - cats[a])[0];
  const type = cats[best] >= Math.max(2, 0.12 * n) ? best : "general";
  return { type, clipAsk: cats.clip >= 3 };
}

// ---------------- spike threshold ----------------
const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
// Messages needed in one window for a spike, adapted to how busy and how jumpy this chat is
function spikeNeed(hist, cfg) {
  const base = median(hist);
  if (!cfg.autoThreshold) return { base, need: Math.max(cfg.minMsgs, base * cfg.multiplier) };
  const mad = median(hist.map((v) => Math.abs(v - base)));
  const sigma = Math.max(1.4826 * mad, Math.sqrt(Math.max(base, 1)));
  const strict = cfg.multiplier / 3; // 1 at the default setting, so the sensitivity also works for big chats
  const statNeed = base + 4 * strict * sigma;
  // small chats are noisy: never easier than the multiplier. Big chats: a smaller jump counts if it is clearly unusual
  const adaptive = base >= 30 ? Math.min(base * cfg.multiplier, Math.max(statNeed, base * Math.max(1.5, 1.8 * strict)))
                              : Math.max(base * cfg.multiplier, statNeed);
  return { base, need: Math.max(cfg.minMsgs, adaptive) };
}
// Judge one finished window against the ones before it
function judge(history, n, cats, cfg) {
  const ready = history.length >= WARMUP;
  const { base, need } = spikeNeed(history.slice(-30), cfg);
  const byRate = ready && n >= need;
  const byAsk = ready && cats.clip >= cfg.clipAskMin;
  return { ready, ratio: ready ? n / Math.max(base, 1) : 0, need: ready ? need / Math.max(base, 1) : 0, needMsgs: ready ? need : 0,
    hit: byRate || byAsk, trigger: byRate ? "chat" : "clip-ask" };
}
function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  return h ? `${h}h${m}m${x}s` : `${m}m${x}s`;
}
