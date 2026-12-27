import { type BufferGeometry, type Mesh, type MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, type Texture, TextureLoader } from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { assetUrl } from '../assetUrl';

/** 開場前必須載好的 3D 素材（public/assets）。音檔另由 audio/samples.ts 在背景載入。 */
export const TEXTURE_FILES = { islandRock: 'island-rock.webp' } as const;
export const MODEL_FILES = { ikran: 'ikran.glb', gunship: 'boss-gunship.glb' } as const;

/** 匯入模型的幾何（原始座標）與貼圖；轉成遊戲座標由 importedModels.ts 負責 */
export interface ImportedModel {
  /** 來源檔名，掛在場景物件上供實測確認用的是匯入模型 */
  file: string;
  geometry: BufferGeometry;
  map: Texture;
}

export interface GameAssets {
  islandRock: Texture;
  ikran: ImportedModel;
  gunship: ImportedModel;
}

async function loadModel(loader: GLTFLoader, file: string, anisotropy: number): Promise<ImportedModel> {
  const gltf = await loader.loadAsync(assetUrl(`models/${file}`));
  gltf.scene.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  gltf.scene.traverse((o) => {
    if ((o as Mesh).isMesh) meshes.push(o as Mesh);
  });
  const map = (meshes[0]?.material as MeshStandardMaterial | undefined)?.map;
  if (meshes.length !== 1 || !map) throw new Error(`模型 ${file} 的內容不符預期：需要一個帶貼圖的網格`);
  map.anisotropy = anisotropy;
  return { file, geometry: meshes[0].geometry.applyMatrix4(meshes[0].matrixWorld), map };
}

/** 載入全部 3D 素材；任何一個失敗就整個 reject，由畫面明確告知，不會悄悄改用替代外觀。 */
export async function loadGameAssets(maxAnisotropy: number): Promise<GameAssets> {
  const anisotropy = Math.min(8, maxAnisotropy);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const [islandRock, ikran, gunship] = await Promise.all([
    new TextureLoader().loadAsync(assetUrl(`textures/${TEXTURE_FILES.islandRock}`)),
    loadModel(loader, MODEL_FILES.ikran, anisotropy),
    loadModel(loader, MODEL_FILES.gunship, anisotropy),
  ]);
  islandRock.colorSpace = SRGBColorSpace;
  islandRock.wrapS = RepeatWrapping;
  islandRock.wrapT = RepeatWrapping;
  islandRock.anisotropy = anisotropy;
  return { islandRock, ikran, gunship };
}
