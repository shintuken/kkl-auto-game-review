import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { chromium } from 'playwright-core';
import { PROFILE_DIR, RUNS_DIR, VIEWPORT } from './config.mjs';
import { captureGrayOnly, computeGameAreaMae, convertWebmToMp4, prepareFrameForVision } from './media.mjs';
import { askGeminiNextAction } from './vision.mjs';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export class KklAutoRunner extends EventEmitter {
  constructor() {
    super();
    this.status = 'idle'; // idle | waiting_login | running | paused | stopping | completed | error
    this.stopRequested = false;
    this.paused = false;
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

  async smartWaitDuringCombat(page, totalWaitMs, baselineGray, runEndMs) {
    const sliceMs = 1000;
    let waited = 0;
    while (waited < totalWaitMs && Date.now() < runEndMs && !this.stopRequested) {
      while (this.paused && !this.stopRequested) await sleep(300);
      if (this.stopRequested) return false;
      const stepWait = Math.min(sliceMs, totalWaitMs - waited, Math.max(50, runEndMs - Date.now()));
      await sleep(stepWait);
      waited += stepWait;
      if (waited >= totalWaitMs || Date.now() >= runEndMs || this.stopRequested) break;
      const currGray = await captureGrayOnly(page);
      const mae = computeGameAreaMae(baselineGray, currGray);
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
      model,
      gameName,
      gameUrl,
      durationSeconds,
      targetLevel,
      stepIntervalMs,
      maxRpm,
      browserChannel,
      modules,
      skipLoginWait,
    } = runConfig;

    if (!apiKey) throw new Error('Chua co GEMINI_API_KEY trong file .env');

    const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const runDir = path.join(RUNS_DIR, runId);
    const shotsDir = path.join(runDir, 'screenshots');
    const rawVideoDir = path.join(runDir, 'raw_video');
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    fs.mkdirSync(shotsDir, { recursive: true });
    fs.mkdirSync(rawVideoDir, { recursive: true });

    this.stopRequested = false;
    this.paused = false;
    this.snapshot = {
      status: 'waiting_login',
      runId,
      runDir,
      elapsedSec: 0,
      durationSeconds,
      level: null,
      currentState: 'Đang mở game',
      rpmCurrent: 0,
      maxRpm,
      totalTokens: 0,
      apiCalls: 0,
      skippedCalls: 0,
      modelUsed: model,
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

    const modelRef = { current: model };
    const tmpApiJpgPath = path.join(runDir, '_tmp_vision_504x768.jpg');
    const fullLogs = [];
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
    const upgradeEnabled = (modules || []).some((m) => m.id === 'upgrade_power' && m.enabled);
    const altModules = (modules || []).filter((m) => m.enabled && m.id !== 'main_quest');
    let questStallClicks = 0;
    let redDotSweepUntilMs = 0;
    let altModuleUntilMs = 0;
    let totalPromptTokens = 0;
    let totalOutputTokens = 0;
    let totalTokens = 0;
    let apiCalls = 0;
    let skippedCalls = 0;
    let startMs = Date.now();

    try {
      this.context = await chromium.launchPersistentContext(PROFILE_DIR, {
        channel: browserChannel || 'chrome',
        headless: false,
        viewport: VIEWPORT,
        deviceScaleFactor: 1,
        recordVideo: { dir: rawVideoDir, size: VIEWPORT },
        args: ['--disable-blink-features=AutomationControlled'],
      });

      this.activePage = this.context.pages()[0] || (await this.context.newPage());
      this.context.on('page', async (newPage) => {
        try {
          await newPage.waitForLoadState('domcontentloaded', { timeout: 15000 });
        } catch {}
        this.activePage = newPage;
      });

      await this.activePage.goto(gameUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });

      if (!skipLoginWait) {
        await new Promise((resolve) => {
          this.readyPromiseResolve = resolve;
        });
      } else {
        await sleep(3500);
      }

      if (this.stopRequested) {
        stopReason = 'Dung truoc khi bat dau';
      } else {
        const openPages = this.context.pages().filter((p) => !p.isClosed());
        if (openPages.length > 0) {
          this.activePage = openPages[openPages.length - 1];
          await this.activePage.bringToFront().catch(() => {});
        }

        this.status = 'running';
        startMs = Date.now();
        const runEndMs = startMs + durationSeconds * 1000;
        this.emitSnapshot({ currentState: 'Đang chạy Auto-Play' });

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

          const latestPages = this.context.pages().filter((p) => !p.isClosed());
          if (latestPages.length > 0 && latestPages[latestPages.length - 1] !== this.activePage) {
            this.activePage = latestPages[latestPages.length - 1];
            await this.activePage.bringToFront().catch(() => {});
          }

          const jpgBuffer = await this.activePage.screenshot({ type: 'jpeg', quality: 82 });
          if (step === 1 || step % 15 === 0) {
            fs.writeFileSync(path.join(shotsDir, `step_${String(step).padStart(3, '0')}.jpg`), jpgBuffer);
          }

          const { apiBase64, grayBuf } = prepareFrameForVision(jpgBuffer, tmpApiJpgPath);
          const mae = computeGameAreaMae(prevGray, grayBuf);
          prevGray = grayBuf;

          // Cap nhat preview frame ngay lap tuc
          this.emitSnapshot({
            elapsedSec: Number(elapsedSec.toFixed(1)),
            latestFrame: `data:image/jpeg;base64,${apiBase64}`,
          });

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
              tokens: 0,
              reason: `Man hinh it thay doi (MAE=${mae.toFixed(1)}), bo qua API tiet kiem token`,
            };
            fullLogs.push(skipEntry);
            this.pushLog(skipEntry);
            this.emitSnapshot({ skippedCalls, currentState: 'combat (tiet kiem token)' });
            const woke = await this.smartWaitDuringCombat(this.activePage, Math.max(stepIntervalMs, 4000), grayBuf, runEndMs);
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
          if (!loopWarning && recentClicks.length >= 3) {
            const tail3 = recentClicks.slice(-3);
            const sameSpot3 = tail3.every((c) => isSameSpot(c, tail3[0]) && c.state !== 'quest_bar');
            if (sameSpot3) {
              loopWarning = true;
              modeHint = `NGOẠI LỆ KẸT >= 3 LẦN: Bạn vừa bấm (${tail3[0].x}, ${tail3[0].y}) 3 lần liên tiếp không qua bước. KHÔNG BẤM NỮA -> BẤM ĐÚNG TỌA ĐỘ NÚT X / TRỞ VỀ ĐÓNG NGAY!`;
            }
          }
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

          // RPM Guard
          if (maxRpm > 0) {
            while (!this.stopRequested) {
              const now = Date.now();
              while (apiCallTimestamps.length > 0 && now - apiCallTimestamps[0] >= 60000) {
                apiCallTimestamps.shift();
              }
              this.emitSnapshot({ rpmCurrent: apiCallTimestamps.length });
              if (apiCallTimestamps.length < maxRpm || now >= runEndMs) break;
              const waitMs = Math.min(apiCallTimestamps[0] + 60300 - now, Math.max(100, runEndMs - now));
              this.emitSnapshot({ currentState: `Giữ nhịp <= ${maxRpm} RPM...` });
              await sleep(waitMs);
            }
            if (this.stopRequested) {
              stopReason = 'Nguoi dung bam Dung';
              break;
            }
            if (Date.now() >= runEndMs) {
              stopReason = `Dat moc thoi gian ${durationSeconds}s (${(durationSeconds / 60).toFixed(1)} phut)`;
              break;
            }
          }

          let decision;
          let usage = { promptTokens: 0, outputTokens: 0, totalTokens: 0 };
          try {
            apiCallTimestamps.push(Date.now());
            const res = await askGeminiNextAction({
              apiKey,
              modelRef,
              gameName: gameName || 'Game H5',
              base64Jpg: apiBase64,
              modules,
              elapsedSec,
              durationSeconds,
              lastActionDesc,
              modeHint,
            });
            decision = res.decision;
            usage = res.usage;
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

          if (typeof decision.detected_level === 'number' && decision.detected_level > maxLevelSeen) {
            maxLevelSeen = decision.detected_level;
          }

          if (targetLevel > 0 && maxLevelSeen >= targetLevel) {
            fs.writeFileSync(path.join(shotsDir, `final_lv${maxLevelSeen}.jpg`), jpgBuffer);
            stopReason = `Dat cap do muc tieu Lv.${maxLevelSeen}`;
            fullLogs.push({ step, elapsedSec: Number(elapsedSec.toFixed(1)), ...decision, tokens: usage.totalTokens });
            break;
          }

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
            if (upgradeEnabled) {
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
          let burstUsed = 1;
          if (decision.action === 'click' && typeof decision.x_norm === 'number' && typeof decision.y_norm === 'number') {
            lastActionWasWait = false;
            pixelX = Math.max(5, Math.min(VIEWPORT.width - 5, Math.round((decision.x_norm / 1000) * VIEWPORT.width)));
            pixelY = Math.max(65, Math.min(VIEWPORT.height - 5, Math.round((decision.y_norm / 1000) * VIEWPORT.height)));
            recentClicks.push({ x: pixelX, y: pixelY, state: decision.state });
            if (recentClicks.length > 8) recentClicks.shift();

            const isQuickEquipOrTab = /mặc nhanh|sang tab|chuyển sang tab|icon/i.test(decision.reason || '');
            const requestedRepeats =
              upgradeEnabled && decision.state === 'upgrade_red_dot' && !loopWarning && !isQuickEquipOrTab
                ? Math.max(1, Math.min(6, Number(decision.repeat_clicks || 5)))
                : 1;
            burstUsed = requestedRepeats;

            if (decision.state === 'upgrade' && pixelY > 780 && pixelX < 460) {
              lastOpenedFeatureSpot = { x: pixelX, y: pixelY };
            }
            if (/trở về|thoát|đóng giao diện/i.test(decision.reason || '') && lastOpenedFeatureSpot) {
              cooldownSpots.push({ x: lastOpenedFeatureSpot.x, y: lastOpenedFeatureSpot.y, untilMs: Date.now() + 60000 });
              lastOpenedFeatureSpot = null;
            }

            const countBefore = this.context.pages().length;
            for (let b = 0; b < requestedRepeats; b += 1) {
              await this.activePage.mouse.click(pixelX, pixelY);
              if (b < requestedRepeats - 1) await sleep(280);
            }

            if (requestedRepeats > 1 && grayBuf) {
              await sleep(350);
              const afterBurstGray = await captureGrayOnly(this.activePage);
              const burstMae = computeGameAreaMae(grayBuf, afterBurstGray);
              if (burstMae !== null && burstMae < 3.5) {
                cooldownSpots.push({ x: pixelX, y: pixelY, untilMs: Date.now() + 60000 });
                if (lastOpenedFeatureSpot) {
                  cooldownSpots.push({ x: lastOpenedFeatureSpot.x, y: lastOpenedFeatureSpot.y, untilMs: Date.now() + 60000 });
                  lastOpenedFeatureSpot = null;
                }
              }
            }

            if (/chơi ngay/i.test(decision.reason || '')) {
              await sleep(4000);
              const pagesAfter = this.context.pages().filter((p) => !p.isClosed());
              if (pagesAfter.length > countBefore) {
                this.activePage = pagesAfter[pagesAfter.length - 1];
                await this.activePage.bringToFront().catch(() => {});
              }
            }
          } else {
            lastActionWasWait = true;
          }

          if (decision.uncertain_note) {
            const uItem = { step, elapsedSec: Number(elapsedSec.toFixed(1)), note: decision.uncertain_note };
            this.snapshot.uncertainItems.push(uItem);
            this.emit('update', { type: 'uncertain', data: uItem });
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
          fullLogs.push(entry);
          this.pushLog(entry);
          this.emitSnapshot({
            elapsedSec: Number(((Date.now() - startMs) / 1000).toFixed(1)),
            level: maxLevelSeen || null,
            currentState: decision.state,
            rpmCurrent: apiCallTimestamps.filter((t) => Date.now() - t < 60000).length,
            totalTokens,
            apiCalls,
            modelUsed: modelRef.current,
            lastClick: pixelX !== null ? { x: pixelX, y: pixelY, repeat: burstUsed } : null,
          });

          if (decision.action === 'wait') {
            const woke = await this.smartWaitDuringCombat(this.activePage, Math.max(stepIntervalMs, 4000), grayBuf, runEndMs);
            if (woke) lastActionWasWait = false;
          } else {
            let delayMs = stepIntervalMs;
            if (decision.state === 'upgrade_red_dot') delayMs = 600;
            else if (decision.state === 'tutorial_ring' || decision.state === 'quest_bar' || decision.state === 'dialogue') delayMs = 800;
            else if (['side_quest', 'upgrade', 'quest_blocked', 'red_dot_done', 'event_claim', 'scout_shop'].includes(decision.state)) delayMs = 1100;
            await sleep(delayMs);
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
        if (this.activePage && !this.activePage.isClosed()) {
          const finalPng = await this.activePage.screenshot({ type: 'png' });
          fs.writeFileSync(path.join(shotsDir, 'final.png'), finalPng);
        }
      } catch {}

      const totalElapsed = ((Date.now() - startMs) / 1000).toFixed(1);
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

      const mp4Path = convertWebmToMp4(srcWebm, path.join(runDir, 'gameplay_test.mp4'));
      fs.writeFileSync(path.join(runDir, 'steps_log.json'), JSON.stringify(fullLogs, null, 2), 'utf8');

      const uncertainItems = fullLogs.filter((l) => l.uncertain_note);
      const summaryMd = [
        `# KKL Auto - Kết Quả Test Gameplay`,
        `- **Game**: ${gameName || 'Game H5'} (${gameUrl})`,
        `- **Model Vision**: ${modelRef.current}`,
        `- **Thời gian chạy**: ${totalElapsed}s`,
        `- **Level cao nhất ghi nhận**: ${maxLevelSeen || 'Chưa đọc được'}`,
        `- **Lý do dừng**: ${stopReason}`,
        `- **Tổng số bước**: ${fullLogs.length} (Gọi API: ${apiCalls} | Bỏ qua nhờ Frame-Diff: ${skippedCalls})`,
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
        ...fullLogs.map(
          (l) =>
            `- \`${l.elapsedSec}s\` [Step ${l.step} | Lv:${l.detected_level ?? '?'}${l.tokens ? ` | ${l.tokens} tok` : ''}] **${l.state}** → \`${l.action}\` (${l.x ?? '-'}, ${l.y ?? '-'}${l.repeat > 1 ? ` x${l.repeat}` : ''}): ${l.reason || l.error}`
        ),
      ].join('\n');
      const reportPath = path.join(runDir, 'report.md');
      fs.writeFileSync(reportPath, summaryMd, 'utf8');

      if (this.status !== 'error') this.status = 'completed';
      this.emitSnapshot({
        mp4Path,
        reportPath,
        currentState: stopReason,
      });
    }
  }
}
