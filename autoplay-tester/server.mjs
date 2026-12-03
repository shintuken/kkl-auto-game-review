import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { DEFAULT_MODULES, ROOT_DIR, getEnvConfig, loadGames, saveGames } from './lib/config.mjs';
import { KklAutoRunner } from './lib/engine.mjs';

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const PORT = Number(process.env.KKL_PORT || 3456);
const runner = new KklAutoRunner();
const sseClients = new Set();

runner.on('update', (payload) => {
  const msg = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(msg);
    } catch {
      sseClients.delete(res);
    }
  }
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.md': 'text/plain; charset=utf-8',
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const pathname = urlObj.pathname;

  if (req.method === 'GET' && pathname === '/api/config') {
    const envCfg = getEnvConfig();
    return sendJson(res, 200, {
      gameUrl: envCfg.gameUrl,
      durationMinutes: envCfg.durationMinutes,
      maxRpm: envCfg.maxRpm,
      hasApiKey: Boolean(envCfg.apiKey),
      games: loadGames(),
      defaultModules: DEFAULT_MODULES,
    });
  }

  if (req.method === 'POST' && pathname === '/api/games') {
    try {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const url = String(body.url || '').trim();
      if (!name || !/^https?:\/\/\S+/i.test(url)) {
        return sendJson(res, 400, { error: 'Vui long nhap ten game va URL hop le (http:// hoac https://).' });
      }
      const games = loadGames();
      const id =
        name
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || `game-${Date.now()}`;
      const existing = games.find((g) => g.url === url || g.id === id);
      if (existing) {
        existing.name = name;
        existing.url = url;
      } else {
        games.push({ id, name, url });
      }
      saveGames(games);
      return sendJson(res, 200, { games, selected: { id, name, url } });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'DELETE' && pathname === '/api/games') {
    const id = urlObj.searchParams.get('id');
    const games = loadGames().filter((g) => g.id !== id);
    saveGames(games);
    return sendJson(res, 200, { games });
  }

  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    sseClients.add(res);
    res.write(`data: ${JSON.stringify({ type: 'snapshot', data: runner.getPublicState() })}\n\n`);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (req.method === 'POST' && pathname === '/api/start') {
    try {
      const body = await readJsonBody(req);
      const envCfg = getEnvConfig();
      if (!envCfg.apiKey) {
        return sendJson(res, 400, { error: 'Chua co GEMINI_API_KEY trong file .env' });
      }
      const runCfg = {
        apiKey: envCfg.apiKey,
        model: envCfg.model,
        gameName: body.gameName || 'Game H5',
        gameUrl: body.gameUrl || envCfg.gameUrl,
        durationSeconds: Number(body.durationSeconds || envCfg.durationMinutes * 60),
        targetLevel: envCfg.targetLevel,
        stepIntervalMs: envCfg.stepIntervalMs,
        maxRpm: body.maxRpm !== undefined ? Number(body.maxRpm) : envCfg.maxRpm,
        browserChannel: envCfg.browserChannel,
        modules: Array.isArray(body.modules) ? body.modules : DEFAULT_MODULES,
        skipLoginWait: Boolean(body.skipLoginWait),
      };
      runner.start(runCfg).catch((err) => {
        console.error('[KKL Auto Error]', err);
      });
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/confirm-ready') {
    runner.confirmReady();
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/pause') {
    runner.pause();
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/resume') {
    runner.resume();
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/stop') {
    runner.stop();
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/open-folder') {
    const dir = runner.snapshot.runDir;
    if (dir && fs.existsSync(dir)) {
      execFile('explorer.exe', [dir], () => {});
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'Chua co thu muc ket qua.' });
  }

  if (req.method === 'GET' && pathname === '/api/run-file') {
    const type = urlObj.searchParams.get('type');
    const filePath = type === 'mp4' ? runner.snapshot.mp4Path : type === 'report' ? runner.snapshot.reportPath : null;
    if (!filePath || !fs.existsSync(filePath)) {
      res.writeHead(404);
      return res.end('File not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    return fs.createReadStream(filePath).pipe(res);
  }

  // Static files inside ./public
  const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, relPath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404);
    return res.end('Not found');
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  return fs.createReadStream(fullPath).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}`;
  console.log(`\n================================================`);
  console.log(`  KKL Auto dang chay tai: ${url}`);
  console.log(`  Nhan Ctrl+C de tat server.`);
  console.log(`================================================\n`);
  if (!process.argv.includes('--no-open')) {
    execFile('cmd.exe', ['/c', 'start', '', url], () => {});
  }
});
