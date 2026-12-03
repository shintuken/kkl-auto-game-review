import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';

const ROOT_DIR = process.cwd();
const PROFILE_DIR = path.join(ROOT_DIR, 'chrome-test-profile');

// ---------- Config loader ----------
function loadEnvFile(filePath) {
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

loadEnvFile(path.join(ROOT_DIR, '.env'));

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
let GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-flash-latest';
const GAME_URL = process.env.GAME_URL || 'https://play.choingay.vn/2100';
const DURATION_SECONDS = Number(process.env.DURATION_SECONDS || 300);
const TARGET_LEVEL = Number(process.env.TARGET_LEVEL || 0);
const STEP_INTERVAL_MS = Number(process.env.STEP_INTERVAL_MS || 2200);
const MAX_RPM = Number(process.env.MAX_RPM || 13);
const BROWSER_CHANNEL = process.env.BROWSER_CHANNEL || 'chrome';
const AUTO_START = process.argv.includes('--auto-start');

const VIEWPORT = { width: 600, height: 914 };

if (!GEMINI_API_KEY) {
  console.error('[LOI] Chua co GEMINI_API_KEY. Hay tao file .env tu .env.example va dan API key vao.');
  process.exit(1);
}

// ---------- Helpers ----------
function waitForEnter(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(promptText, () => {
      rl.close();
      resolve();
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let CACHED_FLASH_MODELS = null;

async function getFlashModelCandidates(apiKey) {
  if (CACHED_FLASH_MODELS) return CACHED_FLASH_MODELS;
  const preferredOrder = [
    'gemini-3.5-flash-lite',
    'gemini-flash-lite-latest',
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-3.5-flash',
    'gemini-3.6-flash',
    'gemini-3.8-flash',
    GEMINI_MODEL,
  ];
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return [...new Set(preferredOrder)];
    const data = await res.json();
    const apiModels = (data.models || [])
      .filter(
        (m) =>
          (m.supportedGenerationMethods || []).includes('generateContent') &&
          /flash/i.test(m.name) &&
          !/image|tts|audio|live|thinking|omni/i.test(m.name)
      )
      .map((m) => m.name.replace(/^models\//, ''));
    const prioritized = preferredOrder.filter((m) => apiModels.includes(m));
    const remaining = apiModels.filter((m) => !prioritized.includes(m) && !/preview/i.test(m));
    CACHED_FLASH_MODELS = [...new Set([...prioritized, ...remaining, ...apiModels])];
    console.log('[INFO] Danh sach model Flash uu tien:', CACHED_FLASH_MODELS.slice(0, 8).join(', '));
    return CACHED_FLASH_MODELS;
  } catch {
    return [...new Set(preferredOrder)];
  }
}

async function askGeminiNextAction(base64Jpg, elapsedSec, lastActionDesc, modeHint = '') {
  const prompt = `AI QA chơi game H5 (${Math.round(DURATION_SECONDS / 60)}p, màn ${VIEWPORT.width}x${VIEWPORT.height}). Chỉ thao tác vùng game (y_norm > 70, bỏ thanh cổng game trên cùng).

ƯU TIÊN HÀNH ĐỘNG (từ cao xuống thấp):
1. HƯỚNG DẪN / VÀO GAME (LUÔN THẮNG CHẤM ĐỎ):
   - Màn hình tải ("đang khởi tạo", "đang tải", %): state="loading", action="wait".
   - Trang chủ cổng game: bấm "Chơi ngay". Màn Server/Tạo nhân vật: bấm "Bắt đầu game"/"Tạo nhân vật".
   - NGOẠI LỆ TUTORIAL: Nếu thấy nút hướng dẫn bị XÁM MÀU/tối/mờ (disabled) hoặc đã bấm >= 3 lần không tác dụng -> ĐÓNG tính năng đó (bấm đúng tọa độ nút X / Trở về ở góc phải).
   - Vòng tròn sáng vàng / mũi tên / bàn tay / NPC hướng dẫn (nút còn SÁNG): LUÔN ưu tiên số 1 kể cả khi đang quét chấm đỏ -> state="tutorial_ring", click ĐÚNG TÂM vòng vàng. (Nếu vòng vàng chỉ thẳng vào nút nâng cấp có chấm đỏ góc nút như Bồi dưỡng nhanh -> state="upgrade_red_dot", repeat_clicks=5).
2. SỰ KIỆN NẠP / QUÀ / BẪY NẠP:
   - Nếu sự kiện nạp/quà có nút "Nhận"/"Nhận miễn phí" KHÔNG chuyển sang màn hình thanh toán -> CỨ BẤM NHẬN.
   - Nếu là gói NẠP BẪY (bắt chọn "Nhận x2/Mua" vs "Từ chối/Không nhận/Để sau") -> bấm "Từ chối"/"Để sau"/X. Nếu thấy mở sang màn hình thanh toán tiền thật/QR/gói nạp VNĐ -> bấm X/Quay lại đóng ngay.
   - Nếu phân vân không chắc có phải bẫy nạp không -> ghi chú rõ vào "uncertain_note".
3. CHÍNH TUYẾN & PHÁT HIỆN BỊ CHẶN:
   - Thanh "Chính Tuyến" giữa dưới (x_norm 330..650, y_norm 775..845).
   - Nếu thấy thông báo/yêu cầu "vượt ải", "đạt ải", "đạt level/cấp XX mở", "chưa mở khóa" -> đặt state="quest_blocked" để chuyển sang quét chấm đỏ nâng trang bị ngay!
   - Nếu bình thường và có "(Hoàn thành)" hoặc nhân vật đứng yên: state="quest_bar", click (x_norm=500, y_norm=815). Đang auto-đánh: state="combat", action="wait".
4. QUÉT CHẤM ĐỎ NÂNG TRANG BỊ / LỰC CHIẾN (Lặp tới khi hết sạch):
   - Ngoài màn chính: tìm icon có CHẤM ĐỎ (Nhân Vật, Rèn, Kỹ Năng, Đồng Hành/Sủng/Kỵ/Túi/Thêm...) -> state="upgrade", bấm mở vào (KHÔNG bấm lại icon vừa thoát).
   - Bên trong tính năng: CHỈ đặt state="upgrade_red_dot", repeat_clicks=5 khi NHÌN THẤY CHẤM ĐỎ nằm ngay trên góc của BUTTON nâng cấp sáng màu (VD: Bồi dưỡng nhanh, Cường hóa, Tăng cấp, Tăng bậc).
   - Tuyệt đối KHÔNG dùng upgrade_red_dot / repeat_clicks>1 cho nút "Mặc nhanh" không có chấm đỏ hoặc cho các tab điều hướng (chỉ đặt state="upgrade", repeat_clicks=1).
   - Nếu bấm vào button/chấm đỏ mà không có phản ứng hoặc hết đồ -> ĐẶT state="upgrade" và nhìn ĐÚNG TỌA ĐỘ nút X / Trở về (thường góc dưới phải x_norm~845, y_norm~960) để thoát ra, KHÔNG giữ tọa độ nút cũ!
   - Nếu ngoài màn chính đã HẾT SẠCH chấm đỏ nâng được -> đặt state="red_dot_done".
5. NHIỆM VỤ PHỤ: Khi Chính Tuyến bị khóa và đã quét xong chấm đỏ -> state="side_quest", đánh Nhiệm vụ ngày / Phó bản BOSS / Đấu trường PVP, xong bấm Thoát/X.

${modeHint}
Thời gian: ${elapsedSec.toFixed(0)}s/${DURATION_SECONDS}s. Bước trước: ${lastActionDesc || 'Không'}.

Trả JSON chuẩn (tọa độ 0..1000):
{"state":"tutorial_ring|upgrade_red_dot|quest_bar|quest_blocked|side_quest|upgrade|red_dot_done|lobby|character_create|combat|dialogue|popup|loading|unknown","detected_level":number|null,"action":"click|wait","x_norm":number,"y_norm":number,"repeat_clicks":number,"uncertain_note":string|null,"reason":"ngắn gọn tiếng Việt"}`;

  const body = {
    contents: [
      {
        parts: [
          { text: prompt },
          { inlineData: { mimeType: 'image/jpeg', data: base64Jpg } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
    },
  };

  const candidates = await getFlashModelCandidates(GEMINI_API_KEY);
  const tryOrder = [...new Set([GEMINI_MODEL, ...candidates])].slice(0, 5);

  let lastErr = '';
  for (const modelName of tryOrder) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': GEMINI_API_KEY,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12000),
      });

      if (res.ok) {
        if (modelName !== GEMINI_MODEL) {
          console.log(`[INFO] Da tu dong chuyen sang model on dinh: ${modelName}`);
          GEMINI_MODEL = modelName;
        }
        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        const usage = data?.usageMetadata || {};
        return {
          decision: JSON.parse(rawText),
          usage: {
            promptTokens: usage.promptTokenCount || 0,
            outputTokens: usage.candidatesTokenCount || 0,
            totalTokens: usage.totalTokenCount || 0,
          },
        };
      }

      lastErr = `Gemini API ${res.status} (${modelName}): ${(await res.text()).slice(0, 220)}`;
      if (res.status === 404 || res.status === 429 || res.status === 503) {
        await sleep(400);
        continue;
      }
      throw new Error(lastErr);
    } catch (err) {
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        lastErr = `Timeout 12s (${modelName})`;
        continue;
      }
      throw err;
    }
  }

  throw new Error(lastErr || 'Tat ca model Flash deu dang ban.');
}

function findFfmpeg() {
  const wingetPath =
    'C:\\Users\\Admin\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg.Shared_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build-shared\\bin\\ffmpeg.exe';
  if (fs.existsSync(wingetPath)) return wingetPath;
  return 'ffmpeg';
}

// Thu nho anh gui Vision API ve 504x768 (1 o = 258 token thay vi 516 token) + tao buffer xam 32x48 de kiem tra doi khung hinh
function prepareFrameForVision(jpgBuffer, tmpApiJpgPath) {
  try {
    const grayBuf = execFileSync(
      findFfmpeg(),
      [
        '-y',
        '-loglevel',
        'error',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        '-i',
        'pipe:0',
        '-filter_complex',
        '[0:v]split=2[a][b];[a]scale=504:768[out1];[b]scale=32:48,format=gray[out2]',
        '-map',
        '[out1]',
        '-q:v',
        '5',
        tmpApiJpgPath,
        '-map',
        '[out2]',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { input: jpgBuffer }
    );
    const resizedBuf = fs.readFileSync(tmpApiJpgPath);
    return { apiBase64: resizedBuf.toString('base64'), grayBuf };
  } catch {
    return { apiBase64: jpgBuffer.toString('base64'), grayBuf: null };
  }
}

function computeGameAreaMae(prevGray, currGray) {
  if (!prevGray || !currGray || prevGray.length !== 1536 || currGray.length !== 1536) return null;
  // Bo 3 dong dau (3*32 = 96 pixel) tuong ung thanh cong game phia tren
  let sum = 0;
  const start = 96;
  for (let i = start; i < 1536; i += 1) {
    sum += Math.abs(currGray[i] - prevGray[i]);
  }
  return sum / (1536 - start);
}

async function captureGrayOnly(page) {
  try {
    const buf = await page.screenshot({ type: 'jpeg', quality: 50 });
    return execFileSync(
      findFfmpeg(),
      ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-i', 'pipe:0', '-vf', 'scale=32:48,format=gray', '-f', 'rawvideo', 'pipe:1'],
      { input: buf }
    );
  } catch {
    return null;
  }
}

// Canh man hinh moi 1000ms bang CPU (0 token): thay bien dong lon (popup/hoan thanh/doi canh) la thuc day bam ngay
async function smartWaitDuringCombat(page, totalWaitMs, baselineGray, runEndMs) {
  const sliceMs = 1000;
  let waited = 0;
  while (waited < totalWaitMs && Date.now() < runEndMs) {
    const stepWait = Math.min(sliceMs, totalWaitMs - waited, Math.max(50, runEndMs - Date.now()));
    await sleep(stepWait);
    waited += stepWait;
    if (waited >= totalWaitMs || Date.now() >= runEndMs) break;
    const currGray = await captureGrayOnly(page);
    const mae = computeGameAreaMae(baselineGray, currGray);
    if (mae !== null && mae >= 14.0) {
      console.log(`[WAKEUP] Phat hien thay doi lon tren man hinh (MAE=${mae.toFixed(1)}) sau ${(waited / 1000).toFixed(1)}s -> goi AI ngay!`);
      return true;
    }
  }
  return false;
}

// ---------- Main ----------
async function main() {
  const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runDir = path.join(ROOT_DIR, 'runs', runId);
  const shotsDir = path.join(runDir, 'screenshots');
  const rawVideoDir = path.join(runDir, 'raw_video');
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  fs.mkdirSync(shotsDir, { recursive: true });
  fs.mkdirSync(rawVideoDir, { recursive: true });

  console.log(`[1/4] [v3.6] Khoi dong trinh duyet (${BROWSER_CHANNEL}) voi profile co lap: ${PROFILE_DIR} (Gioi han an toan: ${MAX_RPM} RPM)`);
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: BROWSER_CHANNEL,
    headless: false,
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    recordVideo: { dir: rawVideoDir, size: VIEWPORT },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  let activePage = context.pages()[0] || (await context.newPage());
  context.on('page', async (newPage) => {
    try {
      await newPage.waitForLoadState('domcontentloaded', { timeout: 15000 });
    } catch {}
    activePage = newPage;
    console.log(`[INFO] Phat hien tab moi, tu dong chuyen sang: ${newPage.url()}`);
  });

  console.log(`[2/4] Dang mo URL: ${GAME_URL}`);
  await activePage.goto(GAME_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

  if (!AUTO_START) {
    await waitForEnter(
      `\n>>> Neu can dang nhap / chon game, hay thao tac xong trong cua so trinh duyet.\n` +
        `>>> Khi man hinh game (VD: Server / Bat dau game) da san sang, nhan ENTER tai day de bat dau test ${Math.round(DURATION_SECONDS / 60)} phut: `
    );
  } else {
    await sleep(4000);
  }

  // Luon chon tab moi nhat dang mo (phong truong hop login/choi ngay mo ra tab thu 2)
  const openPages = context.pages().filter((p) => !p.isClosed());
  if (openPages.length > 0) {
    activePage = openPages[openPages.length - 1];
    await activePage.bringToFront().catch(() => {});
  }
  const targetLabel = TARGET_LEVEL > 0 ? ` hoac dat Lv.${TARGET_LEVEL}` : '';
  console.log(`[3/4] Bat dau Auto-Play tren tab: ${activePage.url()} (Dung sau ${DURATION_SECONDS}s${targetLabel})...`);
  const tmpApiJpgPath = path.join(runDir, '_tmp_vision_504x768.jpg');
  const startMs = Date.now();
  const runEndMs = startMs + DURATION_SECONDS * 1000;
  const logs = [];
  const recentClicks = [];
  const apiCallTimestamps = [];
  const cooldownSpots = [];
  let lastOpenedFeatureSpot = null;
  let lastActionDesc = '';
  let maxLevelSeen = 0;
  let stopReason = 'time_limit';
  let step = 0;
  let prevGray = null;
  let lastActionWasWait = false;
  let consecutiveSkips = 0;
  let questStallClicks = 0;
  let redDotSweepUntilMs = 0;
  let apiCalls = 0;
  let skippedCalls = 0;
  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;

  try {
    while (true) {
      step += 1;
      const elapsedSec = (Date.now() - startMs) / 1000;
      if (elapsedSec >= DURATION_SECONDS) {
        stopReason = `Dat moc thoi gian ${DURATION_SECONDS}s (${(DURATION_SECONDS / 60).toFixed(1)} phut)`;
        break;
      }

      const latestPages = context.pages().filter((p) => !p.isClosed());
      if (latestPages.length > 0 && latestPages[latestPages.length - 1] !== activePage) {
        activePage = latestPages[latestPages.length - 1];
        await activePage.bringToFront().catch(() => {});
      }

      const jpgBuffer = await activePage.screenshot({ type: 'jpeg', quality: 82 });

      // Luu anh cac moc quan trong (buoc 1, moi 15 buoc, va cuoi) o do net goc 600x914
      if (step === 1 || step % 15 === 0) {
        fs.writeFileSync(path.join(shotsDir, `step_${String(step).padStart(3, '0')}.jpg`), jpgBuffer);
      }

      const { apiBase64, grayBuf } = prepareFrameForVision(jpgBuffer, tmpApiJpgPath);
      const mae = computeGameAreaMae(prevGray, grayBuf);
      prevGray = grayBuf;

      // Bo qua goi API neu dang o che do cho (combat/loading) va man hinh it bien dong (noi len 11.5 cho hieu ung combat)
      if (lastActionWasWait && mae !== null && mae < 11.5 && consecutiveSkips < 2) {
        skippedCalls += 1;
        consecutiveSkips += 1;
        const skipEntry = {
          step,
          elapsedSec: Number(elapsedSec.toFixed(1)),
          state: 'combat',
          detected_level: maxLevelSeen || null,
          action: 'wait_skip',
          x: null,
          y: null,
          reason: `Man hinh it thay doi (MAE=${mae.toFixed(1)}), bo qua goi API de tiet kiem token`,
        };
        logs.push(skipEntry);
        console.log(`[${skipEntry.elapsedSec}s | Step ${step}] SKIP API (MAE=${mae.toFixed(1)}) -> canh man hinh 1s/lan`);
        const woke = await smartWaitDuringCombat(activePage, Math.max(STEP_INTERVAL_MS, 4000), grayBuf, runEndMs);
        if (woke) lastActionWasWait = false;
        continue;
      }
      consecutiveSkips = 0;

      // Kiem tra kich hoat che do Quet Cham Do hoac ngoai le ket (A-A-A hoac vong lap 2 buoc A-B-A-B)
      let modeHint = '';
      let loopWarning = false;
      const isSameSpot = (a, b) => Math.abs(a.x - b.x) <= 18 && Math.abs(a.y - b.y) <= 18;
      if (recentClicks.length >= 4) {
        const last4 = recentClicks.slice(-4);
        const ababLoop =
          isSameSpot(last4[0], last4[2]) &&
          isSameSpot(last4[1], last4[3]) &&
          !isSameSpot(last4[0], last4[1]) &&
          last4.every((c) => c.state !== 'quest_bar');
        if (ababLoop) {
          loopWarning = true;
          modeHint = `VÒNG LẶP 2 BƯỚC (A-B-A-B): Bạn đang bấm nút nâng cấp bị thiếu nguyên liệu nên cứ mở bảng Mua vật phẩm rồi đóng X lặp đi lặp lại! KHÔNG bấm nút nâng cấp đó nữa -> HÃY BẤM X / TRỞ VỀ THOÁT HẲN TÍNH NĂNG NÀY RA MÀN HÌNH CHÍNH NGAY!`;
        }
      }
      if (!loopWarning && recentClicks.length >= 3) {
        const tail3 = recentClicks.slice(-3);
        const sameSpot3 = tail3.every((c) => isSameSpot(c, tail3[0]) && c.state !== 'quest_bar');
        if (sameSpot3) {
          loopWarning = true;
          modeHint = `NGOẠI LỆ KẸT >= 3 LẦN: Bạn vừa bấm (${tail3[0].x}, ${tail3[0].y}) 3 lần liên tiếp mà không qua bước (nút có thể bị XÁM MÀU/vô hiệu). KHÔNG BẤM NỮA -> BẮT BUỘC bấm nút X / Trở về để ĐÓNG tính năng này ngay!`;
        }
      }
      if (!loopWarning && Date.now() < redDotSweepUntilMs) {
        modeHint =
          'CHẾ ĐỘ QUÉT CHẤM ĐỎ ĐANG BẬT (nhưng vẫn THUA NPC hướng dẫn nếu có vòng vàng!): Hãy mở icon có CHẤM ĐỎ để nâng cấp tới khi hết chấm đỏ, thoát ra tìm icon chấm đỏ khác.';
      }
      // Them danh sach cac cham do / nut vua khong co phan ung trong 60s de AI chuyen sang cham do khac
      const nowCooldown = Date.now();
      for (let i = cooldownSpots.length - 1; i >= 0; i -= 1) {
        if (cooldownSpots[i].untilMs <= nowCooldown) cooldownSpots.splice(i, 1);
      }
      if (cooldownSpots.length > 0) {
        const listStr = cooldownSpots.map((s) => `(${s.x},${s.y})`).join(', ');
        modeHint = `${modeHint ? modeHint + ' ' : ''}TRÁNH BẤM LẠI các vị trí vừa không phản ứng/vừa thoát trong 60s: ${listStr} -> hãy bấm Trở về (nếu đang ở trong bảng) hoặc chuyển sang CHẤM ĐỎ KHÁC!`;
      }

      // Bo giu nhip RPM: dam bao khong vuot MAX_RPM (mac dinh 13 luot / 60s) de tranh bao do Free Tier
      if (MAX_RPM > 0) {
        while (true) {
          const now = Date.now();
          while (apiCallTimestamps.length > 0 && now - apiCallTimestamps[0] >= 60000) {
            apiCallTimestamps.shift();
          }
          if (apiCallTimestamps.length < MAX_RPM || now >= runEndMs) break;
          const waitMs = Math.min(apiCallTimestamps[0] + 60300 - now, Math.max(100, runEndMs - now));
          console.log(`[RPM GUARD] Giu nhip <= ${MAX_RPM} RPM (cho ${(waitMs / 1000).toFixed(1)}s)...`);
          await sleep(waitMs);
        }
        if (Date.now() >= runEndMs) {
          stopReason = `Dat moc thoi gian ${DURATION_SECONDS}s (${(DURATION_SECONDS / 60).toFixed(1)} phut)`;
          break;
        }
      }

      let decision;
      let usage = { promptTokens: 0, outputTokens: 0, totalTokens: 0 };
      try {
        apiCallTimestamps.push(Date.now());
        const result = await askGeminiNextAction(apiBase64, elapsedSec, lastActionDesc, modeHint);
        decision = result.decision;
        usage = result.usage;
        apiCalls += 1;
        totalPromptTokens += usage.promptTokens;
        totalOutputTokens += usage.outputTokens;
        totalTokens += usage.totalTokens;
      } catch (err) {
        console.error(`[Step ${step}] Loi goi Vision API: ${err.message}`);
        logs.push({ step, elapsedSec: Number(elapsedSec.toFixed(1)), error: err.message });
        await sleep(STEP_INTERVAL_MS);
        continue;
      }

      if (typeof decision.detected_level === 'number' && decision.detected_level > maxLevelSeen) {
        maxLevelSeen = decision.detected_level;
      }

      if (TARGET_LEVEL > 0 && maxLevelSeen >= TARGET_LEVEL) {
        fs.writeFileSync(path.join(shotsDir, `final_lv${maxLevelSeen}.jpg`), jpgBuffer);
        stopReason = `Dat cap do muc tieu Lv.${maxLevelSeen}`;
        logs.push({ step, elapsedSec: Number(elapsedSec.toFixed(1)), ...decision, tokens: usage.totalTokens });
        console.log(`[STOP] ${stopReason}`);
        break;
      }

      // Theo doi trang thai nhiem vu chinh bi chan (>= 5 lan bam khong doi hoac co thong bao vuot ai/dat cap)
      const reasonText = (decision.reason || '').toLowerCase();
      const isQuestBlockedMsg =
        decision.state === 'quest_blocked' ||
        /vượt ải|đạt ải|đạt level|đạt cấp|chưa mở|mở ở cấp|cấp .* mở/i.test(reasonText);

      if (decision.state === 'quest_bar') {
        questStallClicks += 1;
      } else if (decision.state !== 'combat') {
        questStallClicks = 0;
      }

      if (isQuestBlockedMsg || questStallClicks >= 5) {
        if (Date.now() >= redDotSweepUntilMs) {
          console.log(
            `[MODE] Chuyen sang QUET CHAM DO nang trang bi (ly do: ${isQuestBlockedMsg ? 'Thong bao vuot ai/level' : 'Bam Chinh Tuyen 5 lan khong phan ung'})`
          );
        }
        redDotSweepUntilMs = Date.now() + 55000;
        questStallClicks = 0;
        recentClicks.length = 0;
      }

      if (decision.state === 'red_dot_done') {
        redDotSweepUntilMs = 0;
        console.log('[MODE] Da quet het cham do -> quay lai luong Nhiem vu / Pho ban');
      }

      let pixelX = null;
      let pixelY = null;
      let burstUsed = 1;
      if (decision.action === 'click' && typeof decision.x_norm === 'number' && typeof decision.y_norm === 'number') {
        lastActionWasWait = false;
        pixelX = Math.max(5, Math.min(VIEWPORT.width - 5, Math.round((decision.x_norm / 1000) * VIEWPORT.width)));
        pixelY = Math.max(65, Math.min(VIEWPORT.height - 5, Math.round((decision.y_norm / 1000) * VIEWPORT.height)));
        recentClicks.push({ x: pixelX, y: pixelY, state: decision.state });
        if (recentClicks.length > 8) recentClicks.shift();

        // Chi bam lien tuc khi la nut nang cap co cham do va KHONG phai Mac nhanh / tab dieu huong
        const isQuickEquipOrTab = /mặc nhanh|sang tab|chuyển sang tab|icon/i.test(decision.reason || '');
        const requestedRepeats =
          decision.state === 'upgrade_red_dot' && !loopWarning && !isQuickEquipOrTab
            ? Math.max(1, Math.min(6, Number(decision.repeat_clicks || 5)))
            : 1;
        burstUsed = requestedRepeats;

        // Ghi nhan icon vua mo tinh năng o menu duoi de tranh quay lai ngay khi thoat
        if (decision.state === 'upgrade' && pixelY > 780 && pixelX < 460) {
          lastOpenedFeatureSpot = { x: pixelX, y: pixelY };
        }
        if (/trở về|thoát|đóng giao diện/i.test(decision.reason || '') && lastOpenedFeatureSpot) {
          cooldownSpots.push({ x: lastOpenedFeatureSpot.x, y: lastOpenedFeatureSpot.y, untilMs: Date.now() + 60000 });
          lastOpenedFeatureSpot = null;
        }

        const countBefore = context.pages().length;
        for (let b = 0; b < requestedRepeats; b += 1) {
          await activePage.mouse.click(pixelX, pixelY);
          if (b < requestedRepeats - 1) await sleep(280);
        }

        // Kiem tra phan ung hinh anh ngay sau khi bam lien tuc (hoac bam cham do) -> khong doi hinh thi dua vao cooldown & bao tro ve
        if (requestedRepeats > 1 && grayBuf) {
          await sleep(350);
          const afterBurstGray = await captureGrayOnly(activePage);
          const burstMae = computeGameAreaMae(grayBuf, afterBurstGray);
          if (burstMae !== null && burstMae < 3.5) {
            console.log(`[NO CHANGE] Bam x${requestedRepeats} tai (${pixelX},${pixelY}) khong doi hinh (MAE=${burstMae.toFixed(1)}) -> bo qua & chuyen cham do khac / tro ve!`);
            cooldownSpots.push({ x: pixelX, y: pixelY, untilMs: Date.now() + 60000 });
            if (lastOpenedFeatureSpot) {
              cooldownSpots.push({ x: lastOpenedFeatureSpot.x, y: lastOpenedFeatureSpot.y, untilMs: Date.now() + 60000 });
              lastOpenedFeatureSpot = null;
            }
          }
        }

        if (/chơi ngay/i.test(decision.reason || '')) {
          await sleep(4000);
          const pagesAfter = context.pages().filter((p) => !p.isClosed());
          if (pagesAfter.length > countBefore) {
            activePage = pagesAfter[pagesAfter.length - 1];
            await activePage.bringToFront().catch(() => {});
          }
        }
      } else {
        lastActionWasWait = true;
      }

      if (decision.uncertain_note) {
        console.warn(`[CANH BAO PHAN VAN | Step ${step}] ${decision.uncertain_note}`);
      }

      lastActionDesc = `${decision.action} (${pixelX},${pixelY}${burstUsed > 1 ? ` x${burstUsed}` : ''}) - ${decision.reason}`;
      const entry = {
        step,
        elapsedSec: Number(elapsedSec.toFixed(1)),
        state: decision.state,
        detected_level: decision.detected_level,
        action: decision.action,
        x: pixelX,
        y: pixelY,
        repeat: burstUsed,
        uncertain_note: decision.uncertain_note || null,
        tokens: usage.totalTokens,
        reason: decision.reason,
      };
      logs.push(entry);
      console.log(
        `[${entry.elapsedSec}s | Step ${step} | Lv:${entry.detected_level ?? '?'} | ${usage.totalTokens} tok] ${entry.state} -> ${entry.action} (${pixelX ?? '-'}, ${pixelY ?? '-'}${burstUsed > 1 ? ` x${burstUsed}` : ''}): ${entry.reason}`
      );

      // Nhip nghi thong minh cho chay 10 phut ben bi:
      // - tutorial_ring / quest_bar / dialogue / upgrade_red_dot: 600-800ms
      // - side_quest / upgrade: 1200ms
      // - combat (wait): ngu toi da 4000ms nhung kiem tra man hinh moi 1000ms (0 token), thay bien dong la bam ngay
      if (decision.action === 'wait') {
        const woke = await smartWaitDuringCombat(activePage, Math.max(STEP_INTERVAL_MS, 4000), grayBuf, runEndMs);
        if (woke) lastActionWasWait = false;
      } else {
        let delayMs = STEP_INTERVAL_MS;
        if (decision.state === 'upgrade_red_dot') {
          delayMs = 600;
        } else if (decision.state === 'tutorial_ring' || decision.state === 'quest_bar' || decision.state === 'dialogue') {
          delayMs = 800;
        } else if (decision.state === 'side_quest' || decision.state === 'upgrade' || decision.state === 'quest_blocked' || decision.state === 'red_dot_done') {
          delayMs = 1100;
        }
        await sleep(delayMs);
      }
    }
  } finally {
    try {
      if (fs.existsSync(tmpApiJpgPath)) fs.unlinkSync(tmpApiJpgPath);
    } catch {}
    try {
      const finalPng = await activePage.screenshot({ type: 'png' });
      fs.writeFileSync(path.join(shotsDir, 'final.png'), finalPng);
    } catch {}
    const totalElapsed = ((Date.now() - startMs) / 1000).toFixed(1);

    const videoObj = activePage.video();
    await context.close();

    console.log(`[4/4] Dang dong goi video & bao cao vao: ${runDir}`);
    let srcWebm = null;
    try {
      if (videoObj) srcWebm = await videoObj.path();
    } catch {}
    if (!srcWebm || !fs.existsSync(srcWebm)) {
      const webmFiles = fs
        .readdirSync(rawVideoDir)
        .filter((f) => f.endsWith('.webm'))
        .map((f) => ({ path: path.join(rawVideoDir, f), size: fs.statSync(path.join(rawVideoDir, f)).size }))
        .sort((a, b) => b.size - a.size);
      if (webmFiles.length > 0) srcWebm = webmFiles[0].path;
    }

    let mp4Path = null;
    if (srcWebm && fs.existsSync(srcWebm)) {
      mp4Path = path.join(runDir, 'gameplay_test.mp4');
      try {
        execFileSync(
          findFfmpeg(),
          ['-y', '-i', srcWebm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4Path],
          { stdio: 'ignore' }
        );
        console.log(`[OK] Da xuat video MP4: ${mp4Path}`);
      } catch (e) {
        console.warn(`[WARN] Khong chuyen duoc sang MP4 (${e.message}). Video goc van nam o: ${srcWebm}`);
        mp4Path = srcWebm;
      }
    } else {
      console.warn('[WARN] Khong tim thay file video webm.');
    }

    fs.writeFileSync(path.join(runDir, 'steps_log.json'), JSON.stringify(logs, null, 2), 'utf8');
    const uncertainItems = logs.filter((l) => l.uncertain_note);
    const summaryMd = [
      `# Kết Quả Test Autoplay Tutorial`,
      `- **URL**: ${GAME_URL}`,
      `- **Model Vision**: ${GEMINI_MODEL}`,
      `- **Thời gian chạy**: ${totalElapsed}s`,
      `- **Level cao nhất ghi nhận**: ${maxLevelSeen || 'Chưa đọc được'}`,
      `- **Lý do dừng**: ${stopReason}`,
      `- **Tổng số bước**: ${logs.length} (Gọi API: ${apiCalls} | Bỏ qua nhờ Frame-Diff: ${skippedCalls})`,
      `- **Tổng Token thực tế**: ${totalTokens.toLocaleString()} (Input: ${totalPromptTokens.toLocaleString()} | Output: ${totalOutputTokens.toLocaleString()})`,
      `- **Video (600x914)**: ${mp4Path || 'Không có'}`,
      '',
      ...(uncertainItems.length > 0
        ? [
            `## Các điểm AI phân vân cần bạn kiểm tra`,
            ...uncertainItems.map((u) => `- \`${u.elapsedSec}s\` [Step ${u.step}]: ${u.uncertain_note}`),
            '',
          ]
        : []),
      `## Chi tiết các bước`,
      ...logs.map(
        (l) =>
          `- \`${l.elapsedSec}s\` [Step ${l.step} | Lv:${l.detected_level ?? '?'}${l.tokens ? ` | ${l.tokens} tok` : ''}] **${l.state}** → \`${l.action}\` (${l.x ?? '-'}, ${l.y ?? '-'}${l.repeat > 1 ? ` x${l.repeat}` : ''}): ${l.reason || l.error}`
      ),
    ].join('\n');
    fs.writeFileSync(path.join(runDir, 'report.md'), summaryMd, 'utf8');
    console.log(`[DONE] Bao cao da luu tai: ${path.join(runDir, 'report.md')}`);
  }
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
