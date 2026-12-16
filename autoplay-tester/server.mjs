import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { DEFAULT_MODULES, ROOT_DIR, appendLearnedNotes, getEnvConfig, loadGames, normalizeGame, saveGames } from './lib/config.mjs';
import { connectMuMuAndListDevices, findAdbExecutable, findScrcpyExecutable, listInstalledPackages } from './lib/adb.mjs';
import { clearGameMemory, getGameRunFolderSlug } from './lib/memory.mjs';
import { KklAutoRunner } from './lib/engine.mjs';
import { researchGameOnline } from './lib/vision.mjs';

async function fetchPageTitleSafe(urlStr) {
  const raw = String(urlStr || '').trim();
  if (!/^https?:\/\//i.test(raw)) return '';
  try {
    const resp = await fetch(raw, {
      signal: AbortSignal.timeout(4000),
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36' },
    });
    if (!resp.ok) return '';
    const html = (await resp.text()).slice(0, 32000);
    const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  } catch {
    return '';
  }
}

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
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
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
      hasApiKey: envCfg.geminiApiKeys.length > 0 || envCfg.openaiApiKeys.length > 0,
      geminiKeysCount: envCfg.geminiApiKeys.length,
      openaiKeysCount: envCfg.openaiApiKeys.length,
      openaiModel: envCfg.openaiModel,
      visionStrategy: envCfg.visionStrategy,
      games: loadGames(),
      defaultModules: DEFAULT_MODULES,
    });
  }

  if (req.method === 'GET' && pathname === '/api/mumu/status') {
    const envCfg = getEnvConfig();
    const adbPath = findAdbExecutable(envCfg.adbPath);
    const adbExists = adbPath === 'adb' || fs.existsSync(adbPath);
    const devices = adbExists ? connectMuMuAndListDevices(adbPath) : [];
    const online = devices.find((d) => d.status === 'device');
    const packages = online ? listInstalledPackages(adbPath, online.id) : [];
    return sendJson(res, 200, {
      adbExists,
      adbPath,
      scrcpyFound: Boolean(findScrcpyExecutable()),
      devices,
      packages,
    });
  }

  if (req.method === 'POST' && pathname === '/api/games/memory/clear') {
    try {
      const { gameId, gameName } = await readJsonBody(req);
      if (!gameId && !gameName) return sendJson(res, 400, { error: 'Thiếu gameId hoặc gameName.' });
      clearGameMemory(getGameRunFolderSlug(gameId, gameName));
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, err instanceof SyntaxError ? 400 : 500, { error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/games') {
    try {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const platform = body.platform === 'mumu' ? 'mumu' : 'web';
      const url = String(body.url || '').trim();
      if (!name) {
        return sendJson(res, 400, { error: 'Vui long nhap ten game.' });
      }
      if (platform === 'web' && !/^https?:\/\/\S+/i.test(url)) {
        return sendJson(res, 400, { error: 'Game Web H5 can URL hop le (http:// hoac https://).' });
      }
      const games = loadGames();
      const slugId =
        name
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || `game-${Date.now()}`;
      const id = body.id ? String(body.id) : slugId;
      const existing = games.find((g) => g.id === id || (!body.id && platform === 'web' && g.url === url));
      const updatedGame = normalizeGame({
        id,
        name,
        nativeName: body.nativeName !== undefined ? body.nativeName : existing?.nativeName || '',
        platform,
        url: platform === 'web' ? url : '',
        adbDevice: body.adbDevice,
        packageName: body.packageName,
        orientation: body.orientation,
        language: body.language,
        genre: body.genre ?? existing?.genre,
        allowDrag: body.allowDrag,
        aiNotes: body.aiNotes,
        learnedNotes: body.learnedNotes !== undefined ? body.learnedNotes : existing?.learnedNotes || '',
        researchNotes: body.researchNotes !== undefined ? body.researchNotes : existing?.researchNotes || '',
        giftcodeGuide: body.giftcodeGuide,
      });

      const idx = games.findIndex((g) => g.id === id || (!body.id && platform === 'web' && g.url === url));
      if (idx >= 0) {
        games[idx] = { ...games[idx], ...updatedGame, id: games[idx].id };
      } else {
        games.push(updatedGame);
      }
      const saved = saveGames(games);
      const selected = saved.find((g) => g.id === updatedGame.id || (platform === 'web' && g.url === url)) || updatedGame;
      return sendJson(res, 200, { games: saved, selected });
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

  if (req.method === 'POST' && pathname === '/api/games/research') {
    try {
      const body = await readJsonBody(req);
      const envCfg = getEnvConfig();
      if (envCfg.geminiApiKeys.length === 0) {
        return sendJson(res, 400, { error: 'Chưa có GEMINI_API_KEY trong .env để chạy Google Search Grounding.' });
      }
      const gameId = String(body.gameId || '').trim();
      const gameName = String(body.gameName || '').trim();
      const nativeName = String(body.nativeName || '').trim();
      const gameUrl = String(body.gameUrl || '').trim();
      const platform = body.platform === 'mumu' ? 'mumu' : 'web';
      const language = ['vi', 'zh', 'en'].includes(body.language) ? body.language : 'vi';
      const aiNotes = String(body.aiNotes || '').trim();
      if (!gameName && !nativeName && !gameUrl) {
        return sendJson(res, 400, { error: 'Vui lòng nhập Tên game hoặc Tên gốc/từ khóa để Research.' });
      }

      const detectedPageTitle = platform === 'web' && gameUrl ? await fetchPageTitleSafe(gameUrl) : '';
      const result = await researchGameOnline({
        geminiApiKeys: envCfg.geminiApiKeys,
        model: envCfg.model,
        gameName: gameName || nativeName,
        nativeName,
        gameUrl,
        platform,
        language,
        detectedPageTitle,
        aiNotes,
      });

      let updatedGames = null;
      if (result.found && gameId) {
        const games = loadGames();
        const idx = games.findIndex((g) => g.id === gameId);
        if (idx >= 0) {
          games[idx] = normalizeGame({
            ...games[idx],
            nativeName: nativeName || games[idx].nativeName,
            researchNotes: result.researchNotes,
          });
          updatedGames = saveGames(games);
        }
      }
      return sendJson(res, 200, { ...result, detectedPageTitle, games: updatedGames });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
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
      if (envCfg.geminiApiKeys.length === 0 && envCfg.openaiApiKeys.length === 0) {
        return sendJson(res, 400, { error: 'Chua co GEMINI_API_KEY hoac OPENAI_API_KEY trong file .env' });
      }
      const parsedDuration = Number(body.durationSeconds);
      const parsedMaxRpm = Number(body.maxRpm);
      const gameId = String(body.gameId || '').trim();
      const matchedGame = gameId ? loadGames().find((g) => g.id === gameId) : null;
      const runCfg = {
        apiKey: envCfg.apiKey,
        geminiApiKeys: envCfg.geminiApiKeys,
        openaiApiKeys: envCfg.openaiApiKeys,
        openaiModel: envCfg.openaiModel,
        visionStrategy: body.visionStrategy || envCfg.visionStrategy,
        model: envCfg.model,
        gameId,
        gameName: body.gameName || 'Game',
        platform: body.platform === 'mumu' ? 'mumu' : 'web',
        gameUrl: body.gameUrl || envCfg.gameUrl,
        adbPath: envCfg.adbPath,
        adbDevice: String(body.adbDevice || '').trim(),
        packageName: String(body.packageName || '').trim(),
        orientation: body.orientation === 'landscape' ? 'landscape' : 'portrait',
        language: ['vi', 'zh', 'en'].includes(body.language) ? body.language : 'vi',
        genre: body.genre || matchedGame?.genre || 'auto',
        allowDrag: Boolean(body.allowDrag),
        aiNotes: String(body.aiNotes || '').trim(),
        learnedNotes: matchedGame?.learnedNotes ?? String(body.learnedNotes || '').trim(),
        researchNotes: matchedGame?.researchNotes ?? String(body.researchNotes || '').trim(),
        sessionGoal: ['level', 'power', 'both'].includes(body.sessionGoal) ? body.sessionGoal : 'both',
        durationSeconds:
          Number.isFinite(parsedDuration) && parsedDuration >= 30
            ? Math.round(parsedDuration)
            : envCfg.durationMinutes * 60,
        targetLevel:
          body.targetLevel !== undefined && Number(body.targetLevel) > 0
            ? Math.round(Number(body.targetLevel))
            : envCfg.targetLevel,
        targetPower:
          body.targetPower !== undefined && Number(body.targetPower) > 0
            ? Math.round(Number(body.targetPower))
            : 0,
        stepIntervalMs: envCfg.stepIntervalMs,
        maxRpm:
          body.maxRpm !== undefined && body.maxRpm !== null && Number.isFinite(parsedMaxRpm) && parsedMaxRpm >= 0
            ? Math.round(parsedMaxRpm)
            : envCfg.maxRpm,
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

  if (req.method === 'POST' && pathname === '/api/giftcode/start') {
    try {
      const body = await readJsonBody(req);
      const envCfg = getEnvConfig();
      if (envCfg.geminiApiKeys.length === 0 && envCfg.openaiApiKeys.length === 0) {
        return sendJson(res, 400, { error: 'Chua co GEMINI_API_KEY hoac OPENAI_API_KEY trong file .env' });
      }
      const codes = String(body.codesText || '')
        .split(/\r?\n/)
        .map((c) => c.trim())
        .filter(Boolean);
      if (codes.length === 0) {
        return sendJson(res, 400, { error: 'Vui long nhap it nhat 1 ma Giftcode (moi dong 1 ma).' });
      }
      const giftcodeGuide = String(body.giftcodeGuide || '').trim();
      const gameId = String(body.gameId || '').trim();
      if (gameId && giftcodeGuide) {
        const games = loadGames();
        const idx = games.findIndex((g) => g.id === gameId);
        if (idx >= 0 && games[idx].giftcodeGuide !== giftcodeGuide) {
          games[idx] = normalizeGame({ ...games[idx], giftcodeGuide });
          saveGames(games);
        }
      }
      const runCfg = {
        apiKey: envCfg.apiKey,
        geminiApiKeys: envCfg.geminiApiKeys,
        openaiApiKeys: envCfg.openaiApiKeys,
        openaiModel: envCfg.openaiModel,
        visionStrategy: body.visionStrategy || envCfg.visionStrategy,
        model: envCfg.model,
        gameName: body.gameName || 'Game',
        platform: body.platform === 'mumu' ? 'mumu' : 'web',
        gameUrl: body.gameUrl || envCfg.gameUrl,
        adbPath: envCfg.adbPath,
        adbDevice: String(body.adbDevice || '').trim(),
        packageName: String(body.packageName || '').trim(),
        orientation: body.orientation === 'landscape' ? 'landscape' : 'portrait',
        language: ['vi', 'zh', 'en'].includes(body.language) ? body.language : 'vi',
        aiNotes: String(body.aiNotes || '').trim(),
        giftcodeGuide,
        codes,
        codeDelayMs: Math.max(800, Math.min(10000, Number(body.codeDelayMs || 2200))),
        maxRpm: body.maxRpm !== undefined ? Number(body.maxRpm) : envCfg.maxRpm,
        browserChannel: envCfg.browserChannel,
        skipLoginWait: Boolean(body.skipLoginWait),
      };
      runner.startGiftcode(runCfg).catch((err) => {
        console.error('[KKL Giftcode Error]', err);
      });
      return sendJson(res, 200, { ok: true, count: codes.length });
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

  if (req.method === 'POST' && pathname === '/api/focus-game') {
    try {
      const result = await runner.focusActivePage();
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/run-feedback') {
    try {
      const body = await readJsonBody(req);
      const runDir = String(body.runDir || runner.snapshot.runDir || '').trim();
      const gameId = String(body.gameId || runner.snapshot.gameId || '').trim();
      const answers = Array.isArray(body.answers) ? body.answers : [];
      const interventionAnswers = Array.isArray(body.interventionAnswers) ? body.interventionAnswers : [];
      const generalNote = String(body.generalNote || '').trim();

      const isSkipNoise = (txt) => /^(không rõ|chưa rõ|tạm bỏ qua|bỏ qua bước này|none)$/i.test(String(txt || '').trim());
      const learnedBullets = [];
      for (const a of answers) {
        const ans = String(a?.answer || '').trim();
        const q = String(a?.question || '').trim();
        if (!ans || isSkipNoise(ans)) continue;
        learnedBullets.push(q ? `[QA giải đáp "${q.slice(0, 80)}"] => ${ans}` : `[QA giải đáp] ${ans}`);
      }
      for (const h of interventionAnswers) {
        const ans = String(h?.answer || '').trim();
        const ctx = String(h?.summary || '').trim();
        if (!ans || isSkipNoise(ans)) continue;
        learnedBullets.push(ctx ? `[QA giải thích thao tác tay (${ctx.slice(0, 90)})] => ${ans}` : `[QA giải thích thao tác tay] ${ans}`);
      }
      if (generalNote && !isSkipNoise(generalNote)) {
        learnedBullets.push(`[QA hướng dẫn thêm] ${generalNote}`);
      }
      if (learnedBullets.length === 0) {
        return sendJson(res, 400, { error: 'Vui long nhap it nhat 1 cau tra loi hoac gop y cho AI.' });
      }

      const updatedGame = gameId ? appendLearnedNotes(gameId, learnedBullets) : null;

      if (runDir && fs.existsSync(runDir)) {
        const fbPath = path.join(runDir, 'feedback.json');
        let existingFb = {};
        try {
          if (fs.existsSync(fbPath)) existingFb = JSON.parse(fs.readFileSync(fbPath, 'utf8'));
        } catch {}
        const updatedFb = {
          ...existingFb,
          userAnswers: answers,
          interventionAnswers,
          generalNote,
          answered: true,
          answeredAt: new Date().toISOString(),
        };
        fs.writeFileSync(fbPath, JSON.stringify(updatedFb, null, 2), 'utf8');
        const repPath = path.join(runDir, 'report.md');
        if (fs.existsSync(repPath)) {
          const qaLines = [
            '',
            '### Phản hồi người dùng đã dạy cho AI',
            ...learnedBullets.map((b) => `- ${b}`),
          ].join('\n');
          fs.appendFileSync(repPath, `${qaLines}\n`, 'utf8');
        }
      }

      if (runner.snapshot.postRunFeedback) {
        runner.snapshot.postRunFeedback = {
          ...runner.snapshot.postRunFeedback,
          userAnswers: answers,
          interventionAnswers,
          generalNote,
          answered: true,
        };
        runner.emitSnapshot({ postRunFeedback: runner.snapshot.postRunFeedback });
      }

      return sendJson(res, 200, {
        ok: true,
        games: loadGames(),
        learnedNotes: updatedGame?.learnedNotes || '',
        feedback: runner.snapshot.postRunFeedback,
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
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
    let filePath = type === 'mp4' ? runner.snapshot.mp4Path : type === 'report' ? runner.snapshot.reportPath : null;
    if (type === 'intervention') {
      const name = path.basename(urlObj.searchParams.get('name') || '');
      const baseDir = runner.snapshot.postRunFeedback?.runDir || runner.snapshot.runDir;
      if (baseDir && name) {
        const interventionsDir = path.resolve(baseDir, 'interventions');
        const candidate = path.resolve(interventionsDir, name);
        if (candidate.startsWith(interventionsDir)) filePath = candidate;
      }
    }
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
