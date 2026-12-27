/** 秒數 → m:ss.s（先四捨五入到 0.1 秒再拆分，避免出現 0:60.0） */
export function formatTime(seconds: number): string {
  const tenths = Math.round(Math.max(0, seconds) * 10);
  const m = Math.floor(tenths / 600);
  const rest = (tenths - m * 600) / 10;
  return `${m}:${rest.toFixed(1).padStart(4, '0')}`;
}

/** 積分加上千分位：12500 → 12,500 */
export function formatScore(points: number): string {
  return String(Math.round(points)).replace(/\B(?=(\d{3})+$)/g, ',');
}
