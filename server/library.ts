import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';

/**
 * Serves a MyTabs-style library (one folder per tab with config.json + tab.gp)
 * at /library/index.json and /library/<id>/tab. Used by the Vite dev server and
 * by the production server.
 */
export const DEFAULT_LIBRARY = '/Volumes/DockerContainerData/itsmytabs/tabs';

export interface LibraryEntry {
  id: string;
  title: string;
  artist: string;
  fav: boolean;
  lastAccessAt: string | null;
}

export interface LibraryIndex {
  root: string;
  available: boolean;
  error?: string;
  tabs: LibraryEntry[];
}

interface TabConfig {
  tab?: { title?: string; artist?: string; filename?: string; fav?: boolean; lastAccessAt?: string };
}

function readConfig(dir: string): TabConfig | null {
  try {
    return JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as TabConfig;
  } catch {
    return null;
  }
}

function tabFile(dir: string, config: TabConfig): string | null {
  const name = config.tab?.filename ?? 'tab.gp';
  if (name.includes('/') || name.includes('\\')) return null;
  const file = join(dir, name);
  return existsSync(file) ? file : null;
}

export function scanLibrary(root: string): LibraryIndex {
  if (!existsSync(root)) return { root, available: false, error: 'folder not found', tabs: [] };
  let ids: string[];
  try {
    ids = readdirSync(root);
  } catch (e) {
    return { root, available: false, error: (e as NodeJS.ErrnoException).code ?? String(e), tabs: [] };
  }
  const tabs: LibraryEntry[] = [];
  let unreadable = 0;
  for (const id of ids) {
    const dir = join(root, id);
    try {
      if (!/^[\w-]+$/.test(id) || id === 'deleted' || !statSync(dir).isDirectory()) continue;
    } catch {
      unreadable++;
      continue;
    }
    const config = readConfig(dir);
    if (!config) {
      if (existsSync(join(dir, 'config.json'))) unreadable++;
      continue;
    }
    if (!tabFile(dir, config)) continue;
    tabs.push({
      id,
      title: config.tab?.title ?? id,
      artist: config.tab?.artist ?? '',
      fav: !!config.tab?.fav,
      lastAccessAt: config.tab?.lastAccessAt ?? null,
    });
  }
  const error = unreadable > 0 ? `${unreadable} tab folders could not be read (permissions?)` : undefined;
  return { root, available: true, error, tabs };
}

/** Connect-style middleware: handles /library/*, passes everything else to next(). */
export function libraryHandler(root: string) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/library/')) return next();
    const send = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(body));
    };

    if (url.pathname === '/library/index.json') return send(200, scanLibrary(root));

    const m = /^\/library\/([\w-]+)\/tab$/.exec(url.pathname);
    if (m) {
      const dir = join(root, m[1]);
      const config = existsSync(dir) ? readConfig(dir) : null;
      const file = config ? tabFile(dir, config) : null;
      if (!file) return send(404, { error: 'not found' });
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      createReadStream(file)
        .on('error', () => {
          if (!res.headersSent) send(500, { error: 'could not read tab' });
          else res.destroy();
        })
        .pipe(res);
      return;
    }
    send(404, { error: 'not found' });
  };
}
