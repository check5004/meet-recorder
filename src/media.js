// mediabunny を使った読み込みの小物
import { Input, ALL_FORMATS, BlobSource, CanvasSink } from 'mediabunny';

export function openInput(blob) {
  return new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
}

/** ファイルの長さ（秒） */
export async function mediaDuration(blob) {
  const input = openInput(blob);
  try {
    const d = await input.getDurationFromMetadata().catch(() => null);
    if (d && isFinite(d) && d > 0) return d;
    return await input.computeDuration();
  } finally { input.dispose?.(); }
}

/** サムネイル（JPEG Blob） */
export async function thumbnailOf(blob, at = 3, width = 320) {
  const input = openInput(blob);
  try {
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) return null;
    const dur = await input.computeDuration([vt]).catch(() => 0);
    const t = Math.min(at, Math.max(0, dur / 2));
    const dw = await vt.getDisplayWidth(), dh = await vt.getDisplayHeight();
    const h = Math.round(width * dh / dw / 2) * 2 || 180;
    const sink = new CanvasSink(vt, { width, height: h, fit: 'contain', poolSize: 1 });
    const wc = await sink.getCanvas(t) || await sink.getCanvas(0);
    if (!wc) return null;
    const c = wc.canvas;
    if (c.convertToBlob) return await c.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
    return await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.75));
  } catch { return null; }
  finally { input.dispose?.(); }
}
