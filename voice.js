"use strict";

// 登録した声との照合。周波数帯ごとの音量の形（スペクトル）の時間変化をDTWで比較する。
const Voice = (() => {
  const BANDS = 16;
  const FRAME_MS = 25;
  const BUF_FRAMES = 240;
  const VOICE_DB = 10; // 周囲ノイズよりこのdB以上大きい音があるときだけ照合する
  const MIN_FRAMES = 8;
  const MAX_FRAMES = 120;

  function bandRanges(sampleRate, binCount) {
    const nyq = sampleRate / 2;
    const lo = 150;
    const hi = Math.min(5000, nyq * 0.95);
    const ranges = [];
    for (let b = 0; b < BANDS; b++) {
      const f0 = lo * Math.pow(hi / lo, b / BANDS);
      const f1 = lo * Math.pow(hi / lo, (b + 1) / BANDS);
      const i0 = Math.min(binCount - 1, Math.floor((f0 / nyq) * binCount));
      const i1 = Math.min(binCount, Math.max(i0 + 1, Math.ceil((f1 / nyq) * binCount)));
      ranges.push([i0, i1]);
    }
    return ranges;
  }

  function frameDist(a, b) {
    let s = 0;
    for (let k = 0; k < BANDS; k++) {
      const d = a[k] - b[k];
      s += d * d;
    }
    return Math.sqrt(s / BANDS);
  }

  // テンプレートの終端が window の末尾付近に来るような最良の対応を探す（開始位置は自由）
  function dtw(tpl, win, endSlack = 4) {
    const n = tpl.length;
    const m = win.length;
    let prev = new Float64Array(m);
    let cur = new Float64Array(m);
    for (let j = 0; j < m; j++) prev[j] = frameDist(tpl[0], win[j]);
    for (let i = 1; i < n; i++) {
      cur[0] = prev[0] + frameDist(tpl[i], win[0]);
      for (let j = 1; j < m; j++) {
        cur[j] = frameDist(tpl[i], win[j]) + Math.min(prev[j], prev[j - 1], cur[j - 1]);
      }
      [prev, cur] = [cur, prev];
    }
    let best = Infinity;
    for (let k = 0; k < endSlack && m - 1 - k >= 0; k++) best = Math.min(best, prev[m - 1 - k]);
    return best / n;
  }

  // 録音した全フレームから声の部分だけを切り出す。失敗時は null
  function trim(frames) {
    if (frames.length < MIN_FRAMES) return null;
    const e = frames.map((f) => f.e);
    const sorted = [...e].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.15)];
    const peak = sorted[sorted.length - 1];
    if (peak - floor < 15) return null;
    const thr = floor + (peak - floor) * 0.3;
    let first = e.findIndex((v) => v > thr);
    let last = e.length - 1;
    while (last > first && e[last] <= thr) last--;
    first = Math.max(0, first - 2);
    last = Math.min(e.length - 1, last + 2);
    const tpl = frames.slice(first, last + 1).map((f) => f.vec.map((v) => Math.round(v * 10) / 10));
    return tpl.length >= MIN_FRAMES && tpl.length <= MAX_FRAMES ? { tpl, first, last } : null;
  }

  function createTracker(analyser, sampleRate) {
    const bins = new Float32Array(analyser.frequencyBinCount);
    const ranges = bandRanges(sampleRate, analyser.frequencyBinCount);
    const buf = [];
    let floor = null;

    function step() {
      analyser.getFloatFrequencyData(bins);
      const vec = new Array(BANDS);
      let sum = 0;
      for (let b = 0; b < BANDS; b++) {
        const [i0, i1] = ranges[b];
        let p = 0;
        for (let i = i0; i < i1; i++) p += Math.pow(10, Math.max(bins[i], -140) / 10);
        vec[b] = 10 * Math.log10(p / (i1 - i0) + 1e-14);
        sum += vec[b];
      }
      const e = sum / BANDS;
      for (let b = 0; b < BANDS; b++) vec[b] -= e;
      if (floor === null || e < floor) floor = e;
      else floor += (e - floor) * 0.002;
      const frame = { vec, e };
      buf.push(frame);
      if (buf.length > BUF_FRAMES) buf.shift();
      return frame;
    }

    // 直近の音声とテンプレートの距離（小さいほど似ている）。無音なら Infinity
    function score(tpl) {
      const n = tpl.length;
      const m = Math.min(buf.length, Math.ceil(n * 1.5) + 4);
      if (m < n * 0.6) return Infinity;
      const win = buf.slice(-m);
      let peak = -Infinity;
      for (const f of win) peak = Math.max(peak, f.e);
      if (floor === null || peak < floor + VOICE_DB) return Infinity;
      return dtw(tpl, win.map((f) => f.vec));
    }

    return { step, score, clear: () => { buf.length = 0; } };
  }

  return { BANDS, FRAME_MS, MAX_FRAMES, createTracker, trim, dtw };
})();

if (typeof module !== "undefined") module.exports = Voice;
