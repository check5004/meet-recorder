// 録画エンジン：画面・内部音声・マイクを取り込み、MediaRecorder でファイルに書く
import { cfg, isAudioOnly } from './settings.js';
import { log, dlog, now, fmtClock } from './util.js';
import { store, ensureDirPermission, chooseDir, subDir, makeSubDir, removeIfEmpty, placeName, FileSink, DownloadSink } from './storage.js';
import { baseFor, dirName } from './naming.js';
import { freeBase } from './library.js';

export const R = new EventTarget();
const emit = (name, detail) => R.dispatchEvent(new CustomEvent(name, { detail }));

const SOUND_DB = -50;

/** トラックの状態変化（ミュート・終了）をログに残す */
function watchTrack(track, name) {
  if (!track || track.__watched) return;
  track.__watched = true;
  const st = () => (S.rec ? `（録画 ${fmtClock(S.rec.recMs)}）` : '');
  track.addEventListener('mute', () => dlog(`${name}: ミュートになりました${st()}`));
  track.addEventListener('unmute', () => dlog(`${name}: ミュート解除${st()}`));
  track.addEventListener('ended', () => log(`${name}: トラックが終了しました${st()}`, S.rec ? 'warn' : 'info'));
}
const MOTION_SAMPLE_US = 1_000_000;

export const S = {
  display: null, videoTrack: null,
  sysTrack: null, sysFrom: '', sysHolder: null,
  micStream: null, micTrack: null,
  ac: null, mixDest: null, sysNode: null, micNode: null, sysAn: null, micAn: null, sysG: null, micG: null,
  crop: null, cropOn: false,
  rec: null,
  lvl: { sys: -Infinity, mic: -Infinity },
  lastSysSound: 0, lastMicSound: 0, sysEver: false, micEver: false, lastMotion: 0,
  warnings: [], warnKeys: new Set(), lastAlarm: 0,
  lastTick: now(),
};

// ---------------- 形式 ----------------
export function pickMime(kind) {
  const L = {
    video: {
      mp4: ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/mp4;codecs=avc1,opus', 'video/mp4'],
      webm: ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'],
    },
    audio: {
      mp4: ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4;codecs=opus', 'audio/mp4'],
      webm: ['audio/webm;codecs=opus', 'audio/webm'],
    },
  };
  const order = cfg.format === 'webm' ? ['webm', 'mp4'] : ['mp4', 'webm'];
  for (const f of order) for (const m of L[kind][f]) if (window.MediaRecorder?.isTypeSupported(m)) return m;
  return '';
}
export function extOf(mime) {
  if (mime.startsWith('video/mp4')) return 'mp4';
  if (mime.startsWith('audio/mp4')) return 'm4a';
  return 'webm';
}

// ---------------- 音声グラフ ----------------
export function ensureAC() {
  if (!S.ac) {
    S.ac = new AudioContext({ latencyHint: 'playback' });
    S.mixDest = S.ac.createMediaStreamDestination();
    S.sysG = S.ac.createGain(); S.sysG.gain.value = cfg.sysGain; S.sysG.connect(S.mixDest);
    S.micG = S.ac.createGain(); S.micG.gain.value = cfg.micGain; S.micG.connect(S.mixDest);
    S.sysAn = S.ac.createAnalyser(); S.sysAn.fftSize = 2048;
    S.micAn = S.ac.createAnalyser(); S.micAn.fftSize = 2048;
    // 「_相手」「_自分」の別ファイル用の出口。元のトラックを直接録ると、録画中に画面やマイクを
    // 切り替えたときにトラックが終わって別ファイルが止まるので、ここを通して途切れないようにする
    S.sysOut = S.ac.createMediaStreamDestination();
    S.micOut = S.ac.createMediaStreamDestination();
    dlog(`音声処理を開始: ${S.ac.sampleRate}Hz 状態=${S.ac.state}`);
    S.ac.addEventListener('statechange', () => log(`音声処理の状態: ${S.ac.state}${S.rec ? '（録画中）' : ''}`, S.ac.state === 'running' ? 'debug' : 'warn'));
  }
  if (S.ac.state === 'suspended') S.ac.resume().catch(() => {});
  return S.ac;
}
export function setGains() { if (S.sysG) S.sysG.gain.value = cfg.sysGain; if (S.micG) S.micG.gain.value = cfg.micGain; }
function attachAudio(kind, track) {
  ensureAC();
  const old = S[kind + 'Node'];
  if (old) { try { old.disconnect(); } catch {} }
  S[kind + 'Node'] = null;
  if (!track) return;
  const node = S.ac.createMediaStreamSource(new MediaStream([track]));
  node.connect(S[kind + 'An']); node.connect(S[kind + 'G']); node.connect(S[kind + 'Out']);
  S[kind + 'Node'] = node;
}
const fbuf = new Float32Array(2048);
function dbOf(an) {
  an.getFloatTimeDomainData(fbuf);
  let s = 0; for (let i = 0; i < fbuf.length; i++) s += fbuf[i] * fbuf[i];
  const rms = Math.sqrt(s / fbuf.length);
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}

