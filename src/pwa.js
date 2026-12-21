// PWA：インストール・オフライン・更新
import { log, toast } from './util.js';
import { S } from './recorder.js';
import { APP_VERSION, swVersionLabel, takeSeenVersion } from './version.js';

export const pwa = new (class extends EventTarget {
  installEvt = null; reg = null; updateReady = false; nextVersion = '';
  get canInstall() { return !!this.installEvt; }
  get installed() { return matchMedia('(display-mode: standalone)').matches; }
  async install() {
    if (!this.installEvt) return;
    this.installEvt.prompt();
    try { await this.installEvt.userChoice; } catch {}
    this.installEvt = null; this.dispatchEvent(new Event('change'));
  }
  applyUpdate() {
    if (S.rec) { toast('録画中は更新できません。録画を止めてから押してください。', 'error'); return; }
    if (this.reg?.waiting) this.reg.waiting.postMessage('skipWaiting'); else location.reload();
  }
})();

// 待機中の Service Worker に版を聞く（答えがなければ空）
function askVersion(sw) {
  if (!sw) return Promise.resolve('');
  return new Promise((res) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => res(''), 2000);
    ch.port1.onmessage = (e) => { clearTimeout(t); res(e.data); };
    sw.postMessage('version', [ch.port2]);
  });
}

/** 更新したあとの最初の起動で「〇〇 に更新しました」と知らせる */
export function announceUpdate() {
  const prev = takeSeenVersion();
  if (!prev || prev === APP_VERSION) return;
  log(`バージョン ${prev} → ${APP_VERSION} に更新しました`);
  toast(`バージョン ${APP_VERSION} に更新しました。更新内容は「設定」→「アプリ」で見られます`, 'ok', 8000);
}

export function initPWA() {
  announceUpdate();
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pwa.installEvt = e; pwa.dispatchEvent(new Event('change')); });
  window.addEventListener('appinstalled', () => { pwa.installEvt = null; pwa.dispatchEvent(new Event('change')); toast('アプリとしてインストールしました', 'ok'); });
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloading && !S.rec) { reloading = true; location.reload(); } });
  const ready = async () => {
    const v = swVersionLabel(await askVersion(pwa.reg?.waiting));
    pwa.nextVersion = v && v !== APP_VERSION ? v : '';
    pwa.updateReady = true; pwa.dispatchEvent(new Event('change'));
    toast(`新しいバージョン${pwa.nextVersion ? ' ' + pwa.nextVersion + ' ' : ''}があります（いまは ${APP_VERSION}）。「設定」→「アプリ」から更新できます`, 'info', 8000);
    log(`新しいバージョンがあります: ${pwa.nextVersion || '?'}（いま ${APP_VERSION}）`);
  };
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    pwa.reg = reg;
    if (reg.waiting && navigator.serviceWorker.controller) ready();
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) ready(); });
    });
    setInterval(() => { if (navigator.onLine) reg.update().catch(() => {}); }, 60 * 60 * 1000);
  }).catch((e) => log('オフライン用の準備に失敗しました: ' + e.message));
}
