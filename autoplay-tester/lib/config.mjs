import fs from 'node:fs';
import path from 'node:path';

export const ROOT_DIR = process.cwd();
export const PROFILE_DIR = path.join(ROOT_DIR, 'chrome-test-profile');
export const RUNS_DIR = path.join(ROOT_DIR, 'runs');
export const GAMES_FILE = path.join(ROOT_DIR, 'games.json');
export const VIEWPORT = { width: 600, height: 914 };

export function getViewport(orientation = 'portrait') {
  return orientation === 'landscape' ? { width: 1280, height: 720 } : { width: 600, height: 914 };
}

export function getVisionSize(orientation = 'portrait') {
  // Ca 2 kich thuoc deu <= 768px de giu 1 o anh Gemini = 258 tokens
  return orientation === 'landscape' ? { width: 768, height: 432 } : { width: 504, height: 768 };
}

export function getGraySize(orientation = 'portrait') {
  return orientation === 'landscape'
    ? { width: 48, height: 27, skipRows: 2 }
    : { width: 32, height: 48, skipRows: 3 };
}

export const DEFAULT_GAMES = [
  {
    id: 'than-ma-tu-tien',
    name: 'Thần Ma Tu Tiên',
    nativeName: '',
    platform: 'web',
    url: 'https://play.choingay.vn/2100',
    adbDevice: '',
    packageName: '',
    orientation: 'portrait',
    language: 'vi',
    allowDrag: false,
    aiNotes: '',
    researchNotes: '',
    giftcodeGuide: '',
  },
  {
    id: 'kiem-vu-phong-van',
    name: 'Kiếm Vũ Phong Vân',
    nativeName: '',
    platform: 'web',
    url: 'https://play.choingay.vn/1046',
    adbDevice: '',
    packageName: '',
    orientation: 'portrait',
    language: 'vi',
    allowDrag: false,
    aiNotes: '',
    researchNotes: '',
    giftcodeGuide: '',
  },
];

export const GENRE_PRESETS = {
  auto: {
    id: 'auto',
    label: 'Tự nhận diện',
    promptHint: 'Nhận diện thể loại qua giao diện. ' +
      'Điều chỉnh hành động theo tình huống trên màn hình.',
    realtimeAction: false,
  },
  mmo_idle: {
    id: 'mmo_idle',
    label: 'MMO / Idle / AFK',
    promptHint: 'Bám thanh Chính tuyến, bật tự đánh quái và nhận thưởng AFK. ' +
      'Quét chấm đỏ ở Trang bị, Tọa kỵ, Cánh và Kỹ năng để tăng Lực chiến.',
    realtimeAction: false,
  },
  roguelike_action: {
    id: 'roguelike_action',
    label: 'Roguelike / Hành động / Joystick',
    promptHint: 'Luôn di chuyển né chiêu và đạn trong combat. ' +
      'Chọn thẻ kỹ năng khi lên cấp và qua cổng EXIT khi đã sạch quái.',
    realtimeAction: true,
  },
  card_turnbased: {
    id: 'card_turnbased',
    label: 'Thẻ tướng / Gacha / Theo lượt',
    promptHint: 'Ưu tiên chiêu mộ tướng và xếp đội hình mạnh nhất. ' +
      'Dồn tài nguyên cho chủ lực SSR+, mở rương, quay thưởng và vượt ải theo lượt.',
    realtimeAction: false,
  },
  slg_strategy: {
    id: 'slg_strategy',
    label: 'SLG / Xây thành / Chiến thuật',
    promptHint: 'Bám nhiệm vụ chương (Chapter Quest), nâng Nhà chính và công trình. ' +
      'Huấn luyện quân, thu hoạch tài nguyên và tránh mở gói nạp.',
    realtimeAction: false,
  },
};
export const VALID_GENRES = Object.keys(GENRE_PRESETS);

export function normalizeGame(g) {
  return {
    id: g.id || `game-${Date.now()}`,
    name: String(g.name || 'Game').trim(),
    nativeName: String(g.nativeName || '').trim(),
    platform: g.platform === 'mumu' ? 'mumu' : 'web',
    url: String(g.url || '').trim(),
    adbDevice: String(g.adbDevice || '').trim(),
    packageName: String(g.packageName || '').trim(),
    orientation: g.orientation === 'landscape' ? 'landscape' : 'portrait',
    language: ['vi', 'zh', 'en'].includes(g.language) ? g.language : 'vi',
    genre: VALID_GENRES.includes(g.genre) ? g.genre : 'auto',
    allowDrag: Boolean(g.allowDrag),
    aiNotes: String(g.aiNotes || '').trim(),
    learnedNotes: String(g.learnedNotes || '').trim(),
    researchNotes: String(g.researchNotes || '').trim(),
    giftcodeGuide: String(g.giftcodeGuide || '').trim(),
  };
}

export function loadGames() {
  try {
    if (!fs.existsSync(GAMES_FILE)) {
      fs.writeFileSync(GAMES_FILE, JSON.stringify(DEFAULT_GAMES, null, 2), 'utf8');
      return DEFAULT_GAMES.map(normalizeGame);
    }
    const parsed = JSON.parse(fs.readFileSync(GAMES_FILE, 'utf8'));
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed.map(normalizeGame)
      : DEFAULT_GAMES.map(normalizeGame);
  } catch {
    return DEFAULT_GAMES.map(normalizeGame);
  }
}

export function saveGames(games) {
  const normalized = (games || []).map(normalizeGame);
  fs.writeFileSync(GAMES_FILE, JSON.stringify(normalized, null, 2), 'utf8');
  return normalized;
}