const SYS_FROM = { holder: '画面全体のシステム音声', display: '選んだ画面/タブの音声', kept: '前に選んだ画面/タブの音声（続けて使います）' };
/** from: 'display'（今の映像と一緒に取った音）| 'holder'（音だけ別に取った）| 'kept'（映像を切り替えたあとも前の音を使い続ける） */
export function setSysTrack(track, from) {
  // 音だけを持っているストリーム（holder / kept）は、別の音に替えるときに止める
  if (S.sysHolder && !(track && S.sysHolder.getAudioTracks().includes(track))) {
    S.sysHolder.getTracks().forEach((t) => t.stop()); S.sysHolder = null;
  }
  S.sysTrack = track || null; S.sysFrom = track ? from : '';
  attachAudio('sys', S.sysTrack);
  if (track) {
    track.addEventListener('ended', () => { log('内部音声の取り込みが終了しました', S.rec ? 'warn' : 'info'); emit('change'); });
    watchTrack(track, '内部音声');
    log(`内部音声: ${SYS_FROM[from] || from}`);
  }
  S.lastSysSound = now(); S.sysEver = false;
  emit('change');
}

// ---------------- 映像ソース ----------------
export const surfaceName = (s) => ({ monitor: '画面全体', window: 'ウィンドウ', browser: 'タブ' }[s] || '不明');

/** surface: 'browser' | 'window' | 'monitor' — ピッカーで最初に開くタブ */
export async function pickDisplay(surface) {
  ensureAC();
  const opts = {
    video: { frameRate: { ideal: 30, max: 30 }, cursor: 'always', ...(surface ? { displaySurface: surface } : {}) },
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false, restrictOwnAudio: true },
    systemAudio: 'include', windowAudio: 'system', selfBrowserSurface: 'exclude', surfaceSwitching: 'include', monitorTypeSurfaces: 'include',
  };
  let stream;
  try { stream = await navigator.mediaDevices.getDisplayMedia(opts); }
  catch (e) { log('画面の選択を取り消しました: ' + e.name); return false; }
  const a = stream.getAudioTracks()[0];
  const old = S.display;
  S.display = stream;
  S.videoTrack = stream.getVideoTracks()[0];
  try { S.videoTrack.contentHint = 'detail'; } catch {}
  S.videoTrack.addEventListener('ended', onVideoEnded);
  watchTrack(S.videoTrack, '映像');
  if (old) {
    old.getVideoTracks().forEach((t) => t.stop());
    const oldA = old.getAudioTracks()[0];
    if (a || S.sysTrack !== oldA) oldA?.stop();
    // 録画中に「音なし」のウィンドウ等へ切り替えたときは、相手の声が消えないよう前の音を取り続ける
    else if (S.rec && oldA?.readyState === 'live') { S.sysHolder = new MediaStream([oldA]); S.sysFrom = 'kept'; log('内部音声: 新しい画面に音がないので、前の音を続けて使います'); }
    else { oldA?.stop(); if (S.sysFrom === 'display') setSysTrack(null, ''); }
  }
  if (a) setSysTrack(a, 'display');
  const st = S.videoTrack.getSettings();
  log(`映像: ${surfaceName(st.displaySurface)} ${st.width}x${st.height}「${S.videoTrack.label}」音声: ${a ? 'あり' : 'なし'}`);
  S.crop = null;
  S.cropOn = false;
  // 録画中なら、録画を止めずに映像の取り込み元だけを差し替える
  if (S.rec && !S.rec.audioOnly) switchRecordingSource();
  emit('change');
  return true;
}

