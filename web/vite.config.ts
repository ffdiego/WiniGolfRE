import { defineConfig } from 'vite';

// The C# server (dotnet run --project simulator/src/Winigolf.Server) serves the built page.
const server = process.env.WINIGOLF_SERVER ?? 'http://127.0.0.1:8080';

export default defineConfig({
  build: { outDir: '../simulator/src/Winigolf.Server/wwwroot', emptyOutDir: true, chunkSizeWarningLimit: 700 },
  // The sounds come from ../simulator/assets/audio.
  server: { host: true, fs: { allow: ['.', '../simulator/assets'] }, proxy: { '/ws': { target: server, ws: true }, '/courses.json': server } },
});
