import { getGameRunFolderSlug, loadGameHistory, loadGameMemory, formatDeadZonesForPrompt,
  summarizeHistoryForPrompt, appendGameHistory, recordPersistentDeadZones } from './memory.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chromium } from 'playwright-core';
import { GENRE_PRESETS, PROFILE_DIR, RUNS_DIR, appendLearnedNotes, getViewport, refineLearnedNotes } from './config.mjs';
import {
  AdbVideoRecorder,
  captureMuMuScreen,
  clearInputMuMu,
  connectMuMuAndListDevices,
  findAdbExecutable,
  isImeVisibleMuMu,
  launchPackage,
  pressBackMuMu,
  sendEnterMuMu,
  swipeMuMu,
  tapMuMu,
  tapBurstMuMu,
  typeTextMuMu,
} from './adb.mjs';
import {
  captureGrayOnly,
  computeGameAreaMae,
  computeGrayFromBuffer,
  convertWebmToMp4,
  findFfmpeg,
  prepareFrameForVision,
} from './media.mjs';
import {
  analyzeRunForFeedback,
  askGeminiGiftcodeAction,
  askGeminiGiftcodePostClaim,
  askGeminiNextAction,
} from './vision.mjs';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const MOVE_DIR_MAP = {
  up: { label: 'up', dx: 0, dy: -1, keys: ['ArrowUp', 'KeyW'] },
  down: { label: 'down', dx: 0, dy: 1, keys: ['ArrowDown', 'KeyS'] },
  left: { label: 'left', dx: -1, dy: 0, keys: ['ArrowLeft', 'KeyA'] },
  right: { label: 'right', dx: 1, dy: 0, keys: ['ArrowRight', 'KeyD'] },
  up_left: { label: 'up_left', dx: -0.707, dy: -0.707, keys: ['ArrowUp', 'ArrowLeft'] },
  up_right: { label: 'up_right', dx: 0.707, dy: -0.707, keys: ['ArrowUp', 'ArrowRight'] },
  down_left: { label: 'down_left', dx: -0.707, dy: 0.707, keys: ['ArrowDown', 'ArrowLeft'] },
  down_right: { label: 'down_right', dx: 0.707, dy: 0.707, keys: ['ArrowDown', 'ArrowRight'] },
};

const MOVE_DIR_ALIASES = {
  w: 'up',
  len: 'up',
  north: 'up',
  s: 'down',
  xuong: 'down',
  south: 'down',
  a: 'left',
  trai: 'left',
  west: 'left',
  d: 'right',
  phai: 'right',
  east: 'right',
  upleft: 'up_left',
  left_up: 'up_left',
  nw: 'up_left',
  upright: 'up_right',
  right_up: 'up_right',
  ne: 'up_right',
  downleft: 'down_left',
  left_down: 'down_left',
  sw: 'down_left',
  downright: 'down_right',
  right_down: 'down_right',
  se: 'down_right',
};

export function directionToVector(rawDir) {
  if (!rawDir) return null;
  const key = String(rawDir)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s-]+/g, '_');
  const resolved = MOVE_DIR_ALIASES[key] || key;
  return MOVE_DIR_MAP[resolved] || null;
}

function inferDirectionLabel(dx, dy) {
  if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return 'stay';
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI; // -180..180, 0=right, -90=up
  if (angle >= -22.5 && angle < 22.5) return 'right';
  if (angle >= 22.5 && angle < 67.5) return 'down_right';
  if (angle >= 67.5 && angle < 112.5) return 'down';
  if (angle >= 112.5 && angle < 157.5) return 'down_left';
  if (angle >= -67.5 && angle < -22.5) return 'up_right';
  if (angle >= -112.5 && angle < -67.5) return 'up';
  if (angle >= -157.5 && angle < -112.5) return 'up_left';
  return 'left';
}

export class KklAutoRunner extends EventEmitter {
  constructor() {
    super();
    this.status = 'idle'; // idle | waiting_login | running | paused | stopping | completed | error
    this.stopRequested = false;
    this.paused = false;
    this.botInputActive = false;
    this.lastBotInputAt = 0;
    this.readyPromiseResolve = null;
    this.context = null;
    this.activePage = null;
    this.snapshot = {
      status: 'idle',
      runId: null,
      runDir: null,
      elapsedSec: 0,
      durationSeconds: 300,
      level: null,
      currentState: '-',
      rpmCurrent: 0,
      maxRpm: 13,
      totalTokens: 0,
      apiCalls: 0,
      skippedCalls: 0,
      modelUsed: '-',
      platform: 'web',
      orientation: 'portrait',
      viewport: getViewport('portrait'),
      lastClick: null,
      latestFrame: null,
      mp4Path: null,
      reportPath: null,
      shotsDir: null,
      logs: [],
      uncertainItems: [],
      error: null,
    };
  }

  emitSnapshot(extra = {}) {
    Object.assign(this.snapshot, extra, { status: this.status });
    this.emit('update', { type: 'snapshot', data: this.getPublicState() });
  }

  getPublicState() {
    return { ...this.snapshot };
  }

  pushLog(entry) {
    this.snapshot.logs.unshift(entry);
    if (this.snapshot.logs.length > 120) this.snapshot.logs.pop();
    this.emit('update', { type: 'log', data: entry });
  }

  async runBotInput(fn) {
    this.botInputActive = true;
    try {
      return await fn();
    } finally {
      this.lastBotInputAt = Date.now();
      this.botInputActive = false;
    }
  }

  confirmReady() {
    if (this.readyPromiseResolve) {
      this.readyPromiseResolve();
      this.readyPromiseResolve = null;
    }
  }

  pause() {
    if (this.status === 'running') {
      this.paused = true;
      this.status = 'paused';
      this.emitSnapshot();
    }
  }

  resume() {
    if (this.status === 'paused') {
      this.paused = false;
      this.status = 'running';
      this.emitSnapshot();
    }
  }

  stop() {
    this.stopRequested = true;
    this.paused = false;
    if (this.readyPromiseResolve) {
      this.readyPromiseResolve();
      this.readyPromiseResolve = null;
    }
    if (this.status === 'running' || this.status === 'paused' || this.status === 'waiting_login') {
      this.status = 'stopping';
      this.emitSnapshot();
    }
  }

