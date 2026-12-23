"use strict";

const APP_VERSION = "1.3";
const STORE_KEY = "flightlog.v1";
const PLANES_KEY = "flightlog.planes.v1";
const $ = (id) => document.getElementById(id);
$("appVersion").textContent = "v" + APP_VERSION;
let records = load();
let registry = loadPlanes();
let startedAt = 0;
let elapsedBefore = 0;
let rafId = 0;

function load() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function loadPlanes() {
  try {
    const data = JSON.parse(localStorage.getItem(PLANES_KEY) || "[]");
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify(records));
}

function savePlanes() {
  localStorage.setItem(PLANES_KEY, JSON.stringify(registry));
}

function planeLabel(p) {
  return `${p.version} / ${p.date}`;
}

function applyPlaneWeight() {
  const p = registry.find((r) => r.id === $("plane").value);
  if (p && p.weight) $("weight").value = p.weight;
}

// Newest manufacture date first, then by name.
function sortedRegistry() {
  return [...registry].sort((a, b) =>
    b.date.localeCompare(a.date) || a.version.localeCompare(b.version, "ja", { numeric: true }));
}

// ストップウォッチ表示用
function fmt(sec) {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, "0")}`;
}

// 記録用（秒未満は切り捨て）
function fmtRec(sec) {
  const t = Math.floor(sec);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---- stopwatch ----
function currentMs() {
  return elapsedBefore + (startedAt ? performance.now() - startedAt : 0);
}

let lastSpoken = 0;

function speak(text) {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "ja-JP";
    u.rate = parseFloat($("speakRate").value) || 1.7;
    synth.speak(u);
  } catch {}
}

// 60秒は「マックス」、11秒は英語読みを避けて「じゅういちびょう」と読み上げる
function spokenText(sec) {
  if (sec === 60) return "マックス";
  if (sec === 11) return "じゅういちびょう";
  return String(sec);
}

function tick() {
  const ms = currentMs();
  $("display").textContent = fmt(ms / 1000);
  const whole = Math.floor(ms / 1000);
  if (whole > lastSpoken) {
    lastSpoken = whole;
    const from = parseInt($("speakFrom").value, 10) || 0;
    if (from > 0 && whole >= from && whole <= 60 && !voiceSession) speak(spokenText(whole));
  }
  rafId = requestAnimationFrame(tick);
}

let countdownTimer = 0;
let audioCtx = null;

function beep(freq, ms, type = "sine", vol = 0.3, soft = false) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    const t0 = audioCtx.currentTime;
    const end = t0 + ms / 1000;
    if (soft) {
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(vol, t0 + 0.12);
      gain.gain.linearRampToValueAtTime(0.0001, end);
    } else {
      gain.gain.value = vol;
    }
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(end);
  } catch {}
}

function beginTiming() {
  const btn = $("startStop");
  startedAt = performance.now();
  lastSpoken = Math.floor(elapsedBefore / 1000);
  btn.textContent = "ストップ";
  btn.classList.add("running");
  tick();
}

function cancelCountdown() {
  clearInterval(countdownTimer);
  countdownTimer = 0;
}

function startCountdown(sec) {
  const btn = $("startStop");
  let left = sec;
  btn.textContent = "キャンセル";
  btn.classList.add("running");
  let first = true;
  const step = () => {
    if (left > 0) {
      $("display").textContent = String(left);
      // 最初の音は柔らかい中音域の音にして、以降のカウント音と区別する
      if (first) beep(392, 700, "sine", 0.35, true);
      else beep(880, 120);
      first = false;
      left--;
    } else {
      cancelCountdown();
      beep(1760, 400);
      beginTiming();
    }
  };
  step();
  countdownTimer = setInterval(step, 1000);
}

// ---- 音で開始 ----
// しきい値: min=最低音量(0-1), ratio=周囲ノイズに対する倍率
const SOUND_LEVELS = {
  max: { min: 0.02, ratio: 2 },
  higher: { min: 0.04, ratio: 3 },
  high: { min: 0.08, ratio: 4 },
  mid: { min: 0.15, ratio: 5 },
  low: { min: 0.3, ratio: 6 },
};
let listening = false;
let listenStream = null;
let listenTimer = 0;
let listenSource = null;

function stopListening() {
  listening = false;
  clearInterval(listenTimer);
  listenTimer = 0;
  try { listenSource && listenSource.disconnect(); } catch {}
  listenSource = null;
  if (listenStream) listenStream.getTracks().forEach((t) => t.stop());
  listenStream = null;
}

function resetStartButton() {
  const btn = $("startStop");
  btn.textContent = elapsedBefore ? "再開" : "スタート";
  btn.classList.remove("running");
  $("display").textContent = fmt(elapsedBefore / 1000);
}

async function startListening() {
  const btn = $("startStop");
  listening = true;
  btn.textContent = "キャンセル";
  btn.classList.add("running");
  $("display").textContent = "音待ち…";
  try {
    // ユーザー操作の中で AudioContext を作成・再開しておく
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    if (!listening) { stream.getTracks().forEach((t) => t.stop()); return; }
    listenStream = stream;
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    listenSource = audioCtx.createMediaStreamSource(stream);
    listenSource.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const { min, ratio } = SOUND_LEVELS[$("soundLevel").value] || SOUND_LEVELS.mid;
    const t0 = performance.now();
    let floor = 0;
    listenTimer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
      // 開始直後 0.5 秒は周囲ノイズの測定のみ行う
      if (performance.now() - t0 < 500) {
        floor = Math.max(floor, peak);
        return;
      }
      if (peak > Math.max(min, floor * ratio)) {
        stopListening();
        try { navigator.vibrate && navigator.vibrate(80); } catch {}
        beginTiming();
        return;
      }
      floor = floor * 0.95 + peak * 0.05;
    }, 15);
  } catch {
    stopListening();
    resetStartButton();
    alert("マイクを使用できませんでした。ブラウザのマイク許可を確認してください。");
  }
}

// ---- 登録した声で開始・終了 ----
const VOICE_KEY = "flightlog.voice.v1";
let voiceSession = null;
let voiceBusy = false;

function validTemplate(t) {
  return Array.isArray(t) && t.length >= 8 && t.length <= Voice.MAX_FRAMES &&
    t.every((f) => Array.isArray(f) && f.length === Voice.BANDS && f.every(Number.isFinite)) ? t : null;
}

function loadVoice() {
  try {
    const d = JSON.parse(localStorage.getItem(VOICE_KEY) || "{}");
    return { start: validTemplate(d.start), end: validTemplate(d.end) };
  } catch {
    return { start: null, end: null };
  }
}

let voiceTpl = loadVoice();

// 録音した声を再生できるよう 16kHz/16bit に縮小して保存する
const AUDIO_RATE = 16000;
const AUDIO_KEY = "flightlog.voiceaudio.v1";
let voiceAudio = loadVoiceAudio();

function loadVoiceAudio() {
  try {
    const d = JSON.parse(localStorage.getItem(AUDIO_KEY) || "{}");
    const ok = (a) => (a && typeof a.data === "string" && a.data.length < 400000 ? a.data : null);
    return { start: ok(d.start), end: ok(d.end) };
  } catch {
    return { start: null, end: null };
  }
}

function saveVoiceAudio() {
  try {
    localStorage.setItem(AUDIO_KEY, JSON.stringify({
      start: voiceAudio.start && { data: voiceAudio.start },
      end: voiceAudio.end && { data: voiceAudio.end },
    }));
  } catch {
    voiceAudio = { start: null, end: null };
  }
}

function encodePcm(samples, srcRate) {
  const ratio = srcRate / AUDIO_RATE;
  const n = Math.floor(samples.length / ratio);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += samples[j];
    out[i] = Math.max(-1, Math.min(1, s / (b - a))) * 32767;
  }
  const bytes = new Uint8Array(out.buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}

function playPcm(data) {
  try {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const pcm = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const buf = audioCtx.createBuffer(1, pcm.length, AUDIO_RATE);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32767;
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(audioCtx.destination);
    src.start();
  } catch {}
}

async function openMic(capture = false) {
  audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === "suspended") audioCtx.resume();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0;
  const source = audioCtx.createMediaStreamSource(stream);
  source.connect(analyser);
  const chunks = [];
  let proc = null;
  if (capture) {
    proc = audioCtx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    source.connect(proc);
    proc.connect(audioCtx.destination);
  }
  return {
    tracker: Voice.createTracker(analyser, audioCtx.sampleRate),
    sampleRate: audioCtx.sampleRate,
    pcm() {
      const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
      let o = 0;
      chunks.forEach((c) => { out.set(c, o); o += c.length; });
      return out;
    },
    close() {
      if (proc) { proc.onaudioprocess = null; try { proc.disconnect(); } catch {} }
      try { source.disconnect(); } catch {}
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}

function stopVoice() {
  if (!voiceSession) return;
  clearInterval(voiceSession.timer);
  if (voiceSession.mic) voiceSession.mic.close();
  voiceSession = null;
}

async function startVoiceListening() {
  if (!voiceTpl.start || !voiceTpl.end) {
    alert("設定タブで「開始の声」と「終了の声」を登録してください。");
    return;
  }
  if (voiceBusy) return;
  const btn = $("startStop");
  const session = { mic: null, timer: 0, runAt: 0 };
  voiceSession = session;
  btn.textContent = "キャンセル";
  btn.classList.add("running");
  $("display").textContent = "声待ち…";
  try {
    const mic = await openMic();
    if (voiceSession !== session) { mic.close(); return; }
    session.mic = mic;
  } catch {
    if (voiceSession === session) {
      stopVoice();
      resetStartButton();
    }
    alert("マイクを使用できませんでした。ブラウザのマイク許可を確認してください。");
    return;
  }
  let n = 0;
  session.timer = setInterval(() => {
    const tracker = session.mic.tracker;
    tracker.step();
    if (++n % 4) return;
    const thr = parseFloat($("voiceMatch").value) || 5;
    if (!startedAt) {
      // 最初の約1秒は周囲ノイズを測るだけ
      if (n < 40) return;
      if (tracker.score(voiceTpl.start) < thr) {
        tracker.clear();
        try { navigator.vibrate && navigator.vibrate(80); } catch {}
        session.runAt = performance.now();
        beginTiming();
      }
    } else if (performance.now() - session.runAt > 1500 && tracker.score(voiceTpl.end) < thr) {
      $("startStop").click();
    }
  }, Voice.FRAME_MS);
}

function renderVoiceRows() {
  document.querySelectorAll(".voiceRow").forEach((row) => {
    const t = voiceTpl[row.dataset.kind];
    row.querySelector(".vstatus").textContent = t ? `登録済み（${(t.length * Voice.FRAME_MS / 1000).toFixed(1)}秒）` : "未登録";
    row.querySelector(".vrec").disabled = false;
    row.querySelector(".vtest").disabled = !t;
    row.querySelector(".vplay").disabled = !voiceAudio[row.dataset.kind];
    row.querySelector(".vdel").disabled = !t;
  });
}

function setVoiceBusy(busy) {
  voiceBusy = busy;
  if (busy) document.querySelectorAll(".voiceRow button").forEach((b) => { b.disabled = true; });
  else renderVoiceRows();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function recordVoice(kind) {
  const msg = $("voiceMsg");
  setVoiceBusy(true);
  let mic;
  try {
    mic = await openMic(true);
  } catch {
    msg.textContent = "マイクを使用できませんでした。ブラウザのマイク許可を確認してください。";
    setVoiceBusy(false);
    return;
  }
  const total = Math.round(3000 / Voice.FRAME_MS);
  const frames = [];
  msg.textContent = "● 録音中… 今話してください（3秒）";
  while (frames.length < total) {
    frames.push(mic.tracker.step());
    await sleep(Voice.FRAME_MS);
  }
  mic.close();
  const res = Voice.trim(frames);
  if (!res) {
    msg.textContent = "うまく録音できませんでした。静かな場所で、もう少し大きめの声で短く話してください。";
  } else {
    voiceTpl[kind] = res.tpl;
    localStorage.setItem(VOICE_KEY, JSON.stringify(voiceTpl));
    // フレームの位置を録音全体に対する割合で音声サンプルに対応させる（前後0.1秒の余白つき）
    const pcm = mic.pcm();
    const margin = 0.1 * mic.sampleRate;
    const from = Math.max(0, Math.floor((res.first / frames.length) * pcm.length - margin));
    const to = Math.min(pcm.length, Math.ceil(((res.last + 1) / frames.length) * pcm.length + margin));
    voiceAudio[kind] = encodePcm(pcm.subarray(from, to), mic.sampleRate);
    saveVoiceAudio();
    msg.textContent = "登録しました。「再生」で録音を聞き、「テスト」で反応を確認してください。";
  }
  setVoiceBusy(false);
}

async function testVoice(kind) {
  const msg = $("voiceMsg");
  const tpl = voiceTpl[kind];
  if (!tpl) return;
  setVoiceBusy(true);
  let mic;
  try {
    mic = await openMic();
  } catch {
    msg.textContent = "マイクを使用できませんでした。ブラウザのマイク許可を確認してください。";
    setVoiceBusy(false);
    return;
  }
  const thr = parseFloat($("voiceMatch").value) || 5;
  const show = (d) => (Number.isFinite(d) ? d.toFixed(1) : "—");
  let best = Infinity;
  let hit = false;
  const frames = Math.round(8000 / Voice.FRAME_MS);
  for (let i = 1; i <= frames; i++) {
    mic.tracker.step();
    if (i % 4 === 0) {
      const d = mic.tracker.score(tpl);
      best = Math.min(best, d);
      hit = hit || d < thr;
      msg.textContent = `テスト中（8秒）: 登録した声を話してください。 現在 ${show(d)} / 最小 ${show(best)} / 基準 ${thr}${hit ? " ✓ 一致しました" : ""}`;
    }
    await sleep(Voice.FRAME_MS);
  }
  mic.close();
  msg.textContent = `テスト終了: 最小 ${show(best)} / 基準 ${thr} — ${hit ? "一致しました" : "一致しませんでした（「照合の厳しさ」を緩めるか、録音し直してください）"}`;
  setVoiceBusy(false);
}

$("voiceForm").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  const row = b && b.closest(".voiceRow");
  if (!row || voiceBusy) return;
  const kind = row.dataset.kind;
  if (listening || voiceSession || startedAt || countdownTimer) {
    $("voiceMsg").textContent = "計測中は操作できません。";
    return;
  }
  if (b.classList.contains("vrec")) recordVoice(kind);
  else if (b.classList.contains("vplay")) playPcm(voiceAudio[kind]);
  else if (b.classList.contains("vtest")) testVoice(kind);
  else if (b.classList.contains("vdel") && confirm("登録した声を削除しますか？")) {
    voiceTpl[kind] = null;
    voiceAudio[kind] = null;
    localStorage.setItem(VOICE_KEY, JSON.stringify(voiceTpl));
    saveVoiceAudio();
    renderVoiceRows();
  }
});

$("voiceMatch").value = localStorage.getItem("flightlog.voiceMatch") || "5";
$("voiceMatch").addEventListener("change", () => {
  localStorage.setItem("flightlog.voiceMatch", $("voiceMatch").value);
});
renderVoiceRows();

$("startMode").value = localStorage.getItem("flightlog.startMode") || "button";
$("soundLevel").value = localStorage.getItem("flightlog.soundLevel") || "mid";
function syncStartMode() {
  $("soundLevelLabel").hidden = $("startMode").value !== "sound";
  $("countdownLabel").hidden = $("startMode").value !== "button";
}
syncStartMode();
$("startMode").addEventListener("change", () => {
  localStorage.setItem("flightlog.startMode", $("startMode").value);
  syncStartMode();
});
$("soundLevel").addEventListener("change", () => {
  localStorage.setItem("flightlog.soundLevel", $("soundLevel").value);
});

$("countdown").value = localStorage.getItem("flightlog.countdown") || "3";
$("countdown").addEventListener("change", () => {
  localStorage.setItem("flightlog.countdown", $("countdown").value);
});

$("speakFrom").value = localStorage.getItem("flightlog.speakFrom") || "0";
$("speakFrom").addEventListener("change", () => {
  localStorage.setItem("flightlog.speakFrom", $("speakFrom").value);
});

$("speakRate").value = localStorage.getItem("flightlog.speakRate") || "1.7";
if (!$("speakRate").value) $("speakRate").value = "1.7";
$("speakRate").addEventListener("change", () => {
  localStorage.setItem("flightlog.speakRate", $("speakRate").value);
});

$("listLimit").value = localStorage.getItem("flightlog.listLimit") || "30";
$("listLimit").addEventListener("change", () => {
  localStorage.setItem("flightlog.listLimit", $("listLimit").value);
  renderList();
});

$("startStop").addEventListener("click", () => {
  const btn = $("startStop");
  if (!startedAt && !countdownTimer && window.speechSynthesis && $("speakFrom").value !== "0") {
    // モバイルでは操作時に一度発話しないと後から読み上げできないため
    try { window.speechSynthesis.speak(new SpeechSynthesisUtterance("")); } catch {}
  }
  if (listening) {
    stopListening();
    resetStartButton();
  } else if (voiceSession && !startedAt) {
    stopVoice();
    resetStartButton();
  } else if (countdownTimer) {
    cancelCountdown();
    resetStartButton();
  } else if (!startedAt) {
    if ($("startMode").value === "sound") {
      startListening();
      return;
    }
    if ($("startMode").value === "voice") {
      startVoiceListening();
      return;
    }
    const sec = parseInt($("countdown").value, 10) || 0;
    if (sec > 0) startCountdown(sec);
    else beginTiming();
  } else {
    stopVoice();
    elapsedBefore = currentMs();
    startedAt = 0;
    cancelAnimationFrame(rafId);
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    btn.textContent = "再開";
    btn.classList.remove("running");
    const sec = elapsedBefore / 1000;
    $("display").textContent = fmt(sec);
    $("seconds").value = Math.floor(sec);
  }
});

$("reset").addEventListener("click", () => {
  stopListening();
  stopVoice();
  cancelCountdown();
  cancelAnimationFrame(rafId);
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  startedAt = 0;
  elapsedBefore = 0;
  $("display").textContent = "0:00.00";
  $("startStop").textContent = "スタート";
  $("startStop").classList.remove("running");
  $("seconds").value = "";
});

// ---- form ----
const FIELDS = ["weight", "place", "weather", "wind"];
const lastInput = JSON.parse(localStorage.getItem("flightlog.last") || "{}");
FIELDS.forEach((f) => { if (lastInput[f] != null) $(f).value = lastInput[f]; });

$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  const seconds = Math.floor(parseFloat($("seconds").value));
  if (!(seconds > 0)) return;
  const planeId = $("plane").value;
  const reg = registry.find((p) => p.id === planeId);
  const rec = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    at: new Date().toISOString(),
    seconds,
    plane: reg ? planeLabel(reg) : "",
    weight: $("weight").value,
    place: $("place").value.trim(),
    weather: $("weather").value,
    wind: $("wind").value,
    memo: $("memo").value.trim(),
  };
  records.unshift(rec);
  save();
  const last = { planeId };
  FIELDS.forEach((f) => (last[f] = $(f).value));
  localStorage.setItem("flightlog.last", JSON.stringify(last));
  $("memo").value = "";
  $("reset").click();
  refresh();
  showTab("log");
});

// ---- tabs ----
function showTab(name) {
  document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + name));
}
document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

// ---- log ----
function planes() {
  return [...new Set(records.map((r) => r.plane).filter(Boolean))];
}

function renderPlaneSelect() {
  const sel = $("plane");
  const keep = sel.value || lastInput.planeId;
  const sorted = sortedRegistry();
  sel.innerHTML = sorted.length
    ? sorted.map((p) => `<option value="${esc(p.id)}">${esc(planeLabel(p))}</option>`).join("")
    : '<option value="">「機体」タブで登録してください</option>';
  if (sorted.some((p) => p.id === keep)) sel.value = keep;
}

function renderPlaneRegList() {
  $("planeRegList").innerHTML = sortedRegistry().map((p) => `<li>
    <span>${esc(planeLabel(p))}${p.weight ? ` / ${esc(p.weight)}g` : ""}</span>
    <button class="del" data-id="${esc(p.id)}" aria-label="削除">🗑</button>
  </li>`).join("");
}

$("pDate").value = new Date().toLocaleDateString("sv-SE");

$("planeForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const p = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    version: $("pVersion").value.trim(),
    date: $("pDate").value,
    weight: $("pWeight").value,
  };
  if (!p.version || !p.date) return;
  if (registry.some((r) => planeLabel(r) === planeLabel(p))) {
    alert("同じ機体がすでに登録されています。");
    return;
  }
  registry.push(p);
  savePlanes();
  $("pVersion").value = "";
  $("pWeight").value = "";
  refresh();
  $("plane").value = p.id;
  applyPlaneWeight();
});

$("plane").addEventListener("change", applyPlaneWeight);

$("planeRegList").addEventListener("click", (e) => {
  const b = e.target.closest(".del");
  if (!b || !confirm("この機体の登録を削除しますか？（過去の記録は残ります）")) return;
  registry = registry.filter((r) => r.id !== b.dataset.id);
  savePlanes();
  refresh();
});

function refresh() {
  const pl = planes();
  renderPlaneSelect();
  renderPlaneRegList();
  $("placeList").innerHTML = [...new Set(records.map((r) => r.place).filter(Boolean))]
    .map((p) => `<option value="${esc(p)}">`).join("");

  const sel = $("filterPlane");
  const cur = sel.value;
  sel.innerHTML = '<option value="">すべての機体</option>' +
    pl.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  sel.value = pl.includes(cur) ? cur : "";

  renderList();
  renderStats();
}

function renderList() {
  const f = $("filterPlane").value;
  const all = records.filter((r) => !f || r.plane === f);
  const best = Math.max(0, ...all.map((r) => Math.floor(r.seconds)));
  const limit = parseInt($("listLimit").value, 10) || 0;
  const rows = limit ? all.slice(0, limit) : all;
  $("empty").style.display = all.length ? "none" : "";
  $("list").innerHTML = rows.map((r) => {
    const d = new Date(r.at);
    const when = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const meta = [r.plane, r.weight && r.weight + "g", r.place, r.weather, r.wind && "風" + r.wind + "m/s"]
      .filter(Boolean).map(esc).join(" / ");
    return `<li>
      <span class="time ${Math.floor(r.seconds) === best ? "best" : ""}">${Math.floor(r.seconds) === best ? "★ " : ""}${fmtRec(r.seconds)}</span>
      <button class="del" data-id="${esc(r.id)}" aria-label="削除">🗑</button>
      <span class="meta">${when}${meta ? " — " + meta : ""}</span>
      ${r.memo ? `<span class="memo">${esc(r.memo)}</span>` : ""}
    </li>`;
  }).join("") + (rows.length < all.length
    ? `<li class="muted">${all.length}件中${rows.length}件を表示（設定タブで変更できます）</li>` : "");
}

$("filterPlane").addEventListener("change", renderList);
$("list").addEventListener("click", (e) => {
  const b = e.target.closest(".del");
  if (!b || !confirm("この記録を削除しますか？")) return;
  records = records.filter((r) => r.id !== b.dataset.id);
  save();
  refresh();
});

// ---- stats ----
function renderStats() {
  if (!records.length) {
    $("stats").innerHTML = '<p class="muted">記録がありません。</p>';
    return;
  }
  const groups = new Map();
  records.forEach((r) => {
    const k = r.plane || "(機体名なし)";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r.seconds);
  });
  const line = (name, v) => {
    const avg = v.reduce((a, b) => a + b, 0) / v.length;
    return `<tr><td>${esc(name)}</td><td>${v.length}</td><td>${fmtRec(Math.max(...v))}</td><td>${fmtRec(avg)}</td></tr>`;
  };
  const rows = [...groups].map(([name, v]) => line(name, v)).join("");
  const head = "<tr><th>機体</th><th>回数</th><th>最高</th><th>平均</th></tr>";
  $("stats").innerHTML = `<table>${head}${rows}</table>` +
    `<table>${head.replace("機体", "全体")}${line("すべて", records.map((r) => r.seconds))}</table>`;
}

$("clearRecords").addEventListener("click", () => {
  if (!records.length || !confirm("すべての記録を削除しますか？（機体の登録は残ります）")) return;
  records = [];
  save();
  refresh();
});

// ---- export / import ----
function download(name, type, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$("exportCsv").addEventListener("click", () => {
  const head = ["日時", "秒", "機体", "重さg", "場所", "天気", "風m/s", "メモ"];
  // Prefix cells a spreadsheet would interpret as formulas.
  const q = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lines = records.map((r) => [r.at, r.seconds, r.plane, r.weight, r.place, r.weather, r.wind, r.memo].map(q).join(","));
  download("flight-log.csv", "text/csv", "\ufeff" + [head.map(q).join(","), ...lines].join("\r\n"));
});

$("exportJson").addEventListener("click", () => {
  download("flight-log-backup.json", "application/json", JSON.stringify({ records, planes: registry }));
});

// Imported files are untrusted: keep only known fields, as bounded strings/numbers.
function str(v, max) {
  return typeof v === "string" || typeof v === "number" ? String(v).slice(0, max) : "";
}

function cleanRecord(r) {
  if (!r || typeof r !== "object") return null;
  const id = str(r.id, 40);
  const at = str(r.at, 40);
  if (!id || !at || Number.isNaN(Date.parse(at))) return null;
  if (typeof r.seconds !== "number" || !Number.isFinite(r.seconds) || r.seconds <= 0 || r.seconds > 86400) return null;
  return {
    id, at, seconds: r.seconds,
    plane: str(r.plane, 200), weight: str(r.weight, 20), place: str(r.place, 200),
    weather: str(r.weather, 20), wind: str(r.wind, 20), memo: str(r.memo, 2000),
  };
}

function cleanPlane(p) {
  if (!p || typeof p !== "object") return null;
  const id = str(p.id, 40);
  const version = str(p.version, 200);
  const date = str(p.date, 10);
  if (!id || !version || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return { id, version, date, weight: str(p.weight, 20) };
}

$("importJson").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const raw = JSON.parse(await file.text());
    // Older backups were a plain array of records.
    const data = Array.isArray(raw) ? raw : raw.records;
    const planeData = Array.isArray(raw) ? [] : raw.planes || [];
    if (!Array.isArray(data) || !Array.isArray(planeData)) throw new Error();
    const cleanRecords = data.map(cleanRecord);
    const cleanPlanes = planeData.map(cleanPlane);
    if (cleanRecords.includes(null) || cleanPlanes.includes(null)) throw new Error();
    if (!confirm(`記録${cleanRecords.length}件、機体${cleanPlanes.length}件を読み込みます。既存のデータとマージします。`)) return;
    const ids = new Set(records.map((r) => r.id));
    cleanRecords.forEach((r) => { if (!ids.has(r.id)) records.push(r); });
    records.sort((a, b) => (a.at < b.at ? 1 : -1));
    const pids = new Set(registry.map((p) => p.id));
    cleanPlanes.forEach((p) => { if (!pids.has(p.id)) registry.push(p); });
    save();
    savePlanes();
    refresh();
  } catch {
    alert("バックアップファイルを読み込めませんでした。");
  }
});

refresh();
applyPlaneWeight();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
