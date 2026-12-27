import { HalfFloatType, type Object3D, type PerspectiveCamera, type Scene, Vector2, type WebGLRenderer, WebGLRenderTarget } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { WeatherLook } from '../game/weather';

export interface PostFx {
  /** full＝完整後製；direct＝由繪圖器直接輸出，沒有柔光（省電流暢，或後製在這台裝置上跑不起來） */
  readonly mode: 'full' | 'direct';
  /** 開關柔光；之前確定跑不起來的裝置，開了也維持直接輸出 */
  setGlow(on: boolean): void;
  /** 依天候調整柔光 */
  apply(look: WeatherLook): void;
  setSize(width: number, height: number, pixelRatio: number): void;
  render(): void;
  /** 開戰前先把整個場景（含還沒登場的敵機與特效）畫一次：著色器、貼圖與模型都送進顯示卡，第一次入鏡才不會頓一下 */
  warmUp(): void;
}

/**
 * 畫面輸出順序：場景（線性、亮度可以超過 1）→ 選擇性柔光 → 只做一次的色調映射與 sRGB 轉換。
 * 柔光只收門檻以上的光源；天空在自己的著色器裡壓在門檻下，介面是獨立的 HTML，都不會被暈開。
 */
function createPipeline(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera) {
  // 少了這項支援，半浮點畫布建得起來卻畫不上去：不會拋錯，只會整片黑
  if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) throw new Error('不支援半浮點畫布');
  const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  const bloom = new UnrealBloomPass(new Vector2(1, 1), 0, 0, 1);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bloom);
  const output = new OutputPass();
  composer.addPass(output);
  return {
    composer,
    bloom,
    dispose() {
      for (const part of [bloom, output, composer]) part.dispose();
    },
  };
}

export function createPostFx(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, glow: boolean): PostFx {
  // 一幀有好幾次繪製：由這裡自己歸零，繪製次數才會是整幀的總和
  renderer.info.autoReset = false;
  let pipeline: ReturnType<typeof createPipeline> | null = null;
  let wanted = glow;
  let unusable = false;
  let size: [number, number, number] = [1, 1, 1];

  /** 收掉後製，把繪圖器還原成直接輸出到畫面的狀態 */
  const goDirect = () => {
    pipeline?.dispose();
    pipeline = null;
    renderer.setRenderTarget(null);
    renderer.autoClear = true;
  };
  const fallBack = (reason: unknown) => {
    console.warn('柔光後製無法使用，改用直接繪製', reason);
    unusable = true;
    goDirect();
  };
  const fit = () => {
    const [width, height, pixelRatio] = size;
    pipeline?.composer.setPixelRatio(pixelRatio);
    pipeline?.composer.setSize(width, height);
  };
  const setGlow = (on: boolean) => {
    wanted = on;
    if (!on) return goDirect();
    // 顯示卡中斷的期間什麼都建不起來，等恢復再說
    if (pipeline || unusable || renderer.getContext().isContextLost()) return;
    try {
      pipeline = createPipeline(renderer, scene, camera);
      fit();
    } catch (err) {
      fallBack(err);
    }
  };
  setGlow(glow);

  const render = () => {
    renderer.info.reset();
    if (pipeline) {
      try {
        return pipeline.composer.render(0);
      } catch (err) {
        fallBack(err);
      }
    }
    renderer.render(scene, camera);
  };

  /** 著色器編譯失敗與畫布不完整都不會拋出例外，只會畫不出來，所以第一次繪製後主動檢查 */
  const renderChecked = () => {
    if (!pipeline) return render();
    const gl = renderer.getContext();
    let fault = '';
    // 先清掉之前留下的錯誤碼（例如顯示卡中斷又恢復），只看這一次繪製有沒有出錯
    for (let i = 0; i < 16 && gl.getError() !== gl.NO_ERROR; i++);
    renderer.debug.onShaderError = (_gl, program) => (fault ||= `著色器編譯失敗：${gl.getProgramInfoLog(program)}`);
    render();
    renderer.debug.onShaderError = null;
    const code = gl.getError();
    if (code !== gl.NO_ERROR && !gl.isContextLost()) fault ||= `繪圖錯誤 ${code}`;
    if (!fault || !pipeline) return;
    fallBack(fault);
    render();
  };

  const fx: PostFx = {
    get mode() {
      return pipeline ? 'full' : 'direct';
    },
    setGlow,
    apply(look) {
      if (!pipeline) return;
      pipeline.bloom.strength = look.bloomPower;
      pipeline.bloom.radius = look.bloomSpread;
      pipeline.bloom.threshold = look.bloomFloor;
    },
    setSize(width, height, pixelRatio) {
      size = [width, height, pixelRatio];
      fit();
    },
    render,
    warmUp() {
      const hidden: Object3D[] = [];
      const culled: Object3D[] = [];
      scene.traverse((o) => {
        if (!o.visible) hidden.push(o);
        if (o.frustumCulled) culled.push(o);
        o.visible = true;
        o.frustumCulled = false;
      });
      renderChecked();
      for (const o of hidden) o.visible = false;
      for (const o of culled) o.frustumCulled = true;
    },
  };
  // 恢復後是全新的繪圖環境：中斷期間想開而沒開成的，或之前判定跑不起來的，都重新試一次
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    if (!wanted || pipeline) return;
    unusable = false;
    setGlow(true);
    fx.warmUp();
  });
  return fx;
}