/** 録画中の映像の取り込み元を、いま選ばれている S.videoTrack に差し替える（同じファイルに続けて書く） */
function switchRecordingSource() {
  const rec = S.rec;
  S.videoTrack.applyConstraints({ frameRate: { max: Math.max(cfg.fps, 5) } }).catch(() => {});
  rec.switches++;
  if (rec.video.setSource) {
    rec.video.setCrop(null);
    rec.video.setSource(S.videoTrack);
    log('録画を続けたまま、映像を切り替えました');
  } else {
    // 切り抜き処理が使えない環境：差し替えられないので、新しい映像で次のファイルに進む
    const oldVideo = rec.video;
    rec.video = buildVideoPipeline(S.videoTrack, rec.outW, rec.outH, cfg.fps, null);
    rotateSegment('映像の切り替え').then(() => oldVideo.stop());
    log('映像を切り替えたので、次のファイルに進みます');
  }
}
/** 録画中に範囲（切り抜き）を変える。crop=null で全体 */
export function setRecordingCrop() {
  const rec = S.rec;
  if (rec?.video?.setCrop) rec.video.setCrop(S.cropOn ? S.crop : null);
}
function onVideoEnded() {
  log('画面の取り込みが終了しました（共有停止）', S.rec ? 'warn' : 'info');
  if (S.rec && !S.rec.audioOnly) { log('録画を終了して保存します'); stopRecording('画面の共有が終了した'); }
  emit('change');
}
export function sourceInfo() {
  const vt = S.videoTrack;
  if (!vt) return null;
  const st = vt.getSettings();
  return { live: vt.readyState === 'live', surface: st.displaySurface, label: vt.label, width: st.width, height: st.height };
}

/** 内部音声だけ別に取る（画面全体 + システム音声） */
export async function pickSystemAudio() {
  ensureAC();
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'monitor', frameRate: { max: 1 }, width: { max: 320 }, height: { max: 240 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false, restrictOwnAudio: true },
      systemAudio: 'include', windowAudio: 'system', selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'include', surfaceSwitching: 'exclude',
    });
  } catch (e) { log('内部音声の取得を取り消しました: ' + e.name); return false; }
  const a = stream.getAudioTracks()[0];
  if (!a) {
    stream.getTracks().forEach((t) => t.stop());
    log('音声が付いていませんでした');
    return 'noaudio';
  }
  stream.getVideoTracks().forEach((t) => t.applyConstraints({ frameRate: 1, width: 320 }).catch(() => {}));
  if (S.sysHolder) S.sysHolder.getTracks().forEach((t) => t.stop());
  S.sysHolder = stream;
  setSysTrack(a, 'holder');
  return true;
}

