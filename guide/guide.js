// 使い方ページの動く部分：無音カットの見本と、頼みかたのコピー
{
  // [長さ（秒）, 話しているか]
  const SEG = [[75, 0], [855, 1], [120, 0], [935, 1], [90, 0], [685, 1], [230, 0], [900, 1], [70, 0], [360, 1]];
  const track = document.getElementById('demoTrack'), len = document.getElementById('demoLen'), btn = document.getElementById('demoBtn');
  const time = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const wave = (n, k) => Array.from({ length: n }, (_, i) => `<i style="height:${20 + Math.abs(Math.sin(i * 1.9 + k) * Math.cos(i * 0.7 + k)) * 78}%"></i>`).join('');
  track.innerHTML = SEG.map(([s, talk], k) => `<div class="${talk ? 'talk' : 'quiet'}" style="--s:${s}">${talk ? `<p>${wave(Math.round(s / 32), k)}</p><p>${wave(Math.round(s / 32), k + 5)}</p>` : ''}</div>`).join('');
  btn.addEventListener('click', () => {
    const on = track.classList.toggle('cut');
    btn.setAttribute('aria-pressed', on);
    btn.textContent = on ? '元に戻す' : '無音をカットする';
    len.textContent = time(SEG.reduce((a, [s, talk]) => a + (on && !talk ? 0 : s), 0));
  });

  // アプリの「クライアント ID の作り方」などから #drive で来たら、たたんである説明を開く
  const openTarget = () => { const d = document.querySelector('details' + (location.hash || '#none')); if (d) { d.open = true; d.scrollIntoView(); } };
  addEventListener('hashchange', openTarget); openTarget();

  const copy = document.getElementById('copy');
  copy.addEventListener('click', async () => {
    const p = document.getElementById('prompt');
    try { await navigator.clipboard.writeText(p.textContent.trim()); copy.textContent = 'コピーしました'; }
    catch { getSelection().selectAllChildren(p); copy.textContent = '選択しました（Ctrl+C）'; }
    setTimeout(() => { copy.textContent = 'コピー'; }, 2500);
  });
}
