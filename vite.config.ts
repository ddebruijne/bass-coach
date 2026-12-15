/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { alphaTab } from '@coderline/alphatab-vite';
import { libraryPlugin } from './library-plugin.ts';

export default defineConfig({
  plugins: [alphaTab(), libraryPlugin()],
  server: { port: 5173 },
  test: {
    include: ['test/**/*.test.ts'],
  },
});