// ---------------- マイク ----------------
export async function connectMic() {
  ensureAC();
  try {
    if (S.micStream) S.micStream.getTracks().forEach((t) => t.stop());
    S.micStream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: cfg.micId ? { exact: cfg.micId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (e) {
    log('マイクに接続できませんでした: ' + e.name + ' ' + e.message, 'warn');
    S.micError = e.name;
    S.micStream = null; S.micTrack = null; attachAudio('mic', null); emit('change');
    return false;
  }
  S.micError = '';
  S.micTrack = S.micStream.getAudioTracks()[0];
  S.micTrack.addEventListener('ended', () => { log('マイクが切断されました', S.rec ? 'warn' : 'info'); emit('change'); });
  watchTrack(S.micTrack, 'マイク');
  attachAudio('mic', S.micTrack);
  S.lastMicSound = now(); S.micEver = false;
  log('マイク: ' + (S.micTrack.label || '既定'));
  emit('change');
  return true;
}
export async function listMics() {
  try {
    return (await navigator.mediaDevices.enumerateDevices())
      .filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  } catch { return []; }
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => emit('devices'));

// ---------------- 映像の加工（切り抜き・縮小・fps・動き検出） ----------------
const even = (x) => Math.max(2, Math.round(x / 2) * 2);
/**
 * 録画ファイルの映像の大きさ。
 * 範囲指定なし：選んだものの形に関係なく、画質設定の横長 16:9（720p なら 1280×720）に固定する。
 *   録画中に縦長のウィンドウ → 横長の画面のように切り替えても、あとの映像が小さくならないように。
 *   縦長や小さいウィンドウは、この枠いっぱいに収めて左右（上下）に黒い余白を付ける。
 * 範囲指定あり：指定した範囲の形のまま（画質設定の大きさまで縮小）。
 */
export function outputSize(sw, sh, crop, resH) {
  if (!crop) {
    const short = resH || Math.max(1080, Math.min(Math.max(sw, sh * 16 / 9) * 9 / 16, 2160));
    return { w: even(short * 16 / 9), h: even(short) };
  }
  const cw = crop.w * sw, ch = crop.h * sh;
  const maxShort = resH || Infinity, maxLong = resH ? resH * 16 / 9 : Infinity;
  const s = Math.min(1, maxLong / Math.max(cw, ch), maxShort / Math.min(cw, ch));
  return { w: even(cw * s), h: even(ch * s) };
}
function buildVideoPipeline(srcTrack, outW, outH, fps, crop) {
  if (!('MediaStreamTrackProcessor' in window && 'MediaStreamTrackGenerator' in window)) {
    log('この環境では範囲の切り抜きが使えないため、全体を縮小して録画します', 'warn');
    const t = srcTrack.clone();
    try { t.contentHint = 'detail'; } catch {}
    t.applyConstraints({ width: { max: outW }, height: { max: outH }, frameRate: { max: fps } }).catch(() => {});
    return { track: t, stop: () => t.stop() };
  }
  // 出口（generator）は録画のあいだずっと同じ。入口（取り込み元）は録画中に差し替えられる
  const generator = new MediaStreamTrackGenerator({ kind: 'video' });
  const writer = generator.writable.getWriter();
  const canvas = new OffscreenCanvas(outW, outH);
  const ctx = canvas.getContext('2d', { alpha: false });
  // 縮小するときに文字がつぶれないよう、高品質の補間を使う（既定の low だと 2 倍以上の縮小で文字がにじむ）
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  const small = new OffscreenCanvas(32, 18);
  const sctx = small.getContext('2d', { willReadFrequently: true });
  let prev = null, lastOut = -Infinity, lastSample = -Infinity, stopped = false, cur = null;
  const minGap = 1e6 / fps * 0.9;

  async function handle(frame, src) {
    // 取り込み元を替えたとき、時刻が前より戻っていたら続きになるようずらす（録画の時刻は必ず進める）
    if (src.off === null) src.off = frame.timestamp < lastOut ? lastOut + minGap - frame.timestamp : 0;
    const t = frame.timestamp + src.off;
    if (t - lastOut < minGap) { frame.close(); return; }
    lastOut = t;
    const fw = frame.displayWidth, fh = frame.displayHeight;
    let sx = 0, sy = 0, sw = fw, sh = fh;
    if (crop) { sx = Math.round(crop.x * fw); sy = Math.round(crop.y * fh); sw = Math.max(2, Math.round(crop.w * fw)); sh = Math.max(2, Math.round(crop.h * fh)); }
    const s = Math.min(outW / sw, outH / sh), dw = sw * s, dh = sh * s;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(frame, sx, sy, sw, sh, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
    frame.close();
    const out = new VideoFrame(canvas, { timestamp: t });
    try { await writer.write(out); } catch { try { out.close(); } catch {} throw new Error('stopped'); }
    if (t - lastSample >= MOTION_SAMPLE_US) {
      lastSample = t;
      sctx.drawImage(canvas, 0, 0, 32, 18);
      const d = sctx.getImageData(0, 0, 32, 18).data;
      if (prev) {
        let diff = 0;
        for (let i = 0; i < d.length; i += 4) diff += Math.abs(d[i] - prev[i]) + Math.abs(d[i + 1] - prev[i + 1]) + Math.abs(d[i + 2] - prev[i + 2]);
        if (diff / (32 * 18 * 3) > 1.5) S.lastMotion = now();
      }
      prev = d;
    }
  }
  async function pump(track) {
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    const src = { reader, off: lastOut === -Infinity ? 0 : null };
    cur = src;
    for (;;) {
      let r;
      try { r = await reader.read(); } catch (e) { if (cur === src && !stopped) log('映像の読み取りエラー: ' + e.message, 'error'); break; }
      if (r.done) { if (cur === src && !stopped) log('映像の入力が途切れました（取り込み元が終了）', 'warn'); break; }
      if (cur !== src || stopped) { r.value.close(); break; }
      try { await handle(r.value, src); }
      catch (e) { try { r.value.close(); } catch {} if (stopped || e.message === 'stopped') break; log('映像処理エラー: ' + e.message, 'error'); }
    }
    reader.cancel().catch(() => {});
  }
  pump(srcTrack);
  // 「文字や細部を優先」とエンコーダーに伝える（動きより解像感を優先してビットレートを配分）
  try { generator.contentHint = 'detail'; } catch {}
  return {
    track: generator,
    setSource(track) { const old = cur; cur = null; old?.reader.cancel().catch(() => {}); pump(track); },
    setCrop(c) { crop = c; },
    stop: () => { stopped = true; cur?.reader.cancel().catch(() => {}); try { generator.stop(); } catch {} },
  };
}

// ---------------- 録画 ----------------
export async function startRecording({ title } = {}) {
  if (S.rec) return false;
  ensureAC();
  // 前回の保存先フォルダがあれば、ここで許可を取り直して使う（アプリを開き直すと許可が切れることがある）
  if (!store.dir && store.candidate) await chooseDir({ candidateOnly: true });
  // マイクの押し忘れ対策：つながっていなければ、録画の前にもう一度つなぐ
  if (cfg.useMic && S.micTrack?.readyState !== 'live') await connectMic();
  if (S.rec) return false;
  const audioOnly = isAudioOnly();
  if (!audioOnly && (!S.videoTrack || S.videoTrack.readyState !== 'live')) { log('録画するものが選ばれていません', 'warn'); return false; }
  if (cfg.useMic && !S.micTrack) await connectMic();
  const useDir = store.dir ? await ensureDirPermission() : false;
  if (store.dir && !useDir) log('保存先フォルダの許可がないため、ダウンロード保存にします', 'warn');
  // 保存先フォルダの中に、この録画のフォルダ（日時_会議名）を作って、そこに書く
  const startedDate = new Date();
  const name = String(title || cfg.prefix || '会議').trim();
  const base = await freeBase(baseFor(startedDate, name));
  const sub = useDir ? await makeSubDir(dirName(base)) : '';
  const dir = useDir ? await subDir(sub) : null;

  const vMime = audioOnly ? '' : pickMime('video');
  const aMime = pickMime('audio');
  let video = null, outW = 0, outH = 0;
  if (!audioOnly) {
    const st = S.videoTrack.getSettings();
    const crop = S.cropOn ? S.crop : null;
    ({ w: outW, h: outH } = outputSize(st.width, st.height, crop, cfg.resH));
    S.videoTrack.applyConstraints({ frameRate: { max: Math.max(cfg.fps, 5) } }).catch(() => {});
    video = buildVideoPipeline(S.videoTrack, outW, outH, cfg.fps, crop);
  }
  const t = now();
  S.rec = {
    base, title: name, title0: name, useDir, dir, sub, vMime, aMime, audioOnly, video, outW, outH,
    mixTrack: S.mixDest.stream.getAudioTracks()[0],
    seg: null, segNo: 0, recMs: 0, startedAt: t, startedDate, state: 'recording', out: [], stopping: false,
    switches: 0,
  };
  S.lastSysSound = S.lastMicSound = S.lastMotion = t; S.sysEver = S.micEver = false;
  log(`録画開始: ${audioOnly ? '音声のみ' : `${outW}x${outH} ${cfg.fps}fps ${cfg.vkbps}kbps`} 形式=${vMime || aMime} 保存=${useDir ? `フォルダ「${placeName(sub)}」` : 'ダウンロード'}${cfg.splitMin > 0 ? ` 分割=${cfg.splitMin}分` : ''}`);
  S.rec.seg = startSegment(S.rec);
  emit('change');
  return true;
}

function startSegment(rec) {
  rec.segNo++;
  const no = String(rec.segNo).padStart(2, '0');
  const seg = { no: rec.segNo, recMs: 0, recs: [] };
  const mk = (stream, mime, opts, suffix) => {
    const name = `${rec.base}_p${no}${suffix}.${extOf(mime)}`;
    const sink = rec.useDir ? new FileSink(rec.dir, name) : new DownloadSink(name, mime, false);
    let mr;
    try { mr = new MediaRecorder(stream, { mimeType: mime, ...opts }); }
    catch (e) { log(`録画を開始できません(${suffix || '本体'}): ${e.message}`, 'error'); return; }
    const label = `${suffix || '本体'} p${no}`;
    const done = new Promise((res) => mr.addEventListener('stop', res));
    const entry = { mr, sink, name, kind: suffix === '_相手' ? 'sys' : suffix === '_自分' ? 'mic' : 'main', part: rec.segNo, mime, lastData: 0 };
    mr.addEventListener('dataavailable', (e) => { if (e.data && e.data.size) { entry.lastData = now(); sink.write(e.data); } });
    mr.addEventListener('error', (e) => log(`録画エラー(${label}): ${e.error?.name || ''} ${e.error?.message || e}`, 'error'));
    mr.addEventListener('start', () => dlog(`MediaRecorder 開始(${label}) ${mr.mimeType} 映像${mr.videoBitsPerSecond || 0}bps 音声${mr.audioBitsPerSecond || 0}bps`));
    mr.addEventListener('stop', () => dlog(`MediaRecorder 停止(${label}) ${(sink.bytes / 1048576).toFixed(1)}MB`));
    for (const t of stream.getTracks()) t.addEventListener('ended', () => { if (mr.state !== 'inactive') log(`録画中の${t.kind === 'video' ? '映像' : '音声'}トラックが終了しました(${label})`, 'warn'); });
    mr.start(1000);
    if (rec.state !== 'recording') { try { mr.pause(); } catch {} }
    entry.done = done.then(() => sink.close());
    seg.recs.push(entry);
  };
  const ab = cfg.akbps * 1000;
  if (rec.audioOnly) mk(new MediaStream([rec.mixTrack]), rec.aMime, { audioBitsPerSecond: ab }, '');
  else mk(new MediaStream([rec.video.track, rec.mixTrack]), rec.vMime, { videoBitsPerSecond: cfg.vkbps * 1000, audioBitsPerSecond: ab, videoKeyFrameIntervalDuration: 5_000 }, '');
  if (cfg.separate) {
    const sepAb = Math.min(ab, 96_000);
    if (cfg.useSys && S.sysTrack?.readyState === 'live') mk(new MediaStream([S.sysOut.stream.getAudioTracks()[0]]), rec.aMime, { audioBitsPerSecond: sepAb }, '_相手');
    if (cfg.useMic && S.micTrack?.readyState === 'live') mk(new MediaStream([S.micOut.stream.getAudioTracks()[0]]), rec.aMime, { audioBitsPerSecond: sepAb }, '_自分');
  }
  log(`ファイル ${seg.no} 番目を開始`);
  return seg;
}
async function endSegment(seg, rec) {
  for (const r of seg.recs) { try { if (r.mr.state !== 'inactive') r.mr.stop(); } catch {} }
  await Promise.all(seg.recs.map((r) => r.done));
  for (const r of seg.recs) {
    if (!r.sink.bytes) { if (rec.useDir) await rec.dir.removeEntry(r.name).catch(() => {}); continue; } // 何も録れなかった空のファイル
    rec.out.push({ name: r.name, dir: rec.sub, kind: r.kind, part: r.part, size: r.sink.bytes, mime: r.mime.split(';')[0], blob: r.sink.blob || null });
  }
  log(`保存: ${seg.recs.map((r) => `${r.name}(${(r.sink.bytes / 1048576).toFixed(1)}MB${r.sink.err ? ' 書込エラーあり' : ''})`).join(', ')}`);
}
async function rotateSegment(reason) {
  const rec = S.rec; if (!rec || rec.rotating) return;
  rec.rotating = true;
  log(`次のファイルに進みます（${reason}）。経過 ${fmtClock(rec.recMs)}・ファイル${rec.seg?.no} は ${fmtClock(rec.seg?.recMs || 0)}`);
  const old = rec.seg;
  rec.seg = startSegment(rec); // 先に次を始めてから前を閉じる
  await endSegment(old, rec);
  rec.rotating = false;
  emit('change');
}
/** reason: 止めた理由（ログ用。ボタン・共有終了など） */
export async function stopRecording(reason = '不明') {
  const rec = S.rec; if (!rec || rec.stopping) return;
  rec.stopping = true;
  if (typeof reason !== 'string') reason = '不明';
  log(`録画停止の要求: ${reason}（経過 ${fmtClock(rec.recMs)}・実時間 ${fmtClock(now() - rec.startedAt)}・ファイル${rec.seg?.no}）`);
  // 原因が分からないときのために、どこから呼ばれたかも残す
  if (reason === '不明') dlog('停止の呼び出し元:\n' + (new Error().stack || ''));
  emit('change');
  while (rec.rotating) await new Promise((r) => setTimeout(r, 50));
  await endSegment(rec.seg, rec);
  if (!rec.out.length) await removeIfEmpty(rec.sub);
  rec.video?.stop();
  log(`録画終了（${Math.round(rec.recMs / 1000)} 秒・${rec.out.length} ファイル）`);
  S.rec = null;
  emit('change');
  emit('finished', rec);
}
export function setPaused(paused, reason = 'manual') {
  const rec = S.rec; if (!rec) return;
  const target = paused ? reason : 'recording';
  if (rec.state === target) return;
  rec.state = target;
  for (const r of rec.seg.recs) {
    try { if (paused && r.mr.state === 'recording') r.mr.pause(); else if (!paused && r.mr.state === 'paused') r.mr.resume(); } catch {}
  }
  log(paused ? (reason === 'idle' ? '無音のため自動一時停止' : '一時停止') : '録画再開');
  emit('change');
}
/**
 * 録画中に会議名を変える。今書いているフォルダとファイルの名前はそのままで、止めたときに「日時_新しい名前」に付け替える
 * （分割で次のファイルに進んでも同じ土台名で書き、一つの録画としてまとめる）
 */
export function setRecTitle(title) {
  const rec = S.rec; if (!rec) return;
  const t = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  rec.title = t || rec.title0;
}
export const togglePause = () => S.rec && setPaused(S.rec.state !== 'manual', 'manual');
export function segBytes() { return S.rec?.seg ? S.rec.seg.recs.reduce((a, r) => a + r.sink.bytes, 0) : 0; }

// ---------------- 警告 ----------------
function computeWarnings(t) {
  const W = [];
  const rec = S.rec;
  if (rec && !rec.audioOnly && S.videoTrack?.readyState === 'ended') W.push(['red', 'video-ended', '画面の取り込みが止まっています。']);
  if (cfg.useSys) {
    if (!S.sysTrack) W.push(['red', 'sys-none', '相手の声（内部音声）が取れていません。']);
    else if (S.sysTrack.readyState === 'ended') W.push(['red', 'sys-ended', '相手の声（内部音声）の取り込みが止まりました。']);
    else if (rec && t - S.lastSysSound > cfg.sysWarnSec * 1000)
      W.push(['yellow', 'sys-silent', `相手の声が ${Math.round((t - S.lastSysSound) / 1000)} 秒入っていません。` + (S.sysEver ? '' : '開始から一度も音がありません。') + '選んだタブ／画面と音声共有を確認してください。']);
  }
  if (cfg.useMic) {
    if (!S.micTrack) W.push(['red', 'mic-none', 'マイク（自分の声）が接続されていません。']);
    else if (S.micTrack.readyState === 'ended') W.push(['red', 'mic-ended', 'マイクが切断されました。']);
    else if (S.micTrack.muted) W.push(['red', 'mic-muted', 'マイクがデバイス側でミュート／停止されています。']);
    else if (rec && t - S.lastMicSound > cfg.micWarnSec * 1000)
      W.push(['yellow', 'mic-silent', `自分の声が ${Math.round((t - S.lastMicSound) / 1000)} 秒入っていません。` + (S.micEver ? '' : '開始から一度も音がありません。') + 'マイクの選択や Windows のミュートを確認してください。']);
  }
  if (S.ac && S.ac.state !== 'running') W.push(['red', 'ac', '音声処理が止まっています。画面を一度クリックしてください。']);
  return W;
}
function alarm(W, t) {
  if (!S.rec) { S.warnKeys = new Set(); return; }
  const keys = new Set(W.map((w) => w[1]));
  const fresh = W.filter((w) => !S.warnKeys.has(w[1]));
  const anyRed = W.some((w) => w[0] === 'red');
  if (W.length && (fresh.length || (anyRed && t - S.lastAlarm > 30_000))) {
    S.lastAlarm = t;
    if (cfg.beep) beep(anyRed ? 3 : 1);
    if (cfg.notify && fresh.length && 'Notification' in window && Notification.permission === 'granted') {
      try { new Notification('会議レコーダー：音声の警告', { body: fresh.map((w) => w[2]).join('\n'), tag: 'meetrec', renotify: true }); } catch {}
    }
    for (const w of fresh) log('警告: ' + w[2], w[0] === 'red' ? 'error' : 'warn');
  }
  for (const k of S.warnKeys) if (!keys.has(k)) dlog('警告が解消: ' + k);
  S.warnKeys = keys;
}
function beep(n) {
  if (!S.ac) return;
  for (let i = 0; i < n; i++) {
    const o = S.ac.createOscillator(), g = S.ac.createGain();
    o.frequency.value = 880; g.gain.value = 0.15;
    o.connect(g).connect(S.ac.destination);
    const t0 = S.ac.currentTime + i * 0.25; o.start(t0); o.stop(t0 + 0.15);
  }
}

// ---------------- 定期処理 ----------------
function tick() {
  const t = now();
  // 定期処理（200ms ごと）が長く止まっていたら記録する（PC のスリープ・ブラウザの省電力など）
  if (t - S.lastTick > 5000) log(`定期処理が ${((t - S.lastTick) / 1000).toFixed(1)} 秒止まっていました${S.rec ? '（録画中）' : ''}`, S.rec ? 'warn' : 'debug');
  const dt = Math.min(t - S.lastTick, 2000); S.lastTick = t;
  S.lvl.sys = (S.sysNode && S.sysTrack?.readyState === 'live') ? dbOf(S.sysAn) : -Infinity;
  S.lvl.mic = (S.micNode && S.micTrack?.readyState === 'live') ? dbOf(S.micAn) : -Infinity;
  if (S.lvl.sys > SOUND_DB) { S.lastSysSound = t; S.sysEver = true; }
  if (S.lvl.mic > SOUND_DB) { S.lastMicSound = t; S.micEver = true; }
  const rec = S.rec;
  if (rec && !rec.stopping) {
    if (rec.state === 'recording') { rec.recMs += dt; if (rec.seg) rec.seg.recMs += dt; }
    if (cfg.idleCut && rec.state !== 'manual') {
      const quiet = t - Math.max(cfg.useSys ? S.lastSysSound : 0, cfg.useMic ? S.lastMicSound : 0);
      const still = (rec.audioOnly || cfg.idleMode === 'audio') ? Infinity : t - S.lastMotion;
      const idle = quiet >= cfg.idleSec * 1000 && still >= cfg.idleSec * 1000;
      if (idle && rec.state === 'recording') setPaused(true, 'idle');
      else if (!idle && rec.state === 'idle') setPaused(false);
    } else if (rec.state === 'idle') setPaused(false);
    if (cfg.splitMin > 0 && rec.seg && rec.seg.recMs >= cfg.splitMin * 60_000 && !rec.rotating) rotateSegment(`${cfg.splitMin} 分ごとの分割`);
  }
  S.warnings = computeWarnings(t);
  alarm(S.warnings, t);
  emit('tick');
}
export function startTicker() {
  try {
    const src = 'let h=null;onmessage=e=>{clearInterval(h);h=setInterval(()=>postMessage(0),e.data)}';
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = tick; w.postMessage(200);
    dlog('定期処理: Worker のタイマーで動かします');
  } catch (e) { setInterval(tick, 200); log('定期処理: Worker が使えないため通常のタイマーで動かします（裏に回ると遅れます）: ' + e.message, 'warn'); }
}
