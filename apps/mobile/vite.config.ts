import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const env = loadEnv(mode, root, "");
  const mobilePort = Number(env.MOBILE_PORT ?? 5173);
  const serverPort = Number(env.PORT ?? 3000);

  return {
  plugins: [react()],
  server: {
    host: env.MOBILE_HOST || true,
    port: mobilePort,
    strictPort: true,
    proxy: {
      "/api": `http://127.0.0.1:${serverPort}`,
      "/socket.io": { target: `http://127.0.0.1:${serverPort}`, ws: true },
    },
  },
  };
});