export function appendLearnedNotes(gameId, newItems = [], maxLines = 14) {
  if (!gameId || !Array.isArray(newItems) || newItems.length === 0) return null;
  const games = loadGames();
  const idx = games.findIndex((g) => g.id === gameId);
  if (idx < 0) return null;

  const existingLines = String(games[idx].learnedNotes || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const extractRuleCore = (txt) => {
    const arrowIdx = txt.indexOf('=>');
    return (arrowIdx >= 0 ? txt.slice(arrowIdx + 2) : txt).replace(/^[-•*\s]+/, '').trim();
  };
  const isNoiseRule = (core) =>
    !core || /^(không rõ|chưa rõ|tạm bỏ qua|bỏ qua bước này|không có|none)$/i.test(core);

  const seen = new Set(existingLines.map((l) => extractRuleCore(l).toLowerCase()));
  for (const raw of newItems) {
    const clean = String(raw || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean) continue;
    const core = extractRuleCore(clean);
    if (isNoiseRule(core)) continue;
    const bullet = /^[-•*]/.test(clean) ? clean : `- ${clean}`;
    const normKey = core.toLowerCase();
    if (!seen.has(normKey)) {
      seen.add(normKey);
      existingLines.push(bullet);
    }
  }

  let trimmed = existingLines.slice(-maxLines);
  while (trimmed.length > 1 && trimmed.join('\n').length > 1800) {
    trimmed.shift();
  }
  games[idx] = normalizeGame({ ...games[idx], learnedNotes: trimmed.join('\n') });
  saveGames(games);
  return games[idx];
}

export function refineLearnedNotes(gameId, refinedAiRules = [], maxAiLines = 6) {
  if (!gameId || !Array.isArray(refinedAiRules) || refinedAiRules.length === 0) return null;
  const games = loadGames();
  const idx = games.findIndex((g) => g.id === gameId);
  if (idx < 0) return null;

  const existingLines = String(games[idx].learnedNotes || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Giu nguyen toan bo cac dong QA tu nhap tay, chi tinh gon cac dong AI tu hoc
  const qaLines = existingLines.filter((l) => /\[QA\s/i.test(l));
  const aiLines = [];
  const seen = new Set(qaLines.map((l) => l.replace(/^[-•*\s]+/, '').toLowerCase()));

  for (const raw of refinedAiRules) {
    const clean = String(raw || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean || /^(không rõ|chưa rõ|tạm bỏ qua|none)$/i.test(clean)) continue;
    const bullet = /^[-•*]/.test(clean) ? clean : `- ${clean}`;
    const key = bullet.replace(/^[-•*\s]+/, '').toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      aiLines.push(bullet);
    }
  }

  const combined = [...aiLines.slice(0, maxAiLines), ...qaLines].slice(-12);
  while (combined.length > 1 && combined.join('\n').length > 1800) {
    const removableIdx = combined.findIndex((l) => !/\[QA\s/i.test(l));
    if (removableIdx >= 0) combined.splice(removableIdx, 1);
    else combined.shift();
  }
  games[idx] = normalizeGame({ ...games[idx], learnedNotes: combined.join('\n') });
  saveGames(games);
  return games[idx];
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

const PLACEHOLDER_KEY_RE = /^(DAN_KEY|THAY_|DEMO_|YOUR_|KEY_GEMINI|KEY_OPENAI|sk-demo|AIzaSyDemo|xxxx)/i;

function parseKeyList(...rawValues) {
  const seen = new Set();
  const out = [];
  for (const raw of rawValues) {
    if (!raw) continue;
    for (const part of String(raw).split(/[\s,;]+/)) {
      const k = part.trim();
      if (k && !PLACEHOLDER_KEY_RE.test(k) && !seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
  }
  return out;
}

export function getEnvConfig() {
  const geminiApiKeys = parseKeyList(
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_1,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GEMINI_API_KEY_4,
    process.env.GEMINI_API_KEY_5,
    process.env.GEMINI_API_KEYS
  );
  const openaiApiKeys = parseKeyList(
    process.env.OPENAI_API_KEY,
    process.env.OPENAI_API_KEY_1,
    process.env.OPENAI_API_KEY_2,
    process.env.OPENAI_API_KEY_3,
    process.env.OPENAI_API_KEY_4,
    process.env.OPENAI_API_KEY_5,
    process.env.OPENAI_API_KEYS
  );
  const strategyRaw = String(process.env.VISION_STRATEGY || '').trim();
  const defaultStrategy =
    geminiApiKeys.length > 0 && openaiApiKeys.length > 0
      ? 'auto_fallback'
      : openaiApiKeys.length > 0 && geminiApiKeys.length === 0
      ? 'openai_only'
      : 'gemini_only';

  return {
    apiKey: geminiApiKeys[0] || '',
    geminiApiKeys,
    openaiApiKey: openaiApiKeys[0] || '',
    openaiApiKeys,
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
    visionStrategy: ['gemini_only', 'openai_only', 'auto_fallback', 'round_robin'].includes(strategyRaw)
      ? strategyRaw
      : defaultStrategy,
    model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    gameUrl: process.env.GAME_URL || 'https://play.choingay.vn/2100',
    durationMinutes: Math.max(1, Math.round(Number(process.env.DURATION_SECONDS || 300) / 60)),
    targetLevel: Number(process.env.TARGET_LEVEL || 0),
    stepIntervalMs: Number(process.env.STEP_INTERVAL_MS || 1200),
    maxRpm: Number(process.env.MAX_RPM || (geminiApiKeys.length > 1 ? 24 : 15)),
    browserChannel: process.env.BROWSER_CHANNEL || 'chrome',
    adbPath: process.env.ADB_PATH || '',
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
    subtitle: 'Dành cho Review: mở Shop, Thẻ tháng, QC để chụp ảnh',
    enabled: false,
    options: {
      lastMinutesOnly: false,
    },
  },
];
