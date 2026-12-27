import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const server = `http://127.0.0.1:${process.env.PORT || 3000}`;

export default defineConfig({
  root: "client",
  plugins: [react(), tailwindcss()],
  build: { outDir: "../dist/client", emptyOutDir: true },
  server: {
    // changeOrigin en false: el servidor ve el host del navegador y las
    // URI de OAuth salen bien también en desarrollo.
    proxy: Object.fromEntries(
      ["/api", "/blobs", "/oauth", "/login", "/logout"].map((path) => [
        path,
        { target: server, changeOrigin: false },
      ]),
    ),
  },
});