  async focusActivePage() {
    if (!this.context) {
      throw new Error('Chua co phien Chrome nao dang mo.');
    }
    const openPages = this.context.pages().filter((p) => !p.isClosed());
    if (openPages.length === 0) {
      throw new Error('Tab Chrome game da bi dong.');
    }
    if (!this.activePage || this.activePage.isClosed()) {
      this.activePage = openPages[openPages.length - 1];
    }
    const page = this.activePage;

    try {
      const cdp = await this.context.newCDPSession(page);
      try {
        const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
        if (windowId && bounds?.windowState === 'minimized') {
          await cdp.send('Browser.setWindowBounds', {
            windowId,
            bounds: { windowState: 'normal' },
          });
        }
      } finally {
        await cdp.detach().catch(() => {});
      }
    } catch {}

    await page.bringToFront().catch(() => {});
    await page.evaluate(() => {
      try {
        window.focus();
      } catch {}
    }).catch(() => {});

    if (process.platform === 'win32') {
      const pageTitle = await page.title().catch(() => '');
      const safeTitle = String(pageTitle || '').replace(/'/g, "''").trim();
      if (safeTitle) {
        const psScript = [
          "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32Focus { [DllImport(\"user32.dll\")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd); }'",
          `$t = '${safeTitle}'`,
          "Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like \"*$t*\" } | ForEach-Object { [Win32Focus]::ShowWindowAsync($_.MainWindowHandle, 9) | Out-Null; [Win32Focus]::SetForegroundWindow($_.MainWindowHandle) | Out-Null }",
        ].join('; ');
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], () => {});
      }
    }
    return { ok: true };
  }

  async smartWaitDuringCombat(getGrayFn, totalWaitMs, baselineGray, runEndMs, orientation, skipTopRows) {
    const sliceMs = 1000;
    let waited = 0;
    while (waited < totalWaitMs && Date.now() < runEndMs && !this.stopRequested) {
      while (this.paused && !this.stopRequested) await sleep(300);
      if (this.stopRequested) return false;
      const stepWait = Math.min(sliceMs, totalWaitMs - waited, Math.max(50, runEndMs - Date.now()));
      await sleep(stepWait);
      waited += stepWait;
      if (waited >= totalWaitMs || Date.now() >= runEndMs || this.stopRequested) break;
      const currGray = await getGrayFn();
      const mae = computeGameAreaMae(baselineGray, currGray, orientation, skipTopRows);
      if (mae !== null && mae >= 14.0) {
        return true;
      }
    }
    return false;
  }

  async start(runConfig) {
    if (this.status === 'running' || this.status === 'waiting_login' || this.status === 'paused') {
      throw new Error('Phien KKL Auto dang chay.');
    }

    const {
      apiKey,
      geminiApiKeys = apiKey ? [apiKey] : [],
      openaiApiKeys = [],
      openaiModel = 'gpt-4.1-mini',
      visionStrategy = 'auto_fallback',
      model,
      gameId = '',
      gameName,
      platform = 'web',
      gameUrl,
      adbPath: customAdbPath = '',
      adbDevice = '',
      packageName = '',
      orientation: initialOrientation = 'portrait',
      language = 'vi',
      genre = 'auto',
      allowDrag = false,
      aiNotes = '',
      learnedNotes = '',
      researchNotes = '',
      sessionGoal = 'both',
      durationSeconds,
      targetLevel,
      targetPower,
      stepIntervalMs,
      maxRpm,
      browserChannel,
      modules,
      skipLoginWait,
    } = runConfig;
    const normalizedGoal = ['level', 'power', 'both'].includes(sessionGoal) ? sessionGoal : 'both';
    const parsedTargetLevel = Number(targetLevel || 0) || 0;
    const parsedTargetPower = Number(targetPower || 0) || 0;

    if (geminiApiKeys.length === 0 && openaiApiKeys.length === 0) {
      throw new Error('Chua co GEMINI_API_KEY hoac OPENAI_API_KEY trong file .env');
    }

    const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const gameSlug = getGameRunFolderSlug(gameId, gameName);
    const priorHistory = loadGameHistory(gameSlug);
    const gameMemory = loadGameMemory(gameSlug);
    const deadZonesHint = formatDeadZonesForPrompt(gameMemory.deadZones);
    let loopWarningCount = 0;
    const sessionDeadZoneCandidates = [];
    function rememberSpot({ x, y }, kind, label) {
      sessionDeadZoneCandidates.push({
        xNorm: Math.round(x / viewport.width * 1000),
        yNorm: Math.round(y / viewport.height * 1000),
        kind, label,
      });
    }
    const runDir = path.join(RUNS_DIR, gameSlug, runId);
    const shotsDir = path.join(runDir, 'screenshots');
    const interventionsDir = path.join(runDir, 'interventions');
    const rawVideoDir = path.join(runDir, 'raw_video');
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    fs.mkdirSync(shotsDir, { recursive: true });
    fs.mkdirSync(interventionsDir, { recursive: true });
    fs.mkdirSync(rawVideoDir, { recursive: true });

    let orientation = initialOrientation;
    let viewport = getViewport(orientation);
    const isMuMu = platform === 'mumu';
    const skipTopRows = !isMuMu;

    this.stopRequested = false;
    this.paused = false;
    this.snapshot = {
      status: 'waiting_login',
      runId,
      runDir,
      gameId,
      gameName: gameName || 'Game',
      elapsedSec: 0,
      durationSeconds,
      sessionGoal: normalizedGoal,
      targetLevel: parsedTargetLevel,
      targetPower: parsedTargetPower,
      level: null,
      startLevel: null,
      levelDelta: null,
      power: null,
      startPower: null,
      powerDelta: null,
      currentState: isMuMu ? 'Đang kết nối MuMu (ADB)' : 'Đang mở game',
      rpmCurrent: 0,
      maxRpm,
      totalTokens: 0,
      apiCalls: 0,
      skippedCalls: 0,
      modelUsed: model,
      platform,
      orientation,
      viewport,
      lastClick: null,
      latestFrame: null,
      mp4Path: null,
      reportPath: null,
      postRunFeedback: null,
      shotsDir,
      logs: [],
      uncertainItems: [],
      error: null,
    };
    this.status = 'waiting_login';
    this.emitSnapshot();

    const modelRef = {
      current: model,
      geminiApiKeys,
      openaiApiKeys,
      openaiModel,
      visionStrategy,
      maxRpm,
      turnCounter: 0,
    };
    let lastModelUsed = model;
    const tmpApiJpgPath = path.join(runDir, '_tmp_vision_resized.jpg');
    const fullLogs = [];
    const humanInterventions = [];
    let latestFrameBuf = null;
    let reusableFrame = null;
    let lastMissedClick = null;
    let checkedClicksTotal = 0;
    let missedClicksTotal = 0;
    let lastHumanEventAt = 0;
    const recentClicks = [];
    const apiCallTimestamps = [];
    const cooldownSpots = [];
    let lastOpenedFeatureSpot = null;
    let lastActionDesc = '';
    let maxLevelSeen = 0;
    let startLevel = null;
    let endLevel = null;
    let maxPowerSeen = 0;
    let startPower = null;
    let endPower = null;
    const growthEvents = [];
    const actionCounts = {
      quest_bar: 0,
      upgrade: 0,
      side_quest: 0,
      event_claim: 0,
      dialogue: 0,
      tutorial_ring: 0,
      combat: 0,
      popup_close: 0,
      wait_skip: 0,
    };
    let stopReason = 'time_limit';
    let step = 0;
    let prevGray = null;
    let lastActionWasWait = false;
    let consecutiveSkips = 0;
    const activeModules = Array.isArray(modules) ? modules : [];
    const enabledModules = activeModules.filter((m) => m && m.enabled);
    const disabledModules = activeModules.filter((m) => m && !m.enabled);
    const isModEnabled = (id) => enabledModules.some((m) => m.id === id);
    const mainQuestEnabled = isModEnabled('main_quest');
    const upgradeEnabled = isModEnabled('upgrade_power');
    const dungeonEnabled = isModEnabled('dungeon_boss');
    const eventEnabled = isModEnabled('claim_events');
    const shopEnabled = isModEnabled('scout_shop');
    const altModules = enabledModules.filter((m) => m.id !== 'main_quest');
    const prioritySummary = [
      enabledModules.length > 0
        ? enabledModules.map((m, i) => `#${i + 1} ${m.title || m.id}`).join(' > ')
        : 'Không bật mục nào (chỉ Tutorial/Note)',
      ...(disabledModules.length > 0 ? [`Tắt: ${disabledModules.map((m) => m.title || m.id).join(', ')}`] : []),
    ].join(' | ');
    let disabledModuleGuardHint = '';
    const isRoguelikeMode =
      GENRE_PRESETS[genre]?.realtimeAction === true ||
      Boolean(allowDrag) ||
      /roguelike|joystick|né\s*(chiêu|skill|đạn)|lên\s*xuống\s*qua\s*lại|di\s*chuyển|wasd|mũi\s*tên/i.test(
        aiNotes || ''
      );
    const canDragOrMove = Boolean(allowDrag) || isRoguelikeMode;
    const preferKeyboardMove =
      !isMuMu && /\b(wasd|bàn phím|keyboard|arrow keys|phím mũi tên)\b/i.test(aiNotes || '');
    let lastJoystickNorm = { x: 500, y: orientation === 'landscape' ? 760 : 790 };
    let lastDecisionState = '';
    const recentMoves = [];
    let upStreak = 0;
    let questStallClicks = 0;
    let redDotSweepUntilMs = 0;
    let altModuleUntilMs = 0;
    let totalPromptTokens = 0;
    let totalOutputTokens = 0;
    let totalTokens = 0;
    let apiCalls = 0;
    let skippedCalls = 0;
    let startMs = Date.now();

    let adbExec = '';
    let targetDevice = '';
    let adbRecorder = null;
    let lastCapturedBuf = null;

    try {
      if (isMuMu) {
        adbExec = findAdbExecutable(customAdbPath);
        const devices = connectMuMuAndListDevices(adbExec).filter((d) => d.status === 'device');
        if (devices.length === 0) {
          throw new Error('Khong tim thay thiet bi MuMu nao qua ADB. Hay mo MuMu Player truoc roi bam Do MuMu.');
        }
        targetDevice =
          adbDevice && devices.some((d) => d.id === adbDevice) ? adbDevice : devices[0].id;
        if (packageName) {
          try {
            launchPackage(adbExec, targetDevice, packageName);
            await sleep(2500);
          } catch {}
        }
        const initialCap = captureMuMuScreen(adbExec, targetDevice);
        lastCapturedBuf = initialCap.pngBuffer;
        if (initialCap.dims) {
          viewport = initialCap.dims;
          orientation = viewport.width >= viewport.height ? 'landscape' : 'portrait';
        }
        const initPreview = prepareFrameForVision(initialCap.pngBuffer, tmpApiJpgPath, orientation);
        this.emitSnapshot({
          orientation,
          viewport,
          latestFrame: `data:image/jpeg;base64,${initPreview.apiBase64}`,
          currentState: `Đã kết nối MuMu (${targetDevice})`,
        });
      } else {
        this.context = await chromium.launchPersistentContext(PROFILE_DIR, {
          channel: browserChannel || 'chrome',
          headless: false,
          viewport,
          deviceScaleFactor: 1,
          recordVideo: { dir: rawVideoDir, size: viewport },
          args: ['--disable-blink-features=AutomationControlled'],
        });

        await this.context
          .exposeFunction('__kklReportUserInput', (ev) => {
            try {
              if (!['running', 'paused'].includes(this.status)) return;
              if (this.botInputActive || Date.now() - this.lastBotInputAt < 280) return;
              if (!ev || humanInterventions.length >= 40) return;
              const nowMs = Date.now();
              if (nowMs - lastHumanEventAt < 180 && ev.kind !== 'key') return;
              lastHumanEventAt = nowMs;

              const idx = humanInterventions.length + 1;
              const sec = Number(((nowMs - startMs) / 1000).toFixed(1));
              const clampX = (v) =>
                typeof v === 'number' ? Math.max(0, Math.min(viewport.width, Math.round(v))) : null;
              const clampY = (v) =>
                typeof v === 'number' ? Math.max(0, Math.min(viewport.height, Math.round(v))) : null;
              const hx = clampX(ev.x);
              const hy = clampY(ev.y);
              const hToX = clampX(ev.toX);
              const hToY = clampY(ev.toY);
              const dir =
                ev.kind === 'drag' && hx != null && hy != null && hToX != null && hToY != null
                  ? inferDirectionLabel(hToX - hx, hToY - hy)
                  : null;

              let screenshotName = null;
              if (latestFrameBuf && idx <= 15) {
                screenshotName = `human_${String(idx).padStart(2, '0')}.jpg`;
                try {
                  fs.writeFileSync(path.join(interventionsDir, screenshotName), latestFrameBuf);
                } catch {
                  screenshotName = null;
                }
              }

              const rec = {
                id: `h${idx}`,
                stepAfter: step,
                elapsedSec: sec,
                screenState: lastDecisionState || (this.status === 'paused' ? 'paused' : 'unknown'),
                lastBotAction: lastActionDesc || 'Chưa có',
                kind: ev.kind || 'click',
                inIframe: Boolean(ev.inIframe),
                x: hx,
                y: hy,
                toX: hToX,
                toY: hToY,
                xNorm: ev.xNorm ?? null,
                yNorm: ev.yNorm ?? null,
                toXNorm: ev.toXNorm ?? null,
                toYNorm: ev.toYNorm ?? null,
                dir,
                holdMs: ev.holdMs ? Math.round(ev.holdMs) : null,
                key: ev.key || null,
                screenshotName,
              };
              humanInterventions.push(rec);

              const summaryTxt =
                rec.kind === 'drag'
                  ? `Bạn tự kéo tay (${rec.x},${rec.y})→(${rec.toX},${rec.toY}) [${rec.dir}] (${rec.holdMs || 0}ms)`
                  : rec.kind === 'key'
                  ? `Bạn tự bấm phím [${rec.key}]`
                  : `Bạn tự click tay (${rec.x},${rec.y})`;
              const logItem = {
                step,
                elapsedSec: sec,
                state: 'human_help',
                action: `manual_${rec.kind}`,
                x: rec.x,
                y: rec.y,
                to_x: rec.toX,
                to_y: rec.toY,
                move_dir: dir,
                hold_ms: rec.holdMs,
                tokens: 0,
                reason: `${summaryTxt} (màn hình: ${rec.screenState})`,
              };
              fullLogs.push(logItem);
              this.pushLog(logItem);
            } catch {}
          })
          .catch(() => {});

        await this.context
          .addInitScript(() => {
            if (window.__kklUserInputHooked) return;
            window.__kklUserInputHooked = true;
            const inIframe = window !== window.top;
            let downInfo = null;
            const watchedKeys = new Set([
              'ArrowUp',
              'ArrowDown',
              'ArrowLeft',
              'ArrowRight',
              'KeyW',
              'KeyA',
              'KeyS',
              'KeyD',
              'Space',
              'Enter',
              'Escape',
            ]);

            window.addEventListener(
              'pointerdown',
              (e) => {
                if (!e.isTrusted || (e.button !== undefined && e.button !== 0)) return;
                downInfo = { x: e.clientX, y: e.clientY, t: Date.now() };
              },
              true
            );

            window.addEventListener(
              'pointercancel',
              () => {
                downInfo = null;
              },
              true
            );

            window.addEventListener(
              'pointerup',
              (e) => {
                if (!e.isTrusted || !downInfo) return;
                const start = downInfo;
                downInfo = null;
                const w = Math.max(1, window.innerWidth || 1);
                const h = Math.max(1, window.innerHeight || 1);
                const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
                const holdMs = Date.now() - start.t;
                if (typeof window.__kklReportUserInput !== 'function') return;
                if (dist >= 18) {
                  window.__kklReportUserInput({
                    kind: 'drag',
                    inIframe,
                    x: start.x,
                    y: start.y,
                    toX: e.clientX,
                    toY: e.clientY,
                    xNorm: Math.round((start.x / w) * 1000),
                    yNorm: Math.round((start.y / h) * 1000),
                    toXNorm: Math.round((e.clientX / w) * 1000),
                    toYNorm: Math.round((e.clientY / h) * 1000),
                    holdMs,
                  });
                } else {
                  window.__kklReportUserInput({
                    kind: 'click',
                    inIframe,
                    x: e.clientX,
                    y: e.clientY,
                    xNorm: Math.round((e.clientX / w) * 1000),
                    yNorm: Math.round((e.clientY / h) * 1000),
                    holdMs,
                  });
                }
              },
              true
            );

            window.addEventListener(
              'keydown',
              (e) => {
                if (!e.isTrusted || e.repeat || !watchedKeys.has(e.code)) return;
                if (typeof window.__kklReportUserInput !== 'function') return;
                window.__kklReportUserInput({ kind: 'key', inIframe, key: e.code });
              },
              true
            );
          })
          .catch(() => {});

        this.activePage = this.context.pages()[0] || (await this.context.newPage());
        this.context.on('page', async (newPage) => {
          try {
            await newPage.waitForLoadState('domcontentloaded', { timeout: 15000 });
          } catch {}
          this.activePage = newPage;
        });

        await this.activePage.goto(gameUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
      }

      if (!skipLoginWait) {
        await new Promise((resolve) => {
          this.readyPromiseResolve = resolve;
        });
      } else {
        await sleep(3000);
      }

      if (this.stopRequested) {
        stopReason = 'Dung truoc khi bat dau';
      } else {
        if (isMuMu) {
          adbRecorder = new AdbVideoRecorder({
            adbPath: adbExec,
            deviceId: targetDevice,
            rawVideoDir,
            ffmpegPath: findFfmpeg(),
          });
          const recMode = adbRecorder.start();
          this.emitSnapshot({ currentState: `Đang chạy MuMu (${recMode})` });
        } else {
          const openPages = this.context.pages().filter((p) => !p.isClosed());
          if (openPages.length > 0) {
            this.activePage = openPages[openPages.length - 1];
            await this.activePage.bringToFront().catch(() => {});
          }
          this.emitSnapshot({ currentState: 'Đang chạy Auto-Play' });
        }

        this.status = 'running';
        startMs = Date.now();
        const runEndMs = startMs + durationSeconds * 1000;
        const initChecklistEntry = {
          step: 0,
          elapsedSec: 0,
          state: 'config_check',
          detected_level: null,
          action: 'init',
          x: null,
          y: null,
          tokens: 0,
          reason: `Checklist phiên mới: ${prioritySummary}`,
        };
        fullLogs.push(initChecklistEntry);
        this.pushLog(initChecklistEntry);

        const getGrayForWakeup = async () => {
          if (isMuMu) {
            try {
              const cap = captureMuMuScreen(adbExec, targetDevice);
              if (adbRecorder) adbRecorder.recordFallbackFrame(cap.pngBuffer);
              return computeGrayFromBuffer(cap.pngBuffer, orientation);
            } catch {
              return null;
            }
          }
          return captureGrayOnly(this.activePage, orientation);
        };

        const captureFrame = async () => {
          if (isMuMu) {
            const cap = captureMuMuScreen(adbExec, targetDevice);
            const frameBuf = cap.pngBuffer;
            lastCapturedBuf = frameBuf;
            if (adbRecorder) adbRecorder.recordFallbackFrame(frameBuf);
            if (cap.dims && (cap.dims.width !== viewport.width || cap.dims.height !== viewport.height)) {
              viewport = cap.dims;
              orientation = viewport.width >= viewport.height ? 'landscape' : 'portrait';
            }
            return frameBuf;
          }
          latestFrameBuf = await this.activePage.screenshot({ type: 'jpeg', quality: 82 });
          return latestFrameBuf;
        };

        const captureAfterClick = async () => {
          try {
            const frameBuf = await captureFrame();
            return { frameBuf, grayBuf: computeGrayFromBuffer(frameBuf, orientation) };
          } catch {
            return null;
          }
        };

        const waitForRpm = async () => {
          while (!this.stopRequested) {
            const now = Date.now();
            while (apiCallTimestamps.length > 0 && now - apiCallTimestamps[0] >= 60000) {
              apiCallTimestamps.shift();
            }
            this.emitSnapshot({ rpmCurrent: apiCallTimestamps.length });
            if (now >= runEndMs) break;
            if (apiCallTimestamps.length < maxRpm) {
              if (maxRpm >= 4 && apiCallTimestamps.length >= Math.ceil(maxRpm * 0.75)
                  && lastDecisionState !== 'tutorial_ring' && !isRoguelikeMode) {
                const softWaitMs = Math.min(1400, Math.max(0, runEndMs - Date.now()));
                if (softWaitMs >= 450) reusableFrame = null;
                if (softWaitMs >= 250 && !this.stopRequested) await sleep(softWaitMs);
              }
              break;
            }
            const waitMs = Math.min(apiCallTimestamps[0] + 60300 - now, Math.max(100, runEndMs - now));
            this.emitSnapshot({ currentState: `Giữ nhịp <= ${maxRpm} RPM...` });
            if (waitMs >= 450) reusableFrame = null;
            await sleep(waitMs);
          }
        };

        const promptViewport = { ...viewport };
        const promptOrientation = orientation;
        while (!this.stopRequested) {
          while (this.paused && !this.stopRequested) {
            await sleep(300);
          }
          if (this.stopRequested) {
            stopReason = 'Nguoi dung bam Dung';
            break;
          }

          step += 1;
          const elapsedSec = (Date.now() - startMs) / 1000;
          if (elapsedSec >= durationSeconds) {
            stopReason = `Dat moc thoi gian ${durationSeconds}s (${(durationSeconds / 60).toFixed(1)} phut)`;
            break;
          }

          const guardedBeforeCapture = maxRpm > 0 && !!reusableFrame;
          if (guardedBeforeCapture) {
            await waitForRpm();
            if (this.stopRequested || Date.now() >= runEndMs) continue;
          }
          if (!isMuMu) {
            const latestPages = this.context.pages().filter((p) => !p.isClosed());
            if (latestPages.length > 0 && latestPages[latestPages.length - 1] !== this.activePage) {
              reusableFrame = null;
              this.activePage = latestPages[latestPages.length - 1];
              await this.activePage.bringToFront().catch(() => {});
            }
          }
          const cached = reusableFrame;
          reusableFrame = null;
          let frameBuf;
          if (!isRoguelikeMode && cached && Date.now() - cached.capturedAt <= 500) {
            frameBuf = cached.frameBuf;
            if (isMuMu) lastCapturedBuf = frameBuf;
            else latestFrameBuf = frameBuf;
          } else {
            frameBuf = await captureFrame();
          }

          if (step === 1 || step % 15 === 0) {
            const ext = isMuMu ? 'png' : 'jpg';
            fs.writeFileSync(path.join(shotsDir, `step_${String(step).padStart(3, '0')}.${ext}`), frameBuf);
          }

          const activeMissMarker = lastMissedClick;
          lastMissedClick = null;
          const { apiBase64, grayBuf, markerDrawn } = prepareFrameForVision(frameBuf, tmpApiJpgPath, orientation, activeMissMarker);
          const mae = computeGameAreaMae(prevGray, grayBuf, orientation, skipTopRows);
          prevGray = grayBuf;

          this.emitSnapshot({
            elapsedSec: Number(elapsedSec.toFixed(1)),
            orientation,
            viewport,
            latestFrame: `data:image/jpeg;base64,${apiBase64}`,
          });

          const isLoadingWait = lastDecisionState === 'loading';
          const maxWaitSkips = isLoadingWait ? 10 : 6;
          if (
            lastActionWasWait &&
            (!isRoguelikeMode || isLoadingWait) &&
            mae !== null &&
            mae < 12.5 &&
            consecutiveSkips < maxWaitSkips
          ) {
            reusableFrame = null;
            skippedCalls += 1;
            consecutiveSkips += 1;
            actionCounts.wait_skip += 1;
            const skipState = isLoadingWait ? 'loading' : lastDecisionState || 'combat';
            const skipEntry = {
              step,
              elapsedSec: Number(elapsedSec.toFixed(1)),
              state: skipState,
              detected_level: maxLevelSeen || null,
              action: 'wait_skip',
              x: null,
              y: null,
              tokens: 0,
              reason: `Man hinh it thay doi (MAE=${mae.toFixed(1)}), bo qua API tiet kiem RPD`,
            };
            fullLogs.push(skipEntry);
            this.pushLog(skipEntry);
            this.emitSnapshot({
              skippedCalls,
              currentState: isLoadingWait ? 'loading (tiet kiem RPD)' : `${skipState} (tiet kiem RPD)`,
            });
            const woke = await this.smartWaitDuringCombat(
              getGrayForWakeup,
              isLoadingWait ? 4500 : Math.max(stepIntervalMs, 3500),
              grayBuf,
              runEndMs,
              orientation,
              skipTopRows
            );
            if (woke) lastActionWasWait = false;
            continue;
          }
          consecutiveSkips = 0;

          // Check loop + cooldown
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
              modeHint = `VÒNG LẶP 2 BƯỚC (A-B-A-B): Bạn đang lặp mở bảng Mua vật phẩm rồi đóng X! HÃY BẤM X / TRỞ VỀ THOÁT HẲN TÍNH NĂNG NÀY RA MÀN HÌNH CHÍNH NGAY!`;
            }
          }
          if (!loopWarning && recentClicks.length >= 2) {
            const tail2 = recentClicks.slice(-2);
            const sameDeadSpot2 =
              isSameSpot(tail2[0], tail2[1]) &&
              tail2[0].noChange &&
              tail2[1].noChange &&
              tail2[0].state !== 'quest_bar';
            if (sameDeadSpot2) {
              if (!['quest_bar', 'tutorial_ring', 'combat'].includes(tail2[0].state)) {
                rememberSpot(tail2[0], 'dead_spot', 'nút chết');
              }
              loopWarning = true;
              cooldownSpots.push({ x: tail2[0].x, y: tail2[0].y, untilMs: Date.now() + 60000 });
              modeHint = `CẢNH BÁO TAB/NÚT CHẾT: Bạn vừa bấm (${tail2[0].x}, ${tail2[0].y}) 2 lần liên tiếp nhưng màn hình ĐỨNG IM (đây có thể là tiêu đề Tab đang mở sẵn có dấu ! hoặc nút thiếu nguyên liệu). CẤM BẤM LẠI! Hãy tìm nút hành động thật ở phía dưới bảng (VD: Tăng Cấp, Tăng Cấp Nhanh, Cường Hóa, icon mũi tên xanh ↑ còn >0) hoặc bấm nút X/Trở về thoát ra!`;
            }
          }
          if (!loopWarning && recentClicks.length >= 3) {
            const tail3 = recentClicks.slice(-3);
            const sameAreaNoChange3 =
              tail3.every((c) => c.noChange && c.state !== 'quest_bar' && c.state !== 'combat') &&
              Math.max(...tail3.map((c) => c.x)) - Math.min(...tail3.map((c) => c.x)) <= 140 &&
              Math.max(...tail3.map((c) => c.y)) - Math.min(...tail3.map((c) => c.y)) <= 50;
            if (sameAreaNoChange3) {
              loopWarning = true;
              for (const c of tail3) cooldownSpots.push({ x: c.x, y: c.y, untilMs: Date.now() + 60000 });
              modeHint = `CẢNH BÁO KẸT POPUP: 3 lần bấm liên tiếp quanh vùng y=${tail3[0].y} đều KHÔNG làm đổi màn hình! CẤM bấm vùng đó nữa -> hãy bấm nút [X] đóng hoặc nút Quay lại góc dưới trái!`;
            }
          }
          if (!loopWarning && recentClicks.length >= 3) {
            const tail3 = recentClicks.slice(-3);
            const sameSpot3 = tail3.every((c) => isSameSpot(c, tail3[0]) && c.state !== 'quest_bar');
            if (sameSpot3) {
              loopWarning = true;
              modeHint = `NGOẠI LỆ KẸT >= 3 LẦN: Bạn vừa bấm (${tail3[0].x}, ${tail3[0].y}) 3 lần liên tiếp không qua bước. KHÔNG BẤM NỮA -> BẤM ĐÚNG TỌA ĐỘ NÚT X / TRỞ VỀ ĐÓNG NGAY!`;
            }
          }
          if (loopWarning) loopWarningCount += 1;
          if (!loopWarning && upgradeEnabled && Date.now() < redDotSweepUntilMs) {
            modeHint =
              'CHẾ ĐỘ QUÉT CHẤM ĐỎ ĐANG BẬT (vẫn THUA NPC hướng dẫn nếu có vòng vàng!): mở icon CHẤM ĐỎ nâng cấp tới hết chấm đỏ, thoát ra tìm icon chấm đỏ khác.';
          } else if (!loopWarning && !upgradeEnabled && Date.now() < altModuleUntilMs && altModules.length > 0) {
            modeHint = `CHÍNH TUYẾN ĐANG BỊ CHẶN/CHỜ: Không nâng cấp tài nguyên (đang tắt). Hãy chuyển sang ưu tiên tiếp theo đang bật (${altModules.map((m) => m.title).join(', ')}).`;
          }

          const nowCooldown = Date.now();
          for (let i = cooldownSpots.length - 1; i >= 0; i -= 1) {
            if (cooldownSpots[i].untilMs <= nowCooldown) cooldownSpots.splice(i, 1);
          }
          if (cooldownSpots.length > 0) {
            const listStr = cooldownSpots.map((s) => `(${s.x},${s.y})`).join(', ');
            modeHint = `${modeHint ? modeHint + ' ' : ''}TRÁNH BẤM LẠI tọa độ vừa không phản ứng/vừa thoát trong 60s: ${listStr} -> bấm Trở về hoặc chọn CHẤM ĐỎ KHÁC!`;
          }
          if (disabledModuleGuardHint) {
            modeHint = `${modeHint ? modeHint + ' ' : ''}${disabledModuleGuardHint}`;
            disabledModuleGuardHint = '';
          } else if (
            !loopWarning &&
            enabledModules.length > 0 &&
            enabledModules[0].id !== 'main_quest' &&
            lastDecisionState !== 'combat'
          ) {
            modeHint = `${modeHint ? modeHint + ' ' : ''}ƯU TIÊN #1 HIỆN TẠI LÀ "${enabledModules[0].title}": ưu tiên hoàn thành hết "${enabledModules[0].title}" trước khi sang mục dưới.`;
          }
          if (isRoguelikeMode && !loopWarning) {
            if (lastDecisionState === 'combat' && lastActionWasWait) {
              modeHint = `${modeHint ? modeHint + ' ' : ''}CẢNH BÁO ROGUELIKE: Bước trước ở combat bạn đã trả wait (đứng yên)! Hãy dùng action="move" + move_dir ("left"|"right"|"down_left"|"down_right") để giữ khoảng cách né skill!`;
            } else if (upStreak >= 2 && lastDecisionState === 'combat') {
              modeHint = `${modeHint ? modeHint + ' ' : ''}CẢNH BÁO ÁP SÁT BOSS/QUÁI: Bạn vừa đi lên (${upStreak} lần)! Quái & Boss ở phía trên — CẤM chọn "up" trong combat! Hãy lùi xuống ("down", "down_left", "down_right") hoặc tạt ngang ("left", "right") ngay!`;
            } else if (recentMoves.length >= 3) {
              const tail3Moves = recentMoves.slice(-3);
              const sameDir3 = tail3Moves.every((m) => m.dir === tail3Moves[0].dir);
              if (sameDir3 && mae !== null && mae < 4.5) {
                modeHint = `${modeHint ? modeHint + ' ' : ''}CẢNH BÁO KẸT TƯỜNG: Đã chạy hướng "${tail3Moves[0].dir}" 3 lần liên tiếp mà ít đổi vị trí -> hãy đổi sang hướng khác (vuông góc hoặc ngược lại)!`;
              }
            }
          }

          if (maxRpm > 0) {
            if (!guardedBeforeCapture) await waitForRpm();
            if (this.stopRequested) {
              stopReason = 'Nguoi dung bam Dung';
              break;
            }
            if (Date.now() >= runEndMs) {
              stopReason = `Dat moc thoi gian ${durationSeconds}s (${(durationSeconds / 60).toFixed(1)} phut)`;
              break;
            }
          }

          if (markerDrawn) {
            modeHint = `${modeHint} Ô khung đỏ trên ảnh là vị trí vừa bấm nhưng KHÔNG có tác dụng — hãy chọn nút hành động khác hoặc bấm X/Trở về.`.trim();
          }

          let decision;
          let usage = { promptTokens: 0, outputTokens: 0, totalTokens: 0 };
          try {
            apiCallTimestamps.push(Date.now());
            const res = await askGeminiNextAction({
              apiKey,
              modelRef,
              gameName: gameName || 'Game',
              platform,
              orientation: promptOrientation,
              viewport: promptViewport,
              deadZonesHint,
              language,
              genre,
              allowDrag,
              aiNotes,
              learnedNotes,
              researchNotes,
              sessionGoal: normalizedGoal,
              base64Jpg: apiBase64,
              modules,
              elapsedSec,
              durationSeconds,
              lastActionDesc,
              modeHint,
            });
            decision = res.decision;
            usage = res.usage;
            lastModelUsed = res.modelUsed || modelRef.current;
            apiCalls += 1;
            totalPromptTokens += usage.promptTokens;
            totalOutputTokens += usage.outputTokens;
            totalTokens += usage.totalTokens;
          } catch (err) {
            const errEntry = { step, elapsedSec: Number(elapsedSec.toFixed(1)), state: 'error', action: 'error', reason: err.message };
            fullLogs.push(errEntry);
            this.pushLog(errEntry);
            await sleep(stepIntervalMs);
            continue;
          }

          const isMainHud = decision.is_main_hud_stats !== false;
          if (isMainHud && typeof decision.detected_level === 'number' && decision.detected_level > 0) {
            const lv = Math.round(decision.detected_level);
            const isSpike =
              endLevel !== null &&
              endLevel > 0 &&
              (lv < endLevel * 0.5 || (endLevel >= 10 && lv > endLevel * 5));
            if (!isSpike) {
              if (startLevel === null) startLevel = lv;
              if (endLevel !== null && lv > endLevel) {
                growthEvents.push({
                  step,
                  elapsedSec: Number(elapsedSec.toFixed(1)),
                  metric: 'level',
                  from: endLevel,
                  to: lv,
                  afterState: lastDecisionState || decision.state || '',
                  afterAction: lastActionDesc || decision.reason || '',
                });
              }
              endLevel = lv;
              if (lv > maxLevelSeen) maxLevelSeen = lv;
            }
          }

          if (isMainHud && typeof decision.detected_power === 'number' && decision.detected_power > 0) {
            const pw = Math.round(decision.detected_power);
            const isSpike =
              endPower !== null &&
              endPower > 0 &&
              (pw < endPower * 0.5 || (endPower >= 1000 && pw > endPower * 20));
            if (!isSpike) {
              if (startPower === null) startPower = pw;
              if (endPower !== null && pw > endPower) {
                growthEvents.push({
                  step,
                  elapsedSec: Number(elapsedSec.toFixed(1)),
                  metric: 'power',
                  from: endPower,
                  to: pw,
                  afterState: lastDecisionState || decision.state || '',
                  afterAction: lastActionDesc || decision.reason || '',
                });
              }
              endPower = pw;
              if (pw > maxPowerSeen) maxPowerSeen = pw;
            }
          }

          if (parsedTargetLevel > 0 && maxLevelSeen >= parsedTargetLevel) {
            fs.writeFileSync(path.join(shotsDir, `final_lv${maxLevelSeen}.${isMuMu ? 'png' : 'jpg'}`), frameBuf);
            stopReason = `Dat cap do muc tieu Lv.${maxLevelSeen}`;
            fullLogs.push({ step, elapsedSec: Number(elapsedSec.toFixed(1)), ...decision, tokens: usage.totalTokens });
            break;
          }
          if (parsedTargetPower > 0 && maxPowerSeen >= parsedTargetPower) {
            fs.writeFileSync(path.join(shotsDir, `final_power${maxPowerSeen}.${isMuMu ? 'png' : 'jpg'}`), frameBuf);
            stopReason = `Dat luc chien muc tieu ${maxPowerSeen.toLocaleString()}`;
            fullLogs.push({ step, elapsedSec: Number(elapsedSec.toFixed(1)), ...decision, tokens: usage.totalTokens });
            break;
          }

          const stateIsDisabled =
            (!mainQuestEnabled && (decision.state === 'quest_bar' || decision.state === 'quest_blocked')) ||
            (!upgradeEnabled && (decision.state === 'upgrade' || decision.state === 'upgrade_red_dot')) ||
            (!dungeonEnabled && decision.state === 'side_quest') ||
            (!eventEnabled && decision.state === 'event_claim') ||
            (!shopEnabled && decision.state === 'scout_shop');
          if (stateIsDisabled) {
            const topTitle = enabledModules[0]?.title || 'Tutorial';
            disabledModuleGuardHint = `MỤC "${decision.state}" ĐANG TẮT TRONG CHECKLIST! CẤM thao tác mục này -> chuyển sang "${topTitle}" hoặc đóng X/Trở về.`;
          }

          const reasonText = (decision.reason || '').toLowerCase();
          const isQuestBlockedMsg =
            mainQuestEnabled &&
            (decision.state === 'quest_blocked' ||
              /vượt ải|đạt ải|đạt level|đạt cấp|chưa mở|mở ở cấp|cấp .* mở/i.test(reasonText));

          if (mainQuestEnabled && decision.state === 'quest_bar') {
            questStallClicks += 1;
          } else if (decision.state !== 'combat') {
            questStallClicks = 0;
          }

          if (mainQuestEnabled && (isQuestBlockedMsg || questStallClicks >= 5)) {
            if (altModules.length > 0 && altModules[0].id === 'upgrade_power') {
              redDotSweepUntilMs = Date.now() + 55000;
            } else if (altModules.length > 0) {
              altModuleUntilMs = Date.now() + 45000;
            }
            questStallClicks = 0;
            recentClicks.length = 0;
          }

          if (decision.state === 'red_dot_done') {
            redDotSweepUntilMs = 0;
          }

          let pixelX = null;
          let pixelY = null;
          let toPixelX = null;
          let toPixelY = null;
          let moveDirUsed = null;
          let holdMsUsed = null;
          let burstUsed = 1;
          const minY = isMuMu ? 5 : Math.round(viewport.height * 0.055);
          const isRoomExitIntent = /exit|congratulations|cửa|cầu|rương|hộp|cứu trợ|vật phẩm|nâng cấp|box|chest|宝箱|补给/i.test(decision.reason || '');

          if (isMuMu && decision.action === 'back') {
            lastActionWasWait = false;
            pressBackMuMu(adbExec, targetDevice);
          } else if (
            canDragOrMove &&
            decision.action === 'move' &&
            directionToVector(decision.move_dir)
          ) {
            lastActionWasWait = false;
            let reqDir = directionToVector(decision.move_dir).label;
            if (upStreak >= 2 && /^up/.test(reqDir) && decision.state === 'combat' && !isRoomExitIntent) {
              const retreatDirs = ['down_left', 'down_right', 'left', 'right'];
              reqDir = retreatDirs[step % retreatDirs.length];
              decision.reason = `[Chống lao vào Boss: đổi ${decision.move_dir} -> ${reqDir}] ${decision.reason || ''}`.trim();
            }
            const reqHoldMs = decision.hold_ms || (decision.state === 'combat' ? 500 : 550);
            const moved = await this.executeMoveDirection({
              moveDir: reqDir,
              xNorm: decision.x_norm,
              yNorm: decision.y_norm,
              holdMs: reqHoldMs,
              lastJoystickNorm,
              viewport,
              minY,
              isMuMu,
              adbExec,
              targetDevice,
              preferKeyboardMove,
            });
            if (moved) {
              pixelX = moved.x;
              pixelY = moved.y;
              toPixelX = moved.toX;
              toPixelY = moved.toY;
              moveDirUsed = moved.dir;
              holdMsUsed = moved.holdMs;
              upStreak = /^up/.test(moveDirUsed) ? upStreak + 1 : 0;
              recentMoves.push({ dir: moveDirUsed });
              if (recentMoves.length > 6) recentMoves.shift();
              recentClicks.length = 0;
            }
          } else if (
            canDragOrMove &&
            decision.action === 'drag' &&
            typeof decision.x_norm === 'number' &&
            typeof decision.y_norm === 'number' &&
            typeof decision.to_x_norm === 'number' &&
            typeof decision.to_y_norm === 'number'
          ) {
            lastActionWasWait = false;
            const fromPt = this.normToPixel(decision.x_norm, decision.y_norm, viewport, minY);
            const toPt = this.normToPixel(decision.to_x_norm, decision.to_y_norm, viewport, minY);
            pixelX = fromPt.x;
            pixelY = fromPt.y;
            toPixelX = toPt.x;
            toPixelY = toPt.y;
            const rawDragHold = Number(
              decision.hold_ms ?? (decision.state === 'combat' || isRoguelikeMode ? 480 : 180)
            );
            holdMsUsed = Math.max(80, Math.min(1800, rawDragHold));
            moveDirUsed = inferDirectionLabel(toPixelX - pixelX, toPixelY - pixelY);
            if (decision.state === 'combat' && decision.y_norm >= 550) {
              lastJoystickNorm = { x: decision.x_norm, y: decision.y_norm };
            }
            await this.dragAndHold(isMuMu, adbExec, targetDevice, pixelX, pixelY, toPixelX, toPixelY, holdMsUsed);
            if (decision.state === 'combat' || isRoguelikeMode) {
              upStreak = /^up/.test(moveDirUsed) ? upStreak + 1 : 0;
              recentMoves.push({ dir: moveDirUsed });
              if (recentMoves.length > 6) recentMoves.shift();
              recentClicks.length = 0;
            }
          } else if (decision.action === 'click' && typeof decision.x_norm === 'number' && typeof decision.y_norm === 'number') {
            lastActionWasWait = false;
            upStreak = 0;
            pixelX = Math.max(5, Math.min(viewport.width - 5, Math.round((decision.x_norm / 1000) * viewport.width)));
            pixelY = Math.max(minY, Math.min(viewport.height - 5, Math.round((decision.y_norm / 1000) * viewport.height)));
            const clickRec = { x: pixelX, y: pixelY, state: decision.state, noChange: false };
            recentClicks.push(clickRec);
            if (recentClicks.length > 8) recentClicks.shift();

            const isQuickEquipOrTab =
              /mặc nhanh|sang tab|chuyển sang tab|icon|mở|vào menu|cửa hàng|thương thành|phúc lợi|nhiệm vụ|quán rượu|gacha|kho|chợ/i.test(
                decision.reason || ''
              ) && !/tăng cấp|cường hóa|bồi dưỡng|thăng bậc|nâng cấp nhanh/i.test(decision.reason || '');
            const inSubUpgradeMenu = ['upgrade', 'upgrade_red_dot'].includes(lastDecisionState);
            let requestedRepeats = 1;
            if (upgradeEnabled && decision.state === 'upgrade_red_dot' && !loopWarning && !isQuickEquipOrTab && inSubUpgradeMenu) {
              requestedRepeats = Math.max(1, Math.min(8, Number(decision.repeat_clicks || 5)));
            } else if (decision.state === 'dialogue' && !loopWarning) {
              requestedRepeats = Math.max(1, Math.min(3, Number(decision.repeat_clicks || 1)));
            }
            burstUsed = requestedRepeats;

            const reasonTextFull = `${decision.reason || ''} ${decision.uncertain_note || ''}`;
            const isExitOrDismissReason =
              /trở về|thoát|đóng|quay lại|hủy|shop nạp|cửa hàng nạp|màn hình nạp|bảng nạp/i.test(reasonTextFull);
            const isOpenMenuIntent = ['upgrade', 'upgrade_red_dot', 'event_claim', 'side_quest'].includes(decision.state);
            if (isOpenMenuIntent && !isExitOrDismissReason && !lastOpenedFeatureSpot) {
              lastOpenedFeatureSpot = { x: pixelX, y: pixelY };
            }
            if (isExitOrDismissReason && lastOpenedFeatureSpot) {
              const isPaywallShop =
                /shop nạp|cửa hàng nạp|màn hình nạp|bảng nạp|nạp tiền|thương thành/i.test(reasonTextFull);
              if (isPaywallShop) rememberSpot(lastOpenedFeatureSpot, 'paywall', 'bẫy nạp');
              cooldownSpots.push({
                x: lastOpenedFeatureSpot.x,
                y: lastOpenedFeatureSpot.y,
                untilMs: Date.now() + (isPaywallShop ? 300000 : 75000),
              });
              lastOpenedFeatureSpot = null;
            }
            if (['combat', 'quest_bar'].includes(decision.state)) {
              lastOpenedFeatureSpot = null;
            }

            if (isMuMu) {
              if (requestedRepeats > 1) {
                await tapBurstMuMu(adbExec, targetDevice, pixelX, pixelY, requestedRepeats, 140);
              } else {
                tapMuMu(adbExec, targetDevice, pixelX, pixelY);
              }
            } else {
              const countBefore = this.context.pages().length;
              for (let b = 0; b < requestedRepeats; b += 1) {
                await this.runBotInput(() => this.activePage.mouse.click(pixelX, pixelY));
                if (b < requestedRepeats - 1) await sleep(260);
              }
              if (/chơi ngay/i.test(decision.reason || '')) {
                await sleep(3500);
                const pagesAfter = this.context.pages().filter((p) => !p.isClosed());
                if (pagesAfter.length > countBefore) {
                  this.activePage = pagesAfter[pagesAfter.length - 1];
                  await this.activePage.bringToFront().catch(() => {});
                }
              }
            }

            // Thuc thi toi da 2 diem bam phu trong cung 1 request (tang toc khong ton RPD)
            if (!loopWarning && Array.isArray(decision.extra_clicks) && decision.extra_clicks.length > 0) {
              for (const ec of decision.extra_clicks.slice(0, 2)) {
                if (this.stopRequested) break;
                if (typeof ec?.x_norm !== 'number' || typeof ec?.y_norm !== 'number') continue;
                const delayExtra = Math.max(250, Math.min(900, Number(ec.delay_ms || 380)));
                await sleep(delayExtra);
                const pt = this.normToPixel(ec.x_norm, ec.y_norm, viewport, minY);
                await this.clickPixel(isMuMu, adbExec, targetDevice, pt.x, pt.y);
                pixelX = pt.x;
                pixelY = pt.y;
                burstUsed += 1;
              }
            }

            if (
              grayBuf &&
              (requestedRepeats > 1 || ['upgrade', 'upgrade_red_dot', 'lobby', 'popup', 'event_claim'].includes(decision.state))
            ) {
              checkedClicksTotal += 1;
              await sleep(200);
              let afterFrame = await captureAfterClick();
              let clickMae = computeGameAreaMae(grayBuf, afterFrame?.grayBuf, orientation, skipTopRows);
              if (clickMae !== null && clickMae >= 8.0 && !this.stopRequested) {
                await sleep(220);
                afterFrame = await captureAfterClick();
                clickMae = computeGameAreaMae(grayBuf, afterFrame?.grayBuf, orientation, skipTopRows);
              }
              if (!isRoguelikeMode && afterFrame?.frameBuf) {
                reusableFrame = { ...afterFrame, capturedAt: Date.now() };
              }
              clickRec.noChange = clickMae !== null && clickMae < 2.2;
              if (clickRec.noChange) {
                missedClicksTotal += 1;
                lastMissedClick = { xNorm: decision.x_norm, yNorm: decision.y_norm };
              }
              if (requestedRepeats > 1 && clickMae !== null && clickMae < 3.5) {
                cooldownSpots.push({ x: pixelX, y: pixelY, untilMs: Date.now() + 60000 });
                if (lastOpenedFeatureSpot) {
                  cooldownSpots.push({ x: lastOpenedFeatureSpot.x, y: lastOpenedFeatureSpot.y, untilMs: Date.now() + 60000 });
                  lastOpenedFeatureSpot = null;
                }
              }
            }
          } else if (canDragOrMove && isRoguelikeMode && decision.state === 'combat') {
            // Roguelike khong dung yen trong combat: tu kite ngang / lui giu khoang cach
            lastActionWasWait = false;
            const fallbackDirs = ['left', 'right', 'down_left', 'down_right'];
            const nudgeDir = fallbackDirs[step % fallbackDirs.length];
            const moved = await this.executeMoveDirection({
              moveDir: nudgeDir,
              xNorm: null,
              yNorm: null,
              holdMs: 480,
              lastJoystickNorm,
              viewport,
              minY,
              isMuMu,
              adbExec,
              targetDevice,
              preferKeyboardMove,
            });
            if (moved) {
              decision.action = 'move';
              pixelX = moved.x;
              pixelY = moved.y;
              toPixelX = moved.toX;
              toPixelY = moved.toY;
              moveDirUsed = moved.dir;
              holdMsUsed = moved.holdMs;
              upStreak = 0;
              decision.reason = `[Auto né/giữ khoảng cách] ${decision.reason || ''}`.trim();
              recentMoves.push({ dir: moveDirUsed });
              if (recentMoves.length > 6) recentMoves.shift();
              recentClicks.length = 0;
            }
          } else {
            lastActionWasWait = true;
            if (decision.state === 'loading') upStreak = 0;
          }

          if (decision.uncertain_note) {
            const uItem = { step, elapsedSec: Number(elapsedSec.toFixed(1)), note: decision.uncertain_note };
            this.snapshot.uncertainItems.push(uItem);
            this.emit('update', { type: 'uncertain', data: uItem });
          }

          const stateKey = decision.state || '';
          if (stateKey === 'quest_bar') actionCounts.quest_bar += 1;
          else if (stateKey === 'upgrade' || stateKey === 'upgrade_red_dot') actionCounts.upgrade += 1;
          else if (stateKey === 'side_quest') actionCounts.side_quest += 1;
          else if (stateKey === 'event_claim') actionCounts.event_claim += 1;
          else if (stateKey === 'dialogue') actionCounts.dialogue += 1;
          else if (stateKey === 'tutorial_ring') actionCounts.tutorial_ring += 1;
          else if (stateKey === 'combat') actionCounts.combat += 1;
          else if (stateKey === 'popup' || stateKey === 'iap_trap') actionCounts.popup_close += 1;

          lastDecisionState = decision.state || '';
          const moveDescExtra =
            toPixelX !== null
              ? `->(${toPixelX},${toPixelY})${moveDirUsed ? ` [${moveDirUsed}]` : ''}${holdMsUsed ? ` hold ${holdMsUsed}ms` : ''}`
              : '';
          lastActionDesc = `${decision.action} (${pixelX},${pixelY}${moveDescExtra}${burstUsed > 1 ? ` x${burstUsed}` : ''}) - ${decision.reason}`;
          const entry = {
            step,
            elapsedSec: Number(elapsedSec.toFixed(1)),
            state: decision.state,
            detected_level: decision.detected_level,
            detected_power: decision.detected_power ?? null,
            is_main_hud_stats: decision.is_main_hud_stats !== false,
            action: decision.action,
            x: pixelX,
            y: pixelY,
            to_x: toPixelX,
            to_y: toPixelY,
            move_dir: moveDirUsed,
            hold_ms: holdMsUsed,
            repeat: burstUsed,
            uncertain_note: decision.uncertain_note || null,
            model: lastModelUsed,
            tokens: usage.totalTokens,
            reason: `${decision.reason || ''}${lastModelUsed ? '' : ''}`,
          };
          fullLogs.push(entry);
          this.pushLog(entry);
          const curLevel = endLevel || maxLevelSeen || null;
          const curPower = endPower || maxPowerSeen || null;
          this.emitSnapshot({
            elapsedSec: Number(((Date.now() - startMs) / 1000).toFixed(1)),
            level: curLevel,
            startLevel,
            levelDelta: startLevel !== null && curLevel !== null ? curLevel - startLevel : null,
            power: curPower,
            startPower,
            powerDelta: startPower !== null && curPower !== null ? curPower - startPower : null,
            currentState: decision.state,
            rpmCurrent: apiCallTimestamps.filter((t) => Date.now() - t < 60000).length,
            totalTokens,
            apiCalls,
            modelUsed: lastModelUsed,
            orientation,
            viewport,
            lastClick: pixelX !== null ? { x: toPixelX ?? pixelX, y: toPixelY ?? pixelY, repeat: burstUsed } : null,
          });

          if (decision.action === 'wait') {
            reusableFrame = null;
            if (isRoguelikeMode && decision.state === 'combat') {
              lastActionWasWait = false;
              await sleep(250);
            } else {
              const woke = await this.smartWaitDuringCombat(
                getGrayForWakeup,
                decision.state === 'loading' ? 4500 : Math.max(stepIntervalMs, 3800),
                grayBuf,
                runEndMs,
                orientation,
                skipTopRows
              );
              if (woke) lastActionWasWait = false;
            }
          } else {
            let delayMs = Math.min(stepIntervalMs, 800);
            if (decision.action === 'move' || decision.action === 'drag') delayMs = 100;
            else if (decision.state === 'combat') delayMs = isRoguelikeMode ? 120 : 400;
            else if (decision.state === 'upgrade_red_dot') delayMs = 150;
            else if (['tutorial_ring', 'popup', 'dialogue'].includes(decision.state)) delayMs = 200;
            else if (decision.state === 'upgrade') delayMs = 220;
            else if (decision.state === 'quest_bar') delayMs = 320;
            else if (['side_quest', 'quest_blocked', 'red_dot_done', 'event_claim', 'scout_shop'].includes(decision.state)) delayMs = 550;
            if (!reusableFrame && delayMs > 0) await sleep(delayMs);
          }
        }
      }
    } catch (err) {
      this.status = 'error';
      this.emitSnapshot({ error: err.message });
    } finally {
      try {
        if (fs.existsSync(tmpApiJpgPath)) fs.unlinkSync(tmpApiJpgPath);
      } catch {}
      try {
        if (isMuMu && lastCapturedBuf) {
          fs.writeFileSync(path.join(shotsDir, 'final.png'), lastCapturedBuf);
        } else if (this.activePage && !this.activePage.isClosed()) {
          const finalPng = await this.activePage.screenshot({ type: 'png' });
          fs.writeFileSync(path.join(shotsDir, 'final.png'), finalPng);
        }
      } catch {}

      const totalElapsed = ((Date.now() - startMs) / 1000).toFixed(1);
      let mp4Path = null;

      if (isMuMu) {
        if (adbRecorder) {
          mp4Path = await adbRecorder.stopAndFinalize(path.join(runDir, 'gameplay_test.mp4'));
        }
      } else {
        const videoObj = this.activePage?.video();
        if (this.context) {
          await this.context.close().catch(() => {});
          this.context = null;
        }
        let srcWebm = null;
        try {
          if (videoObj) srcWebm = await videoObj.path();
        } catch {}
        if (!srcWebm || !fs.existsSync(srcWebm)) {
          const webmFiles = fs.existsSync(rawVideoDir)
            ? fs
                .readdirSync(rawVideoDir)
                .filter((f) => f.endsWith('.webm'))
                .map((f) => ({ path: path.join(rawVideoDir, f), size: fs.statSync(path.join(rawVideoDir, f)).size }))
                .sort((a, b) => b.size - a.size)
            : [];
          if (webmFiles.length > 0) srcWebm = webmFiles[0].path;
        }
        mp4Path = convertWebmToMp4(srcWebm, path.join(runDir, 'gameplay_test.mp4'));
      }

      fs.writeFileSync(path.join(runDir, 'steps_log.json'), JSON.stringify(fullLogs, null, 2), 'utf8');

      const finalLevel = endLevel ?? (maxLevelSeen > 0 ? maxLevelSeen : null);
      const deltaLevel = startLevel !== null && finalLevel !== null ? finalLevel - startLevel : null;
      const finalPower = endPower ?? (maxPowerSeen > 0 ? maxPowerSeen : null);
      const deltaPower = startPower !== null && finalPower !== null ? finalPower - startPower : null;
      const mins = Math.max(0.1, Number(totalElapsed) / 60);
      const currentMetrics = {
        durationSec: Number(totalElapsed), deltaLevel, deltaPower,
        levelPerMin: deltaLevel != null ? Number((deltaLevel / mins).toFixed(2)) : null,
        powerPerMin: deltaPower != null ? Math.round(deltaPower / mins) : null,
        clickAccuracyPct: checkedClicksTotal > 0 ? Math.round(100 * (checkedClicksTotal - missedClicksTotal) / checkedClicksTotal) : null,
        loopWarnings: loopWarningCount,
      };
      const historyComparison = summarizeHistoryForPrompt(priorHistory, currentMetrics);
      const growthMetrics = {
        sessionGoal: normalizedGoal,
        targetLevel: parsedTargetLevel,
        targetPower: parsedTargetPower,
        startLevel,
        endLevel: finalLevel,
        maxLevelSeen: maxLevelSeen > 0 ? maxLevelSeen : null,
        deltaLevel,
        startPower,
        endPower: finalPower,
        maxPowerSeen: maxPowerSeen > 0 ? maxPowerSeen : null,
        deltaPower,
        growthEvents: growthEvents.slice(-25),
        actionBreakdown: actionCounts,
      };
      const goalLabelMap = {
        level: 'Tăng Level nhanh',
        power: 'Tăng Lực chiến (CP)',
        both: 'Cân bằng cả Level & Lực chiến',
      };
      const goalTargetParts = [];
      if (parsedTargetLevel > 0) goalTargetParts.push(`Đích Lv.${parsedTargetLevel}`);
      if (parsedTargetPower > 0) goalTargetParts.push(`Đích LC ${parsedTargetPower.toLocaleString()}`);
      const goalDisplay = `${goalLabelMap[normalizedGoal]}${goalTargetParts.length ? ` (${goalTargetParts.join(', ')})` : ''}`;

      const uncertainItems = fullLogs.filter((l) => l.uncertain_note);
      const summaryMd = [
        `# KKL Auto - Kết Quả Test Gameplay`,
        `- **Game**: ${gameName || 'Game'} (${isMuMu ? `MuMu ADB: ${targetDevice || adbDevice || 'auto'}` : gameUrl})`,
        `- **Thể loại**: ${GENRE_PRESETS[genre]?.label || GENRE_PRESETS.auto.label}`,
        `- **Khung hình & Ngôn ngữ**: ${orientation === 'landscape' ? 'Ngang 16:9' : 'Dọc 9:16'} (${viewport.width}x${viewport.height}) · ${language}`,
        `- **Mục tiêu phiên**: ${goalDisplay}`,
        `- **Thứ tự ưu tiên**: ${prioritySummary}`,
        `- **Model Vision**: ${modelRef.current}`,
        `- **Thời gian chạy**: ${totalElapsed}s / Mục tiêu ${durationSeconds}s (${(durationSeconds / 60).toFixed(1)}p) · Max RPM: ${maxRpm > 0 ? maxRpm : 'Không giới hạn'}`,
        `- **Tăng trưởng Level**: ${startLevel !== null ? `Lv.${startLevel} → Lv.${finalLevel ?? startLevel} (${deltaLevel >= 0 ? '+' : ''}${deltaLevel ?? 0})` : maxLevelSeen ? `Cao nhất Lv.${maxLevelSeen}` : 'Chưa đọc được'}`,
        `- **Tăng trưởng Lực chiến**: ${startPower !== null ? `${startPower.toLocaleString()} → ${(finalPower ?? startPower).toLocaleString()} (${deltaPower >= 0 ? '+' : ''}${(deltaPower ?? 0).toLocaleString()})` : 'Chưa đọc được'}`,
        ...(checkedClicksTotal > 0 ? [
          `- Độ chính xác click (không bị trơ): ${checkedClicksTotal - missedClicksTotal}/${checkedClicksTotal} (${Math.round(100 * (checkedClicksTotal - missedClicksTotal) / checkedClicksTotal)}%)`,
        ] : []),
        `- **Phân bổ hành động**: Nhiệm vụ=${actionCounts.quest_bar} | Nâng cấp=${actionCounts.upgrade} | Phó bản=${actionCounts.side_quest} | Event=${actionCounts.event_claim} | Thoại=${actionCounts.dialogue} | Hướng dẫn=${actionCounts.tutorial_ring} | Đóng popup=${actionCounts.popup_close} | Skip FrameDiff=${actionCounts.wait_skip}`,
        `- **Lý do dừng**: ${stopReason}`,
        `- **Tổng số bước**: ${fullLogs.length} (Gọi API: ${apiCalls} | Bỏ qua nhờ Frame-Diff: ${skippedCalls})`,
        `- **Tổng Token thực tế**: ${totalTokens.toLocaleString()} (Input: ${totalPromptTokens.toLocaleString()} | Output: ${totalOutputTokens.toLocaleString()})`,
        `- **Video (${viewport.width}x${viewport.height})**: ${mp4Path || 'Không có'}`,
        '',
        ...(uncertainItems.length > 0
          ? [
              `## Các điểm AI phân vân cần bạn kiểm tra`,
              ...uncertainItems.map((u) => `- \`${u.elapsedSec}s\` [Step ${u.step}]: ${u.uncertain_note}`),
              '',
            ]
          : []),
        `## Chi tiết các bước`,
        ...fullLogs.map(
          (l) =>
            `- \`${l.elapsedSec}s\` [Step ${l.step} | Lv:${l.detected_level ?? '?'}${l.detected_power != null ? ` | LC:${l.detected_power}` : ''}${l.tokens ? ` | ${l.tokens} tok` : ''}] **${l.state}** → \`${l.action}\` (${l.x ?? '-'}, ${l.y ?? '-'}${l.to_x != null ? ` -> ${l.to_x}, ${l.to_y}` : ''}${l.move_dir ? ` [${l.move_dir}]` : ''}${l.hold_ms ? ` ${l.hold_ms}ms` : ''}${l.repeat > 1 ? ` x${l.repeat}` : ''}): ${l.reason || l.error}`
        ),
      ].join('\n');
      const reportPath = path.join(runDir, 'report.md');
      fs.writeFileSync(reportPath, summaryMd, 'utf8');

      let postRunFeedback = null;
      if (fullLogs.length >= 2 || humanInterventions.length > 0) {
        this.emitSnapshot({
          mp4Path,
          reportPath,
          currentState: 'AI đang tự phân tích tăng trưởng & rút kinh nghiệm...',
        });
        try {
          const fb = await analyzeRunForFeedback({
            apiKey,
            modelRef,
            gameName: gameName || 'Game',
            sessionGoal: normalizedGoal,
            aiNotes,
            learnedNotes,
            stopReason,
            historyComparison,
            totalElapsedSec: totalElapsed,
            maxLevelSeen,
            growthMetrics,
            uncertainItems,
            humanInterventions,
            fullLogs,
          });
          if (gameId) {
            if (Array.isArray(fb.refined_learned_rules) && fb.refined_learned_rules.length > 0) {
              refineLearnedNotes(gameId, fb.refined_learned_rules);
            } else if (Array.isArray(fb.auto_learned) && fb.auto_learned.length > 0) {
              appendLearnedNotes(gameId, fb.auto_learned);
            }
          }
          postRunFeedback = {
            status: 'ready',
            runId,
            runDir,
            gameId,
            gameName: gameName || 'Game',
            sessionGoal: normalizedGoal,
            trend_note: fb.trend_note,
            goal_status: fb.goal_status || 'unknown',
            growth_diagnosis: fb.growth_diagnosis || '',
            growthMetrics,
            summary: fb.summary,
            auto_learned: fb.auto_learned,
            questions_for_user: fb.questions_for_user,
            human_interventions: humanInterventions,
            userAnswers: {},
            interventionAnswers: {},
            generalNote: '',
            answered: false,
            modelUsed: fb.modelUsed,
            tokens: fb.tokens,
          };
          fs.writeFileSync(path.join(runDir, 'feedback.json'), JSON.stringify(postRunFeedback, null, 2), 'utf8');
          const fbMd = [
            '',
            '## Đánh Giá Mục Tiêu & Tăng Trưởng',
            `- **Mục tiêu**: ${goalDisplay}`,
            `- **Trạng thái đạt mục tiêu**: ${fb.goal_status || 'unknown'}`,
            `- **Chẩn đoán nguyên nhân**: ${fb.growth_diagnosis || 'Không có'}`,
            '',
            '## AI Tự Đánh Giá & Câu Hỏi Feedback',
            `- **Tóm tắt**: ${fb.summary || 'Không có'}`,
            ...(fb.auto_learned.length > 0
              ? ['- **AI tự rút kinh nghiệm**:', ...fb.auto_learned.map((item) => `  - ${item}`)]
              : []),
            ...(humanInterventions.length > 0
              ? [
                  `- **Thao tác tay người dùng đã can thiệp (${humanInterventions.length} lần)**:`,
                  ...humanInterventions.map((h) => {
                    const act =
                      h.kind === 'drag'
                        ? `Kéo (${h.x},${h.y})->(${h.toX},${h.toY}) [${h.dir}] ${h.holdMs || 0}ms`
                        : h.kind === 'key'
                        ? `Phím [${h.key}]`
                        : `Click (${h.x},${h.y})`;
                    return `  - \`${h.elapsedSec}s\` [${h.screenState}]: ${act}${h.screenshotName ? ` (${h.screenshotName})` : ''}`;
                  }),
                ]
              : []),
            ...(fb.questions_for_user.length > 0
              ? [
                  '- **Câu hỏi gửi người dùng**:',
                  ...fb.questions_for_user.map(
                    (q, i) => `  - Q${i + 1}${q.context ? ` (${q.context})` : ''}: ${q.question}`
                  ),
                ]
              : []),
          ].join('\n');
          fs.appendFileSync(reportPath, `${fbMd}\n`, 'utf8');
        } catch (fbErr) {
          postRunFeedback = {
            status: 'manual_only',
            runId,
            runDir,
            gameId,
            gameName: gameName || 'Game',
            sessionGoal: normalizedGoal,
            goal_status: 'unknown',
            growth_diagnosis: '',
            growthMetrics,
            summary: `Không thể gọi AI tự tổng hợp (${fbErr.message}), bạn vẫn có thể giải thích các thao tác tay hoặc nhập hướng dẫn bên dưới.`,
            auto_learned: [],
            questions_for_user: [],
            human_interventions: humanInterventions,
            userAnswers: {},
            interventionAnswers: {},
            generalNote: '',
            answered: false,
          };
          fs.writeFileSync(path.join(runDir, 'feedback.json'), JSON.stringify(postRunFeedback, null, 2), 'utf8');
        }
      }

      if (fullLogs.length >= 3) {
        appendGameHistory(gameSlug, {
          ts: new Date().toISOString(), runId, goal: normalizedGoal,
          goalStatus: postRunFeedback?.goal_status || 'partial', ...currentMetrics,
        });
      }
      if (sessionDeadZoneCandidates.length) recordPersistentDeadZones(gameSlug, sessionDeadZoneCandidates);
      const trend = postRunFeedback?.trend_note || historyComparison;
      if (trend) fs.appendFileSync(reportPath, `\n- **So sánh phiên trước**: ${trend.replace(/\s+/g, ' ')}\n`, 'utf8');

      if (this.status !== 'error') this.status = 'completed';
      this.emitSnapshot({
        mp4Path,
        reportPath,
        postRunFeedback,
        currentState: stopReason,
      });
    }
  }

  normToPixel(xNorm, yNorm, viewport, minY) {
    return {
      x: Math.max(5, Math.min(viewport.width - 5, Math.round((xNorm / 1000) * viewport.width))),
      y: Math.max(minY, Math.min(viewport.height - 5, Math.round((yNorm / 1000) * viewport.height))),
    };
  }

  async waitWhilePaused() {
    while (this.paused && !this.stopRequested) {
      await sleep(300);
    }
    return !this.stopRequested;
  }

  async waitForRpmSlot(apiCallTimestamps, maxRpm) {
    if (!maxRpm || maxRpm <= 0) return true;
    while (!this.stopRequested) {
      while (this.paused && !this.stopRequested) await sleep(300);
      if (this.stopRequested) return false;
      const now = Date.now();
      while (apiCallTimestamps.length > 0 && now - apiCallTimestamps[0] >= 60000) {
        apiCallTimestamps.shift();
      }
      this.emitSnapshot({ rpmCurrent: apiCallTimestamps.length });
      if (apiCallTimestamps.length < maxRpm) return true;
      const waitMs = Math.min(apiCallTimestamps[0] + 60300 - now, 15000);
      this.emitSnapshot({ currentState: `Giữ nhịp <= ${maxRpm} RPM...` });
      await sleep(Math.max(150, waitMs));
    }
    return false;
  }

  async clickPixel(isMuMu, adbExec, targetDevice, x, y) {
    if (isMuMu) {
      tapMuMu(adbExec, targetDevice, x, y);
    } else if (this.activePage && !this.activePage.isClosed()) {
      await this.runBotInput(() => this.activePage.mouse.click(x, y));
    }
  }

  async executeMoveDirection({
    moveDir,
    xNorm,
    yNorm,
    holdMs = 800,
    lastJoystickNorm,
    viewport,
    minY,
    isMuMu,
    adbExec,
    targetDevice,
    preferKeyboardMove = false,
  }) {
    const vec = directionToVector(moveDir);
    if (!vec) return null;
    const clampedHold = Math.max(160, Math.min(1800, Number(holdMs || 500)));
    const hasValidJoyCenter =
      typeof xNorm === 'number' &&
      typeof yNorm === 'number' &&
      xNorm >= 50 &&
      xNorm <= 950 &&
      yNorm >= 450 &&
      yNorm <= 960;
    const joyXNorm = hasValidJoyCenter ? xNorm : lastJoystickNorm.x;
    const joyYNorm = hasValidJoyCenter ? yNorm : lastJoystickNorm.y;
    if (hasValidJoyCenter) {
      lastJoystickNorm.x = joyXNorm;
      lastJoystickNorm.y = joyYNorm;
    }

    const radiusNorm = 135;
    const toXNorm = Math.max(20, Math.min(980, joyXNorm + vec.dx * radiusNorm));
    const toYNorm = Math.max(20, Math.min(980, joyYNorm + vec.dy * radiusNorm));
    const fromPt = this.normToPixel(joyXNorm, joyYNorm, viewport, minY);
    const toPt = this.normToPixel(toXNorm, toYNorm, viewport, minY);

    if (preferKeyboardMove) {
      await this.keyboardMove(vec.keys, clampedHold);
    } else {
      await this.dragAndHold(isMuMu, adbExec, targetDevice, fromPt.x, fromPt.y, toPt.x, toPt.y, clampedHold);
    }
    return { x: fromPt.x, y: fromPt.y, toX: toPt.x, toY: toPt.y, dir: vec.label, holdMs: clampedHold };
  }

  async dragAndHold(isMuMu, adbExec, targetDevice, x1, y1, x2, y2, holdMs = 750) {
    const dur = Math.max(80, Math.min(2000, Math.round(holdMs || 750)));
    if (isMuMu) {
      swipeMuMu(adbExec, targetDevice, x1, y1, x2, y2, dur);
      return;
    }
    if (!this.activePage || this.activePage.isClosed()) return;
    await this.runBotInput(async () => {
      await this.activePage.mouse.move(x1, y1);
      await this.activePage.mouse.down();
      try {
        await this.activePage.mouse.move(x2, y2, { steps: 4 });
        const endAt = Date.now() + dur;
        while (!this.stopRequested && Date.now() < endAt) {
          await sleep(Math.min(100, Math.max(10, endAt - Date.now())));
        }
      } finally {
        await this.activePage.mouse.up().catch(() => {});
      }
    });
  }

  async keyboardMove(keys = [], holdMs = 750) {
    if (!this.activePage || this.activePage.isClosed() || !Array.isArray(keys) || keys.length === 0) return;
    const dur = Math.max(100, Math.min(2000, Math.round(holdMs || 750)));
    await this.runBotInput(async () => {
      const pressed = [];
      try {
        for (const k of keys) {
          await this.activePage.keyboard.down(k);
          pressed.push(k);
        }
        const endAt = Date.now() + dur;
        while (!this.stopRequested && Date.now() < endAt) {
          await sleep(Math.min(100, Math.max(10, endAt - Date.now())));
        }
      } finally {
        for (const k of pressed.reverse()) {
          await this.activePage.keyboard.up(k).catch(() => {});
        }
      }
    });
  }

  async typeGiftcode(isMuMu, adbExec, targetDevice, code) {
    if (isMuMu) {
      clearInputMuMu(adbExec, targetDevice, 24);
      await sleep(120);
      typeTextMuMu(adbExec, targetDevice, code);
      await sleep(280);
      if (isImeVisibleMuMu(adbExec, targetDevice)) {
        sendEnterMuMu(adbExec, targetDevice);
        await sleep(350);
        if (isImeVisibleMuMu(adbExec, targetDevice)) {
          pressBackMuMu(adbExec, targetDevice);
          await sleep(280);
        }
      }
      return;
    }
    if (this.activePage && !this.activePage.isClosed()) {
      await this.activePage.keyboard.press('Control+A');
      await this.activePage.keyboard.press('Backspace');
      await sleep(80);
      await this.activePage.keyboard.type(code, { delay: 20 });
      await sleep(220);
    }
  }

  async captureStepFrame(isMuMu, adbExec, targetDevice, adbRecorder, viewport, orientation, tmpApiJpgPath) {
    let frameBuf;
    let nextViewport = viewport;
    let nextOrientation = orientation;
    if (isMuMu) {
      const cap = captureMuMuScreen(adbExec, targetDevice);
      frameBuf = cap.pngBuffer;
      if (adbRecorder) adbRecorder.recordFallbackFrame(frameBuf);
      if (cap.dims && (cap.dims.width !== viewport.width || cap.dims.height !== viewport.height)) {
        nextViewport = cap.dims;
        nextOrientation = nextViewport.width >= nextViewport.height ? 'landscape' : 'portrait';
      }
    } else {
      const latestPages = this.context.pages().filter((p) => !p.isClosed());
      if (latestPages.length > 0 && latestPages[latestPages.length - 1] !== this.activePage) {
        this.activePage = latestPages[latestPages.length - 1];
        await this.activePage.bringToFront().catch(() => {});
      }
      frameBuf = await this.activePage.screenshot({ type: 'jpeg', quality: 82 });
    }
    const { apiBase64, grayBuf } = prepareFrameForVision(frameBuf, tmpApiJpgPath, nextOrientation);
    return { frameBuf, apiBase64, grayBuf, viewport: nextViewport, orientation: nextOrientation };
  }

  async startGiftcode(runConfig) {
    if (this.status === 'running' || this.status === 'waiting_login' || this.status === 'paused') {
      throw new Error('Phien KKL Auto dang chay.');
    }

    const {
      apiKey,
      geminiApiKeys = apiKey ? [apiKey] : [],
      openaiApiKeys = [],
      openaiModel = 'gpt-4.1-mini',
      visionStrategy = 'auto_fallback',
      model,
      gameName,
      platform = 'web',
      gameUrl,
      adbPath: customAdbPath = '',
      adbDevice = '',
      packageName = '',
      orientation: initialOrientation = 'portrait',
      language = 'vi',
      aiNotes = '',
      giftcodeGuide = '',
      codes = [],
      codeDelayMs = 2200,
      maxRpm = 13,
      browserChannel = 'chrome',
      skipLoginWait = false,
    } = runConfig;

    if (geminiApiKeys.length === 0 && openaiApiKeys.length === 0) {
      throw new Error('Chua co GEMINI_API_KEY hoac OPENAI_API_KEY trong file .env');
    }
    if (!Array.isArray(codes) || codes.length === 0) throw new Error('Danh sach giftcode dang trong.');

    const runId = `gift_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
    const gameSlug = getGameRunFolderSlug('', gameName);
    const runDir = path.join(RUNS_DIR, gameSlug, runId);
    const shotsDir = path.join(runDir, 'screenshots');
    const rawVideoDir = path.join(runDir, 'raw_video');
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    fs.mkdirSync(shotsDir, { recursive: true });
    fs.mkdirSync(rawVideoDir, { recursive: true });

    let orientation = initialOrientation;
    let viewport = getViewport(orientation);
    const isMuMu = platform === 'mumu';

    this.stopRequested = false;
    this.paused = false;
    this.snapshot = {
      status: 'waiting_login',
      mode: 'giftcode',
      giftcodeProgress: { current: 0, total: codes.length },
      runId,
      runDir,
      elapsedSec: 0,
      durationSeconds: 0,
      level: null,
      currentState: isMuMu ? 'Đang kết nối MuMu (Giftcode)' : 'Đang mở game (Giftcode)',
      rpmCurrent: 0,
      maxRpm,
      totalTokens: 0,
      apiCalls: 0,
      skippedCalls: 0,
      modelUsed: model,
      platform,
      orientation,
      viewport,
      lastClick: null,
      latestFrame: null,
      mp4Path: null,
      reportPath: null,
      shotsDir,
      logs: [],
      uncertainItems: [],
      error: null,
    };
    this.status = 'waiting_login';
    this.emitSnapshot();

    const modelRef = {
      current: model,
      geminiApiKeys,
      openaiApiKeys,
      openaiModel,
      visionStrategy,
      maxRpm,
      turnCounter: 0,
    };
    let lastModelUsed = model;
    const tmpApiJpgPath = path.join(runDir, '_tmp_vision_resized.jpg');
    const fullLogs = [];
    const apiCallTimestamps = [];
    const redeemedRecords = [];
    let totalPromptTokens = 0;
    let totalOutputTokens = 0;
    let totalTokens = 0;
    let apiCalls = 0;
    let step = 0;
    let startMs = Date.now();
    let stopReason = 'Hoan tat';

    let adbExec = '';
    let targetDevice = '';
    let adbRecorder = null;
    let lastCapturedBuf = null;

    try {
      if (isMuMu) {
        adbExec = findAdbExecutable(customAdbPath);
        const devices = connectMuMuAndListDevices(adbExec).filter((d) => d.status === 'device');
        if (devices.length === 0) {
          throw new Error('Khong tim thay thiet bi MuMu nao qua ADB. Hay mo MuMu Player truoc.');
        }
        targetDevice = adbDevice && devices.some((d) => d.id === adbDevice) ? adbDevice : devices[0].id;
        if (packageName) {
          try {
            launchPackage(adbExec, targetDevice, packageName);
            await sleep(2500);
          } catch {}
        }
        const initialCap = captureMuMuScreen(adbExec, targetDevice);
        lastCapturedBuf = initialCap.pngBuffer;
        if (initialCap.dims) {
          viewport = initialCap.dims;
          orientation = viewport.width >= viewport.height ? 'landscape' : 'portrait';
        }
        const initPreview = prepareFrameForVision(initialCap.pngBuffer, tmpApiJpgPath, orientation);
        this.emitSnapshot({
          orientation,
          viewport,
          latestFrame: `data:image/jpeg;base64,${initPreview.apiBase64}`,
          currentState: `Đã kết nối MuMu (${targetDevice}) — Chờ sẵn sàng`,
        });
      } else {
        this.context = await chromium.launchPersistentContext(PROFILE_DIR, {
          channel: browserChannel || 'chrome',
          headless: false,
          viewport,
          deviceScaleFactor: 1,
          recordVideo: { dir: rawVideoDir, size: viewport },
          args: ['--disable-blink-features=AutomationControlled'],
        });
        this.activePage = this.context.pages()[0] || (await this.context.newPage());
        this.context.on('page', async (newPage) => {
          try {
            await newPage.waitForLoadState('domcontentloaded', { timeout: 15000 });
          } catch {}
          this.activePage = newPage;
        });
        await this.activePage.goto(gameUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
      }

      if (!skipLoginWait) {
        await new Promise((resolve) => {
          this.readyPromiseResolve = resolve;
        });
      } else {
        await sleep(3000);
      }

      if (this.stopRequested) {
        stopReason = 'Dung truoc khi bat dau';
      } else {
        if (isMuMu) {
          adbRecorder = new AdbVideoRecorder({
            adbPath: adbExec,
            deviceId: targetDevice,
            rawVideoDir,
            ffmpegPath: findFfmpeg(),
          });
          adbRecorder.start();
        } else {
          const openPages = this.context.pages().filter((p) => !p.isClosed());
          if (openPages.length > 0) {
            this.activePage = openPages[openPages.length - 1];
            await this.activePage.bringToFront().catch(() => {});
          }
        }

        this.status = 'running';
        startMs = Date.now();
        this.emitSnapshot({ currentState: `Đang tìm chỗ nhập code (${codes.length} mã)...` });

        // GIAI DOAN 1: Tim man hinh nhap Giftcode (dung AI Vision, toi da 14 buoc)
        let inputCoord = null;
        let claimCoord = null;
        let lastActionDesc = '';
        const MAX_NAV_STEPS = 14;

        for (let nav = 1; nav <= MAX_NAV_STEPS && !this.stopRequested; nav += 1) {
          if (!(await this.waitWhilePaused())) {
            stopReason = 'Nguoi dung bam Dung';
            break;
          }
          step += 1;
          const elapsedSec = Number(((Date.now() - startMs) / 1000).toFixed(1));
          const cap = await this.captureStepFrame(
            isMuMu,
            adbExec,
            targetDevice,
            adbRecorder,
            viewport,
            orientation,
            tmpApiJpgPath
          );
          lastCapturedBuf = cap.frameBuf;
          viewport = cap.viewport;
          orientation = cap.orientation;
          const minY = isMuMu ? 5 : Math.round(viewport.height * 0.055);

          this.emitSnapshot({
            elapsedSec,
            orientation,
            viewport,
            latestFrame: `data:image/jpeg;base64,${cap.apiBase64}`,
          });

          if (!(await this.waitForRpmSlot(apiCallTimestamps, maxRpm))) {
            stopReason = 'Nguoi dung bam Dung';
            break;
          }

          let res;
          try {
            apiCallTimestamps.push(Date.now());
            res = await askGeminiGiftcodeAction({
              apiKey,
              modelRef,
              gameName: gameName || 'Game',
              platform,
              orientation,
              viewport,
              language,
              aiNotes,
              giftcodeGuide,
              base64Jpg: cap.apiBase64,
              stepIndex: nav,
              lastActionDesc,
            });
          } catch (err) {
            const errEntry = { step, elapsedSec, state: 'giftcode_nav', action: 'error', reason: err.message };
            fullLogs.push(errEntry);
            this.pushLog(errEntry);
            await sleep(2000);
            continue;
          }

          const { decision, usage } = res;
          apiCalls += 1;
          totalPromptTokens += usage.promptTokens;
          totalOutputTokens += usage.outputTokens;
          totalTokens += usage.totalTokens;

          if (
            decision.status === 'ready_to_type' &&
            typeof decision.input_x_norm === 'number' &&
            typeof decision.input_y_norm === 'number' &&
            typeof decision.claim_x_norm === 'number' &&
            typeof decision.claim_y_norm === 'number'
          ) {
            inputCoord = this.normToPixel(decision.input_x_norm, decision.input_y_norm, viewport, minY);
            claimCoord = this.normToPixel(decision.claim_x_norm, decision.claim_y_norm, viewport, minY);
            fs.writeFileSync(path.join(shotsDir, `giftcode_screen.${isMuMu ? 'png' : 'jpg'}`), cap.frameBuf);

            const readyEntry = {
              step,
              elapsedSec,
              state: 'giftcode_ready',
              action: 'calibrated',
              x: inputCoord.x,
              y: inputCoord.y,
              tokens: usage.totalTokens,
              reason: `Thấy ô nhập (${inputCoord.x},${inputCoord.y}) & Nhận thưởng (${claimCoord.x},${claimCoord.y}). Bắt đầu nhập ${codes.length} mã (0 token/mã)!`,
            };
            fullLogs.push(readyEntry);
            this.pushLog(readyEntry);
            this.emitSnapshot({ apiCalls, totalTokens, modelUsed: modelRef.current });
            break;
          }

          let px = null;
          let py = null;
          if (isMuMu && decision.action === 'back') {
            pressBackMuMu(adbExec, targetDevice);
          } else if (
            decision.action === 'click' &&
            typeof decision.x_norm === 'number' &&
            typeof decision.y_norm === 'number'
          ) {
            const pt = this.normToPixel(decision.x_norm, decision.y_norm, viewport, minY);
            px = pt.x;
            py = pt.y;
            await this.clickPixel(isMuMu, adbExec, targetDevice, px, py);
          }

          lastActionDesc = `${decision.action} (${px ?? '-'},${py ?? '-'}) - ${decision.reason || ''}`;
          const navEntry = {
            step,
            elapsedSec,
            state: decision.status || 'giftcode_nav',
            action: decision.action,
            x: px,
            y: py,
            tokens: usage.totalTokens,
            reason: decision.reason,
          };
          fullLogs.push(navEntry);
          this.pushLog(navEntry);
          this.emitSnapshot({
            apiCalls,
            totalTokens,
            modelUsed: modelRef.current,
            currentState: `Mở màn nhập code (bước ${nav}/${MAX_NAV_STEPS})`,
            lastClick: px !== null ? { x: px, y: py, repeat: 1 } : null,
          });
          await sleep(decision.action === 'wait' ? 2500 : 1300);
        }

        if (!this.stopRequested && (!inputCoord || !claimCoord)) {
          stopReason = `Khong tim thay o nhap code sau ${MAX_NAV_STEPS} buoc — hay kiem tra lai Note huong dan`;
        }

        // GIAI DOAN 2: Nhap tung ma trong list (1 lan duy nhat, 0 token cho ma #2..#N)
        if (!this.stopRequested && inputCoord && claimCoord) {
          let dismissCoord = null;
          const minY = isMuMu ? 5 : Math.round(viewport.height * 0.055);

          for (let i = 0; i < codes.length; i += 1) {
            if (!(await this.waitWhilePaused())) {
              stopReason = 'Nguoi dung bam Dung';
              break;
            }
            const code = codes[i];
            const elapsedSec = Number(((Date.now() - startMs) / 1000).toFixed(1));
            this.emitSnapshot({
              elapsedSec,
              giftcodeProgress: { current: i + 1, total: codes.length },
              currentState: `Đang nhập mã ${i + 1}/${codes.length}: ${code}`,
            });

            // 1. Tap/Click vao o nhap code
            await this.clickPixel(isMuMu, adbExec, targetDevice, inputCoord.x, inputCoord.y);
            await sleep(450);

            // 2. Xoa text cu & nhap ma moi
            await this.typeGiftcode(isMuMu, adbExec, targetDevice, code);

            // Cap nhat preview de nhin thay ma da dien vao o
            try {
              const typedCap = await this.captureStepFrame(
                isMuMu,
                adbExec,
                targetDevice,
                adbRecorder,
                viewport,
                orientation,
                tmpApiJpgPath
              );
              lastCapturedBuf = typedCap.frameBuf;
              this.emitSnapshot({
                latestFrame: `data:image/jpeg;base64,${typedCap.apiBase64}`,
                lastClick: { x: inputCoord.x, y: inputCoord.y, repeat: 1 },
              });
            } catch {}

            // 3. Bam nut Nhan Thuong
            await this.clickPixel(isMuMu, adbExec, targetDevice, claimCoord.x, claimCoord.y);
            step += 1;
            const claimEntry = {
              step,
              elapsedSec: Number(((Date.now() - startMs) / 1000).toFixed(1)),
              state: 'giftcode_claim',
              action: 'claim',
              x: claimCoord.x,
              y: claimCoord.y,
              tokens: 0,
              reason: `[${i + 1}/${codes.length}] Nhập "${code}" -> bấm Nhận thưởng (0 token)`,
            };
            redeemedRecords.push({ index: i + 1, code });
            fullLogs.push(claimEntry);
            this.pushLog(claimEntry);
            this.emitSnapshot({
              lastClick: { x: claimCoord.x, y: claimCoord.y, repeat: 1 },
            });

            await sleep(codeDelayMs);

            // Cap nhat anh sau khi bam Nhan thuong
            let postCap = null;
            try {
              postCap = await this.captureStepFrame(
                isMuMu,
                adbExec,
                targetDevice,
                adbRecorder,
                viewport,
                orientation,
                tmpApiJpgPath
              );
              lastCapturedBuf = postCap.frameBuf;
              this.emitSnapshot({ latestFrame: `data:image/jpeg;base64,${postCap.apiBase64}` });
            } catch {}

            // Chi dung dung 1 API call duy nhat sau ma dau tien (neu con ma sau) de biet game co bat popup chan man hinh khong
            if (i === 0 && codes.length > 1 && postCap) {
              if (await this.waitForRpmSlot(apiCallTimestamps, maxRpm)) {
                try {
                  apiCallTimestamps.push(Date.now());
                  const postRes = await askGeminiGiftcodePostClaim({
                    apiKey,
                    modelRef,
                    gameName: gameName || 'Game',
                    orientation,
                    base64Jpg: postCap.apiBase64,
                  });
                  apiCalls += 1;
                  totalPromptTokens += postRes.usage.promptTokens;
                  totalOutputTokens += postRes.usage.outputTokens;
                  totalTokens += postRes.usage.totalTokens;
                  const pd = postRes.decision;
                  if (
                    pd.has_blocking_popup &&
                    typeof pd.dismiss_x_norm === 'number' &&
                    typeof pd.dismiss_y_norm === 'number'
                  ) {
                    dismissCoord = this.normToPixel(pd.dismiss_x_norm, pd.dismiss_y_norm, viewport, minY);
                    await this.clickPixel(isMuMu, adbExec, targetDevice, dismissCoord.x, dismissCoord.y);
                    await sleep(500);
                  }
                  step += 1;
                  const checkEntry = {
                    step,
                    elapsedSec: Number(((Date.now() - startMs) / 1000).toFixed(1)),
                    state: 'giftcode_check',
                    action: dismissCoord ? 'dismiss_popup' : 'clean',
                    x: dismissCoord?.x ?? null,
                    y: dismissCoord?.y ?? null,
                    tokens: postRes.usage.totalTokens,
                    reason: dismissCoord
                      ? `Phát hiện popup chắn sau nhận mã — tự đóng tại (${dismissCoord.x},${dismissCoord.y}) cho các mã sau`
                      : `Không có popup chắn (${pd.note || 'sẵn sàng nhập tiếp 0 token'})`,
                  };
                  fullLogs.push(checkEntry);
                  this.pushLog(checkEntry);
                  this.emitSnapshot({ apiCalls, totalTokens });
                } catch {}
              }
            } else if (i > 0 && dismissCoord && i < codes.length - 1) {
              await this.clickPixel(isMuMu, adbExec, targetDevice, dismissCoord.x, dismissCoord.y);
              await sleep(450);
            }
          }

          if (!this.stopRequested && redeemedRecords.length === codes.length) {
            stopReason = `Hoàn tất nhập ${redeemedRecords.length}/${codes.length} giftcode (chỉ chạy 1 lần)`;
          }
        }
      }
    } catch (err) {
      this.status = 'error';
      stopReason = err.message;
      this.emitSnapshot({ error: err.message });
    } finally {
      try {
        if (fs.existsSync(tmpApiJpgPath)) fs.unlinkSync(tmpApiJpgPath);
      } catch {}
      try {
        if (isMuMu && lastCapturedBuf) {
          fs.writeFileSync(path.join(shotsDir, 'final.png'), lastCapturedBuf);
        } else if (this.activePage && !this.activePage.isClosed()) {
          const finalPng = await this.activePage.screenshot({ type: 'png' });
          fs.writeFileSync(path.join(shotsDir, 'final.png'), finalPng);
        }
      } catch {}

      const totalElapsed = ((Date.now() - startMs) / 1000).toFixed(1);
      let mp4Path = null;
      if (isMuMu) {
        if (adbRecorder) {
          mp4Path = await adbRecorder.stopAndFinalize(path.join(runDir, 'gameplay_test.mp4'));
        }
      } else {
        const videoObj = this.activePage?.video();
        if (this.context) {
          await this.context.close().catch(() => {});
          this.context = null;
        }
        let srcWebm = null;
        try {
          if (videoObj) srcWebm = await videoObj.path();
        } catch {}
        if (!srcWebm || !fs.existsSync(srcWebm)) {
          const webmFiles = fs.existsSync(rawVideoDir)
            ? fs
                .readdirSync(rawVideoDir)
                .filter((f) => f.endsWith('.webm'))
                .map((f) => ({ path: path.join(rawVideoDir, f), size: fs.statSync(path.join(rawVideoDir, f)).size }))
                .sort((a, b) => b.size - a.size)
            : [];
          if (webmFiles.length > 0) srcWebm = webmFiles[0].path;
        }
        mp4Path = convertWebmToMp4(srcWebm, path.join(runDir, 'gameplay_test.mp4'));
      }

      fs.writeFileSync(path.join(runDir, 'steps_log.json'), JSON.stringify(fullLogs, null, 2), 'utf8');
      const reportMd = [
        `# KKL Auto - Kết Quả Nhập Giftcode Ingame`,
        `- **Game**: ${gameName || 'Game'} (${isMuMu ? `MuMu ADB: ${targetDevice || adbDevice || 'auto'}` : gameUrl})`,
        `- **Thời gian chạy**: ${totalElapsed}s`,
        `- **Trạng thái dừng**: ${stopReason}`,
        `- **Số mã đã nhập**: ${redeemedRecords.length}/${codes.length}`,
        `- **Tổng Token thực tế**: ${totalTokens.toLocaleString()} (${apiCalls} lần gọi Vision)`,
        `- **Video**: ${mp4Path || 'Không có'}`,
        '',
        `## Danh sách mã đã thực hiện`,
        ...redeemedRecords.map((r) => `- #${r.index}: \`${r.code}\``),
        '',
        `## Nhật ký thao tác`,
        ...fullLogs.map(
          (l) =>
            `- \`${l.elapsedSec}s\` [Step ${l.step}${l.tokens ? ` | ${l.tokens} tok` : ''}] **${l.state}** → \`${l.action}\` (${l.x ?? '-'}, ${l.y ?? '-'}): ${l.reason || ''}`
        ),
      ].join('\n');
      const reportPath = path.join(runDir, 'report.md');
      fs.writeFileSync(reportPath, reportMd, 'utf8');

      if (this.status !== 'error') this.status = 'completed';
      this.emitSnapshot({
        mp4Path,
        reportPath,
        currentState: stopReason,
      });
    }
  }
}
