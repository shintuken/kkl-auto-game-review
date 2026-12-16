import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { RUNS_DIR } from './config.mjs';

export function getGameRunFolderSlug(gameId, gameName) {
  return String(gameId || gameName || 'custom-game').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'custom-game';
}

export function getGameMemoryDir(gameSlug) {
  return path.join(RUNS_DIR, getGameRunFolderSlug(gameSlug));
}

function read(gameSlug, name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(getGameMemoryDir(gameSlug), name), 'utf8'));
  } catch {
    return null;
  }
}

function write(gameSlug, name, value) {
  const dir = getGameMemoryDir(gameSlug);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(temp, path.join(dir, name));
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function loadGameHistory(gameSlug) {
  const rows = read(gameSlug, 'history.json');
  return Array.isArray(rows) ? rows : [];
}

export function appendGameHistory(gameSlug, entry, maxItems = 5) {
  const rows = [...loadGameHistory(gameSlug), entry];
  write(gameSlug, 'history.json', rows.slice(Math.max(0, rows.length - Math.max(0, maxItems))));
}

export function summarizeHistoryForPrompt(priorHistory, currentMetrics) {
  if (!priorHistory?.length) return '';
  const rows = priorHistory.slice(-5);
  const metrics = [
    ['levelPerMin', 'cấp/phút'], ['powerPerMin', 'lực chiến/phút'],
    ['clickAccuracyPct', 'bấm đúng (%)'], ['loopWarnings', 'cảnh báo kẹt'],
  ];
  const parts = metrics.map(([key, label]) => {
    const values = rows.map(row => row?.[key]).filter(Number.isFinite);
    const avg = values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
    const latest = rows.at(-1)?.[key];
    const now = currentMetrics[key];
    const show = n => Number.isFinite(n) ? Number(n.toFixed(2)) : '—';
    const trend = !Number.isFinite(now) || !Number.isFinite(latest) ? '' : now === latest ? ' (ngang)' :
      (key === 'loopWarnings' ? now < latest : now > latest) ? ' (tốt lên)' : ' (tụt đi)';
    return label + ' ' + [now, avg, latest].map(show).join('/') + trend;
  });
  return 'Hiện tại / TB ' + rows.length + ' phiên / gần nhất (xu hướng so với gần nhất): ' + parts.join('; ') + '.';
}

function validZone(z) {
  return z && ['paywall', 'dead_spot'].includes(z.kind) &&
    [z.xNorm, z.yNorm].every(n => Number.isFinite(n) && n >= 0 && n <= 1000);
}

export function loadGameMemory(gameSlug) {
  const zones = read(gameSlug, 'memory.json')?.deadZones;
  const cutoff = Date.now() - 14 * 86400000;
  return { deadZones: Array.isArray(zones) ? zones.filter(z =>
    validZone(z) && Number.isInteger(z.hits) && z.hits > 0 && Date.parse(z.updatedAt) >= cutoff) : [] };
}

export function recordPersistentDeadZones(gameSlug, candidates = [], maxZones = 8) {
  const { deadZones } = loadGameMemory(gameSlug);
  for (const candidate of candidates.filter(validZone)) {
    const { xNorm, yNorm, kind, label } = candidate;
    const updatedAt = new Date().toISOString();
    const match = deadZones.find(z => Math.abs(z.xNorm - xNorm) <= 35 && Math.abs(z.yNorm - yNorm) <= 35);
    if (match) {
      match.hits += 1;
      match.updatedAt = updatedAt;
      if (kind === 'paywall') Object.assign(match, { kind, label });
    } else {
      deadZones.push({ xNorm, yNorm, kind, label, hits: 1, updatedAt });
    }
  }
  deadZones.sort((a, b) => Number(b.kind === 'paywall') - Number(a.kind === 'paywall') ||
    b.hits - a.hits || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const memory = { deadZones: deadZones.slice(0, Math.max(0, maxZones)) };
  write(gameSlug, 'memory.json', memory);
  return memory;
}

export function clearGameMemory(gameSlug) {
  fs.rmSync(path.join(getGameMemoryDir(gameSlug), 'memory.json'), { force: true });
}

export function formatDeadZonesForPrompt(deadZones) {
  const points = deadZones.filter(z => z.kind === 'paywall' || z.hits >= 2).slice(0, 6)
    .map(z => `(${z.xNorm},${z.yNorm})[${z.kind === 'paywall' ? 'bẫy nạp' : 'nút chết'}]`);
  return points.length ? 'VÙNG BẪY NẠP/NÚT CHẾT NHỚ TỪ PHIÊN TRƯỚC (TRÁNH BẤM): ' + points.join(', ') + '.' : '';
}
