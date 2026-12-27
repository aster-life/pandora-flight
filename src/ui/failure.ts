/** 三種錯誤卡片：瀏覽器沒有 3D 能力、素材沒下載完、遊戲啟動或進行中出錯 */
export type Failure = 'webgl-error' | 'load-error' | 'crash-error';

/**
 * 停在說得清楚、可以重新載入的卡片，收起其他面板。先發生的原因最接近真相，後續錯誤不覆蓋它。
 * 「重新載入」按鈕的動作寫在 index.html，主程式沒載入成功時也按得動。
 */
export function showFailure(id: Failure): void {
  if (document.querySelector('.failure:not([hidden])')) return;
  for (const other of ['start-panel', 'hud', 'victory-panel', 'defeat-panel']) document.getElementById(other)!.hidden = true;
  const card = document.getElementById(id)!;
  card.hidden = false;
  card.querySelector('button')!.focus();
}
