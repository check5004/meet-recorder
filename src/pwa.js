// PWA：インストール・オフライン・更新
import { log, toast } from './util.js';
import { S } from './recorder.js';

export const pwa = new (class extends EventTarget {
  installEvt = null; reg = null; updateReady = false;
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

export function initPWA() {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pwa.installEvt = e; pwa.dispatchEvent(new Event('change')); });
  window.addEventListener('appinstalled', () => { pwa.installEvt = null; pwa.dispatchEvent(new Event('change')); toast('アプリとしてインストールしました', 'ok'); });
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloading && !S.rec) { reloading = true; location.reload(); } });
  const ready = () => {
    pwa.updateReady = true; pwa.dispatchEvent(new Event('change'));
    toast('新しいバージョンがあります。「設定」→「アプリ」から更新できます', 'info', 8000);
    log('新しいバージョンがあります');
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
