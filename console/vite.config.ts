import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { apiPlugin } from './server/api'

// Operator console. Binds loopback only: the dev middleware below can edit source
// files and spawn processes, so it must never be reachable from the network.
// apiPlugin() adds the Slice 2 write endpoints (/api/export, /api/adopt) as dev
// middleware — no separate server/port.
// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), apiPlugin()],
  server: { host: "127.0.0.1", port: 5189, strictPort: true },
})
