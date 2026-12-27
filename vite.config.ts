import { type AddressInfo, connect, createServer, type Server } from 'node:net';
import { defineConfig, type Plugin } from 'vite';

/**
 * 讓 localhost、127.0.0.1、[::1] 三種網址都打得開。
 * Vite 預設只監聽 localhost 解析到的那一個本機位址（常見是 IPv6 的 ::1），打 127.0.0.1 會被拒絕連線。
 * 這裡在另一個本機位址多開一個入口轉接過去；不用 host: true，免得同一個網路上的其他電腦也連得進來。
 */
function bothLoopbacks(): Plugin {
  const attach = (main: Server) => {
    let twin: Server | undefined;
    main.once('listening', () => {
      const { address, port } = main.address() as AddressInfo;
      const other = { '::1': '127.0.0.1', '127.0.0.1': '::1' }[address];
      if (!other) return;
      twin = createServer((visitor) => {
        const inner = connect(port, address);
        visitor.pipe(inner).pipe(visitor);
        visitor.on('error', () => inner.destroy());
        inner.on('error', () => visitor.destroy());
      });
      twin.on('error', (err) => console.warn(`另一個本機位址 ${other}:${port} 開不起來，請用 http://localhost:${port}/`, err.message));
      twin.listen(port, other);
    });
    main.on('close', () => twin?.close());
  };
  return {
    name: 'both-loopbacks',
    configureServer: ({ httpServer }) => void (httpServer && attach(httpServer)),
    configurePreviewServer: ({ httpServer }) => attach(httpServer),
  };
}

export default defineConfig({
  // 打包後的網址都用相對路徑，放在網域根目錄或 GitHub Pages 的子路徑都能開；開發模式會自動用 /
  base: './',
  plugins: [bothLoopbacks()],
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  build: {
    // 舊一點的 iPhone（iOS 15.4 起）看不懂 es2022 的部分語法，一併轉換
    target: ['es2022', 'safari15.4'],
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: (id) => (id.includes('node_modules/three') ? 'three' : undefined),
      },
    },
  },
});
