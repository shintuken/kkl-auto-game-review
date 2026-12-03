import fs from 'node:fs';
import path from 'node:path';

export const ROOT_DIR = process.cwd();
export const PROFILE_DIR = path.join(ROOT_DIR, 'chrome-test-profile');
export const RUNS_DIR = path.join(ROOT_DIR, 'runs');
export const GAMES_FILE = path.join(ROOT_DIR, 'games.json');
export const VIEWPORT = { width: 600, height: 914 };

export const DEFAULT_GAMES = [
  { id: 'than-ma-tu-tien', name: 'Thần Ma Tu Tiên', url: 'https://play.choingay.vn/2100' },
  { id: 'kiem-vu-phong-van', name: 'Kiếm Vũ Phong Vân', url: 'https://play.choingay.vn/1046' },
];

export function loadGames() {
  try {
    if (!fs.existsSync(GAMES_FILE)) {
      fs.writeFileSync(GAMES_FILE, JSON.stringify(DEFAULT_GAMES, null, 2), 'utf8');
      return [...DEFAULT_GAMES];
    }
    const parsed = JSON.parse(fs.readFileSync(GAMES_FILE, 'utf8'));
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : [...DEFAULT_GAMES];
  } catch {
    return [...DEFAULT_GAMES];
  }
}

export function saveGames(games) {
  fs.writeFileSync(GAMES_FILE, JSON.stringify(games, null, 2), 'utf8');
  return games;
}

export function loadEnvFile(filePath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvFile();

export function getEnvConfig() {
  return {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    gameUrl: process.env.GAME_URL || 'https://play.choingay.vn/2100',
    durationMinutes: Math.max(1, Math.round(Number(process.env.DURATION_SECONDS || 300) / 60)),
    targetLevel: Number(process.env.TARGET_LEVEL || 0),
    stepIntervalMs: Number(process.env.STEP_INTERVAL_MS || 2200),
    maxRpm: Number(process.env.MAX_RPM || 13),
    browserChannel: process.env.BROWSER_CHANNEL || 'chrome',
  };
}

export const DEFAULT_MODULES = [
  {
    id: 'main_quest',
    title: 'Nhiệm Vụ Chính Tuyến',
    subtitle: 'Bám thanh Chính Tuyến, nhận thưởng & đánh cốt truyện',
    enabled: true,
    options: {
      switchAfterStall: true,
    },
  },
  {
    id: 'upgrade_power',
    title: 'Nâng Cấp Tài Nguyên',
    subtitle: 'Trang bị, Kỹ năng, Sủng, Thú cưỡi, Rèn, Đồng hành',
    enabled: true,
    options: {
      burstRedDot: true,
      includeQuickEquip: false,
    },
  },
  {
    id: 'dungeon_boss',
    title: 'Phó Bản & Săn Boss',
    subtitle: 'Phó bản nguyên liệu, Boss đơn, Tháp, Đấu trường PVP',
    enabled: true,
    options: {
      runWhenQuestBlocked: true,
    },
  },
  {
    id: 'claim_events',
    title: 'Nhận Thưởng Event',
    subtitle: 'Phúc lợi, Điểm danh, Quà miễn phí, Thành tựu (né nạp tiền)',
    enabled: true,
    options: {
      claimFreeInEventTabs: true,
    },
  },
  {
    id: 'scout_shop',
    title: 'Khảo Sát Shop (IAA/IAP)',
    subtitle: 'Dành cho Review: mở Shop, Thẻ tháng, QC ở cuối phiên để chụp ảnh',
    enabled: false,
    options: {
      lastMinutesOnly: true,
    },
  },
];
