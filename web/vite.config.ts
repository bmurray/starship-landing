import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev: the Go server (make dev, :31280) proxies here (:31281).
export default defineConfig({
  plugins: [react()],
  server: { port: 31281, host: true, strictPort: true },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
