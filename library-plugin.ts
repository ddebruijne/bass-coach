import type { Plugin } from 'vite';
import { DEFAULT_LIBRARY, libraryHandler } from './server/library.ts';

/** Serves the MyTabs library at /library during `vite` and `vite preview`. Override the folder with BASS_COACH_LIBRARY. */
export function libraryPlugin(root = process.env.BASS_COACH_LIBRARY ?? DEFAULT_LIBRARY): Plugin {
  const handler = libraryHandler(root);
  return {
    name: 'bass-coach-library',
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}
