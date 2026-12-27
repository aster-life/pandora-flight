/** 素材網址：跟著網頁所在的資料夾走，放在網域根目錄或子路徑（例如 GitHub Pages 的 /pandora-flight/）都找得到 */
export const assetUrl = (path: string): string => `${import.meta.env.BASE_URL}assets/${path}`;
