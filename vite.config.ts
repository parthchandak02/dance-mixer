import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// Dev: /api and /v2/api go to the editor server. MIX_API points somewhere else.
const api = (globalThis as any).process?.env?.MIX_API || "http://127.0.0.1:8811";
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": api, "/v2/api": api, "/s/": api } },
});
