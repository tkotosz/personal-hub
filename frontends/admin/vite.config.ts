import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `npm run dev` serves the app with hot reload; /graphql and /config.json are taken
// from the running platform so login and data work as in the real build.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/graphql': { target: 'https://admin.localhost', changeOrigin: true, secure: false },
      '/config.json': { target: 'https://admin.localhost', changeOrigin: true, secure: false },
    },
  },
});
