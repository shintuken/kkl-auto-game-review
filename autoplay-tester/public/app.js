let modules = [];
let games = [];
let selectedGameId = null;
let editingGameId = null;
let dragSrcIndex = null;
let lastState = null;
let activePreset = 'autoplay';
let renderedFeedbackKey = null;
const DURATION_STORAGE_KEY = 'kkl_duration_min';
const MAX_RPM_STORAGE_KEY = 'kkl_max_rpm';
const MAX_RPM_ENV_SYNC_KEY = 'kkl_env_max_rpm';
const MODULES_STORAGE_KEY = 'kkl_modules_v1';
const GOAL_STORAGE_KEY = 'kkl_session_goal_v1';

function formatCompactNumber(num) {
  if (num === null || num === undefined || !Number.isFinite(Number(num))) return '-';
  const n = Math.round(Number(num));
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2).replace(/\.00$/, '')}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2).replace(/\.00$/, '')}M`;
  if (abs >= 1e4) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
}

function applyGoalPresetToModules(goal) {
  const orderByGoal = {
    level: ['main_quest', 'dungeon_boss', 'claim_events', 'upgrade_power', 'scout_shop'],
    power: ['upgrade_power', 'main_quest', 'dungeon_boss', 'claim_events', 'scout_shop'],
    both: ['main_quest', 'upgrade_power', 'dungeon_boss', 'claim_events', 'scout_shop'],
  };
  const order = orderByGoal[goal] || orderByGoal.both;
  const rankMap = new Map(order.map((id, i) => [id, i]));
  modules.sort((a, b) => (rankMap.get(a.id) ?? 99) - (rankMap.get(b.id) ?? 99));
  if (goal === 'level') {
    modules.forEach((m) => {
      if (m.id === 'main_quest' || m.id === 'dungeon_boss') m.enabled = true;
    });
  } else if (goal === 'power') {
    modules.forEach((m) => {
      if (m.id === 'upgrade_power' || m.id === 'main_quest') m.enabled = true;
    });
  }
  saveModulesToStorage();
  renderModules();
}

function saveModulesToStorage() {
  try {
    localStorage.setItem(MODULES_STORAGE_KEY, JSON.stringify(modules));
  } catch {}
}

function restoreModulesFromStorage(defaultMods) {
  const base = Array.isArray(defaultMods) ? defaultMods : [];
  try {
    const raw = localStorage.getItem(MODULES_STORAGE_KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw);
    if (!Array.isArray(saved) || saved.length === 0) return base;
    const byId = new Map(base.map((m) => [m.id, m]));
    const restored = [];
    const seen = new Set();
    for (const item of saved) {
      const def = byId.get(item?.id);
      if (!def || seen.has(def.id)) continue;
      seen.add(def.id);
      restored.push({
        ...def,
        enabled: item.enabled !== undefined ? Boolean(item.enabled) : def.enabled,
        options: { ...(def.options || {}), ...(item.options || {}) },
      });
    }
    for (const def of base) {
      if (!seen.has(def.id)) restored.push(def);
    }
    return restored.length > 0 ? restored : base;
  } catch {
    return base;
  }
}
let envApiSummary = { geminiKeysCount: 1, openaiKeysCount: 0, openaiModel: 'gpt-4.1-mini' };

const el = (id) => document.getElementById(id);

function formatRpmBadge(cur, maxVal, includeCur = true) {
  const isPaidTier = maxVal === 0 || maxVal > 15;
  const label = isPaidTier ? 'Tier 1 / High RPM' : 'Free Tier Safe';
  const maxStr = maxVal === 0 ? '∞' : String(maxVal);
  return includeCur ? `${label}: ${cur}/${maxStr} RPM` : `${label}: ${maxStr} RPM`;
}

function updateRpdHint() {
  const hint = el('rpdEstimateHint');
  if (!hint) return;
  const rpm = getMaxRpm();
  const strat = el('visionStrategy')?.value || 'auto_fallback';
  const gCount = envApiSummary.geminiKeysCount || 0;
  const oCount = envApiSummary.openaiKeysCount || 0;
  const isPaidOrHighRpm = rpm === 0 || rpm > 15;
  const parts = [];
  if (gCount > 0) {
    parts.push(
      isPaidOrHighRpm
        ? `${gCount} Gemini Key (Paid / High RPM: ${rpm === 0 ? 'Không giới hạn' : `${rpm} RPM`})`
        : `${gCount} Gemini Key (~${(gCount * 1000).toLocaleString()} RPD)`
    );
  } else {
    parts.push('0 Gemini Key');
  }
  if (oCount > 0) parts.push(`OpenAI (${envApiSummary.openaiModel})`);
  if (gCount > 0 && strat !== 'openai_only' && !isPaidOrHighRpm) {
    const effectiveRpm = strat === 'round_robin' && gCount > 0 && oCount > 0 ? Math.max(1, rpm) * 0.5 : Math.max(1, rpm);
    const estMinutes = Math.round((gCount * 1000) / Math.max(1, effectiveRpm * 0.78));
    parts.push(`Ước tính chạy ~${estMinutes}p/ngày ở ${rpm} RPM`);
  }
  hint.textContent = parts.join(' · ');
}

function parseGiftcodes(raw) {
  return String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function updateGiftcodeCount() {
  const count = parseGiftcodes(el('giftcodeList')?.value).length;
  const badge = el('giftcodeCountBadge');
  if (badge) badge.textContent = `${count} mã`;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatSec(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = String(Math.floor(s / 60)).padStart(2, '0');
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

function getSelectedGame() {
  if (selectedGameId === '__custom__') return null;
  return games.find((g) => g.id === selectedGameId) || null;
}

function syncPlatformVisibility() {
  const g = getSelectedGame();
  const isMuMu = g?.platform === 'mumu';
  const isCustomWeb = !g;
  const isEditing = !el('addGameBox').classList.contains('hidden');
  const isGiftcode = activePreset === 'giftcode';
  el('urlGroup').classList.toggle('hidden', isMuMu || !isCustomWeb);
  el('gameProfileSummary').classList.toggle('hidden', !isEditing && !isCustomWeb);
  el('mumuStatusGroup').classList.toggle('hidden', !isMuMu);
  el('sessionGoalGroup')?.classList.toggle('hidden', isGiftcode);
  el('autoplayModulesSection').classList.toggle('hidden', isGiftcode);
  el('durationGroup').classList.toggle('hidden', isGiftcode);
  el('giftcodePanel').classList.toggle('hidden', !isGiftcode);
  el('giftcodeDelayGroup').classList.toggle('hidden', !isGiftcode);
  if (isGiftcode) {
    el('btnStart').textContent = isMuMu ? '🎁 KẾT NỐI MUMU & NHẬP CODE' : '🎁 MỞ GAME & NHẬP CODE';
  } else {
    el('btnStart').textContent = isMuMu ? '▶ KẾT NỐI MUMU' : '▶ MỞ GAME';
  }
}

function updateProfileSummary() {
  syncPlatformVisibility();
  const g = getSelectedGame();
  const box = el('gameProfileSummary');
  if (!g) {
    box.textContent = 'URL tùy chỉnh · Mặc định Dọc 9:16 · Tiếng Việt';
    applyPreviewOrientation('portrait');
    return;
  }
  const platLabel = g.platform === 'mumu' ? 'MuMu ADB' : 'Web H5';
  const orientLabel = g.orientation === 'landscape' ? 'Ngang 16:9 (AI 768×432)' : 'Dọc 9:16 (AI 504×768)';
  const langLabel = g.language === 'zh' ? 'Tiếng Trung' : g.language === 'en' ? 'Tiếng Anh' : 'Tiếng Việt';
  const genreLabel = g.genre && g.genre !== 'auto'
    ? Array.from(el('newGameGenre').options).find((option) => option.value === g.genre)?.label
    : '';
  const dragLabel = g.allowDrag ? ' · Có kéo thả' : '';
  const pkgLabel = g.platform === 'mumu' && g.packageName ? ` · App: ${g.packageName}` : '';
  const resLabel = g.researchNotes ? ' · 🌐 Đã Research' : '';
  const noteText = g.aiNotes ? ` | Note: ${g.aiNotes}` : ' | Chưa có Note riêng';
  box.textContent = `${platLabel} · ${orientLabel} · ${langLabel}${genreLabel ? ` · ${genreLabel}` : ''}${dragLabel}${pkgLabel}${resLabel}${noteText}`;
  if (!lastState || !['running', 'paused', 'waiting_login'].includes(lastState.status)) {
    applyPreviewOrientation(g.orientation);
  }
}

function applyPreviewOrientation(orientation) {
  const isLand = orientation === 'landscape';
  document.querySelector('.monitor-grid').classList.toggle('landscape-mode', isLand);
  document.querySelector('.preview-stage').classList.toggle('landscape', isLand);
}

function renderGames(targetIdOrUrl) {
  const sel = el('gameSelect');
  sel.innerHTML = '';
  games.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g.id;
    const plat = g.platform === 'mumu' ? 'MuMu' : 'Web';
    const tag = g.orientation === 'landscape' ? '16:9' : '9:16';
    opt.textContent = `[${plat} ${tag}] ${g.name}`;
    sel.appendChild(opt);
  });
  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = 'URL Web tùy chỉnh (nhập tay)';
  sel.appendChild(customOpt);

  const match =
    games.find((g) => g.id === targetIdOrUrl) ||
    games.find((g) => g.url && g.url === targetIdOrUrl) ||
    games[0];
  if (match) {
    selectedGameId = match.id;
    sel.value = match.id;
    el('gameUrl').value = match.url || '';
    el('giftcodeGuide').value = match.giftcodeGuide || '';
  } else {
    selectedGameId = '__custom__';
    sel.value = '__custom__';
    el('gameUrl').value = targetIdOrUrl || '';
    el('giftcodeGuide').value = '';
  }
  updateProfileSummary();
  if (getSelectedGame()?.platform === 'mumu') checkMuMuStatus(false);
}

async function fetchInitialConfig() {
  const res = await fetch('/api/config');
  const cfg = await res.json();
  games = cfg.games || [];
  envApiSummary = {
    geminiKeysCount: cfg.geminiKeysCount ?? (cfg.hasApiKey ? 1 : 0),
    openaiKeysCount: cfg.openaiKeysCount || 0,
    openaiModel: cfg.openaiModel || 'gpt-4.1-mini',
  };
  renderGames(cfg.gameUrl || '');
  const savedDuration = Number(localStorage.getItem(DURATION_STORAGE_KEY));
  const initialMin = Number.isFinite(savedDuration) && savedDuration >= 1 ? savedDuration : cfg.durationMinutes || 5;
  el('durationMin').value = initialMin;

  const envMaxRpm = cfg.maxRpm ?? 15;
  const lastEnvMaxRpm = localStorage.getItem(MAX_RPM_ENV_SYNC_KEY);
  const envChanged = lastEnvMaxRpm !== String(envMaxRpm);
  if (envChanged) {
    localStorage.setItem(MAX_RPM_ENV_SYNC_KEY, String(envMaxRpm));
    localStorage.setItem(MAX_RPM_STORAGE_KEY, String(envMaxRpm));
  }
  const savedMaxRpmRaw = localStorage.getItem(MAX_RPM_STORAGE_KEY);
  const savedMaxRpm = savedMaxRpmRaw !== null && savedMaxRpmRaw !== '' ? Number(savedMaxRpmRaw) : NaN;
  const initialMaxRpm = Number.isFinite(savedMaxRpm) && savedMaxRpm >= 0 ? savedMaxRpm : envMaxRpm;
  el('maxRpm').value = initialMaxRpm;

  syncIdlePreviewMetrics();
  if (cfg.visionStrategy && el('visionStrategy')) {
    el('visionStrategy').value = cfg.visionStrategy;
  }
  updateRpdHint();
  const savedGoal = localStorage.getItem(GOAL_STORAGE_KEY);
  if (el('sessionGoal') && ['level', 'power', 'both'].includes(savedGoal)) {
    el('sessionGoal').value = savedGoal;
  }
  modules = restoreModulesFromStorage(cfg.defaultModules || []);
  renderModules();
}

function getDurationMinutes() {
  const raw = Number(el('durationMin')?.value);
  return Number.isFinite(raw) && raw >= 1 ? raw : 5;
}

function getMaxRpm() {
  const rawStr = String(el('maxRpm')?.value ?? '').trim();
  if (rawStr === '') return 15;
  const raw = Number(rawStr);
  return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : 15;
}

function syncIdlePreviewMetrics() {
  if (!lastState || lastState.status === 'idle') {
    const targetSec = Math.round(getDurationMinutes() * 60);
    const maxRpmVal = getMaxRpm();
    if (el('kpiTime')) el('kpiTime').textContent = `00:00 / ${formatSec(targetSec)}`;
    if (el('kpiRpmTok')) el('kpiRpmTok').textContent = `0/${maxRpmVal === 0 ? '∞' : maxRpmVal} | 0 Tok`;
    if (el('rpmPill')) el('rpmPill').textContent = formatRpmBadge(0, maxRpmVal, true);
  }
}

function renderModules() {
  const list = el('moduleList');
  list.innerHTML = '';
  let enabledRank = 0;

  modules.forEach((mod, idx) => {
    if (mod.enabled) enabledRank += 1;
    const card = document.createElement('div');
    card.className = `module-card ${mod.enabled ? 'enabled' : 'disabled'}`;
    card.draggable = true;
    card.dataset.index = String(idx);

    card.addEventListener('dragstart', () => {
      dragSrcIndex = idx;
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
    card.addEventListener('dragover', (e) => e.preventDefault());
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      if (dragSrcIndex === null || dragSrcIndex === idx) return;
      const [moved] = modules.splice(dragSrcIndex, 1);
      modules.splice(idx, 0, moved);
      dragSrcIndex = null;
      saveModulesToStorage();
      renderModules();
    });

    const rankBadge = mod.enabled ? `#${enabledRank}` : 'Tắt';
    let extraOpts = '';
    if (mod.id === 'upgrade_power') {
      extraOpts = `<div class="module-opts">
        <label><input type="checkbox" data-opt="burstRedDot" ${mod.options?.burstRedDot !== false ? 'checked' : ''}/> Bấm liên tục chấm đỏ (x5)</label>
        <label><input type="checkbox" data-opt="includeQuickEquip" ${mod.options?.includeQuickEquip ? 'checked' : ''}/> Cho phép Mặc nhanh (1 lần)</label>
      </div>`;
    } else if (mod.id === 'scout_shop') {
      extraOpts = `<div class="module-opts">
        <label><input type="checkbox" data-opt="lastMinutesOnly" ${mod.options?.lastMinutesOnly ? 'checked' : ''}/> Chỉ mở ở 90 giây cuối phiên</label>
      </div>`;
    }

    card.innerHTML = `
      <div class="module-top">
        <span class="drag-handle" title="Kéo để đổi ưu tiên">⋮⋮</span>
        <input type="checkbox" class="mod-toggle" ${mod.enabled ? 'checked' : ''} />
        <span class="rank-badge">${rankBadge}</span>
        <div class="module-info">
          <div class="module-title">${esc(mod.title)}</div>
          <div class="module-sub">${esc(mod.subtitle)}</div>
        </div>
        <div class="move-btns">
          <button type="button" class="btn-mini btn-up" title="Lên">↑</button>
          <button type="button" class="btn-mini btn-down" title="Xuống">↓</button>
        </div>
      </div>
      ${extraOpts}
    `;

    card.querySelector('.mod-toggle').addEventListener('change', (e) => {
      mod.enabled = e.target.checked;
      saveModulesToStorage();
      renderModules();
    });

    card.querySelector('.btn-up').addEventListener('click', () => {
      if (idx === 0) return;
      [modules[idx - 1], modules[idx]] = [modules[idx], modules[idx - 1]];
      saveModulesToStorage();
      renderModules();
    });

    card.querySelector('.btn-down').addEventListener('click', () => {
      if (idx === modules.length - 1) return;
      [modules[idx + 1], modules[idx]] = [modules[idx], modules[idx + 1]];
      saveModulesToStorage();
      renderModules();
    });

    card.querySelectorAll('[data-opt]').forEach((input) => {
      input.addEventListener('change', (e) => {
        mod.options = mod.options || {};
        mod.options[e.target.dataset.opt] = e.target.checked;
        saveModulesToStorage();
      });
    });

    list.appendChild(card);
  });
}

function applyPreset(name) {
  activePreset = name === 'giftcode' ? 'giftcode' : 'autoplay';
  document.querySelectorAll('.preset-btn').forEach((b) => b.classList.toggle('active', b.dataset.preset === activePreset));
  syncPlatformVisibility();
}

function syncEditorPlatformFields() {
  const isMuMu = el('newGamePlatform').value === 'mumu';
  el('newGameUrl').classList.toggle('hidden', isMuMu);
  el('mumuEditorFields').classList.toggle('hidden', !isMuMu);
}

function openGameEditor(gameToEdit) {
  editingGameId = gameToEdit ? gameToEdit.id : null;
  el('gameEditorTitle').textContent = gameToEdit ? `Sửa hồ sơ: ${gameToEdit.name}` : 'Thêm game mới';
  el('newGameName').value = gameToEdit ? gameToEdit.name : '';
  if (el('newGameNativeName')) el('newGameNativeName').value = gameToEdit?.nativeName || '';
  el('newGamePlatform').value = gameToEdit?.platform || 'web';
  el('newGameUrl').value = gameToEdit ? gameToEdit.url : '';
  el('newGameAdbDevice').value = gameToEdit?.adbDevice || '';
  el('newGamePackage').value = gameToEdit?.packageName || '';
  el('newGameOrientation').value = gameToEdit?.orientation || 'portrait';
  el('newGameLang').value = gameToEdit?.language || 'vi';
  el('newGameGenre').value = gameToEdit?.genre || 'auto';
  el('newGameAllowDrag').checked = Boolean(gameToEdit?.allowDrag);
  el('newGameNotes').value = gameToEdit?.aiNotes || '';
  if (el('newGameResearchNotes')) el('newGameResearchNotes').value = gameToEdit?.researchNotes || '';
  if (el('newGameLearnedNotes')) el('newGameLearnedNotes').value = gameToEdit?.learnedNotes || '';
  el('newGameGiftcodeGuide').value = gameToEdit?.giftcodeGuide || '';
  if (el('researchStatusHint')) {
    el('researchStatusHint').textContent = gameToEdit?.researchNotes
      ? 'Đã có kiến thức Research — có thể bấm lại để cập nhật'
      : 'Tìm mẹo cày Lv, tăng Lực chiến & bẫy UI qua Google Search';
  }
  syncEditorPlatformFields();
  el('addGameBox').classList.remove('hidden');
  syncPlatformVisibility();
}

async function checkMuMuStatus(fillEditor = false) {
  el('mumuStatusText').textContent = 'Đang dò MuMu Player qua ADB...';
  try {
    const res = await fetch('/api/mumu/status');
    const data = await res.json();
    const online = (data.devices || []).filter((d) => d.status === 'device');
    if (!data.adbExists) {
      el('mumuStatusText').textContent = 'Không tìm thấy adb.exe của MuMu';
      return;
    }
    if (online.length === 0) {
      el('mumuStatusText').textContent = 'Chưa thấy MuMu chạy (hãy mở MuMu Player trước)';
    } else {
      const recLabel = data.scrcpyFound ? 'scrcpy' : 'ADB screenrecord';
      el('mumuStatusText').textContent = `Đã kết nối: ${online.map((d) => d.id).join(', ')} (Quay: ${recLabel})`;
      if (fillEditor && !el('newGameAdbDevice').value.trim()) {
        el('newGameAdbDevice').value = online[0].id;
      }
      const dl = el('mumuPackageList');
      dl.innerHTML = (data.packages || []).map((p) => `<option value="${esc(p)}"></option>`).join('');
    }
  } catch {
    el('mumuStatusText').textContent = 'Lỗi kiểm tra MuMu';
  }
}

function renderState(s) {
  lastState = s;
  const statusMap = {
    idle: 'Sẵn sàng',
    waiting_login: 'Chờ sẵn sàng',
    running: 'Đang chạy',
    paused: 'Tạm dừng',
    stopping: 'Đang dừng...',
    completed: 'Hoàn tất',
    error: 'Lỗi',
  };

  el('statusPill').textContent = statusMap[s.status] || s.status;
  el('kpiState').textContent = s.currentState || '-';
  el('kpiTime').textContent =
    s.mode === 'giftcode' && s.giftcodeProgress
      ? `Mã ${s.giftcodeProgress.current || 0}/${s.giftcodeProgress.total || 0} (${formatSec(s.elapsedSec)})`
      : s.status === 'idle'
      ? `00:00 / ${formatSec(getDurationMinutes() * 60)}`
      : `${formatSec(s.elapsedSec)} / ${formatSec(s.durationSeconds)}`;
  el('btnConfirmReady').textContent = s.mode === 'giftcode' ? '🎁 BẮT ĐẦU NHẬP CODE' : '▶ BẮT ĐẦU AUTO-PLAY';
  el('kpiLevel').textContent = s.level
    ? `Lv.${s.level}${s.levelDelta > 0 ? ` (+${s.levelDelta})` : ''}`
    : 'Lv.-';
  if (el('kpiPower')) {
    el('kpiPower').textContent = s.power
      ? `${formatCompactNumber(s.power)}${s.powerDelta > 0 ? ` (+${formatCompactNumber(s.powerDelta)})` : ''}`
      : '-';
  }
  const tokLabel = s.totalTokens >= 1000 ? `${(s.totalTokens / 1000).toFixed(1)}K` : String(s.totalTokens || 0);
  const rpmCur = s.rpmCurrent || 0;
  const rpmMax = s.status === 'idle' ? getMaxRpm() : s.maxRpm ?? getMaxRpm();
  const isAtRpmLimit = rpmMax > 0 && rpmCur >= rpmMax;
  const kpiRpmTok = el('kpiRpmTok');
  kpiRpmTok.textContent = `${rpmCur}/${rpmMax} | ${tokLabel} Tok`;
  kpiRpmTok.className = `kpi-val ${isAtRpmLimit ? 'accent-red' : 'accent-green'}`;
  const rpmCard = el('rpmCard');
  if (rpmCard) {
    rpmCard.className = `kpi-card ${isAtRpmLimit ? 'kpi-rpm-limit' : 'kpi-rpm-ok'}`;
  }

  const rpmPill = el('rpmPill');
  rpmPill.textContent = formatRpmBadge(rpmCur, rpmMax, true);
  rpmPill.className = `pill ${isAtRpmLimit ? 'pill-red' : 'pill-green'}`;

  const active = ['waiting_login', 'running', 'paused', 'stopping'].includes(s.status);
  el('loginBanner').classList.toggle('hidden', s.status !== 'waiting_login');
  el('btnStart').disabled = active;
  el('btnPause').disabled = !(s.status === 'running' || s.status === 'paused');
  el('btnPause').textContent = s.status === 'paused' ? '▶ TIẾP TỤC' : '⏸ TẠM DỪNG';
  el('btnStop').disabled = !active;
  if (el('btnFocusGame')) {
    el('btnFocusGame').disabled = !active || s.platform === 'mumu';
  }

  if (s.orientation) applyPreviewOrientation(s.orientation);

  if (s.latestFrame) {
    el('previewImg').src = s.latestFrame;
    el('previewImg').classList.remove('hidden');
    el('previewEmpty').classList.add('hidden');
  }
  const vw = s.viewport?.width || (s.orientation === 'landscape' ? 1280 : 600);
  const vh = s.viewport?.height || (s.orientation === 'landscape' ? 720 : 914);
  if (s.lastClick && s.lastClick.x != null) {
    const marker = el('clickMarker');
    marker.style.left = `${(s.lastClick.x / vw) * 100}%`;
    marker.style.top = `${(s.lastClick.y / vh) * 100}%`;
    marker.classList.remove('hidden');
    el('clickCoordLabel').textContent = `Click gần nhất: (${s.lastClick.x}, ${s.lastClick.y})${s.lastClick.repeat > 1 ? ` x${s.lastClick.repeat}` : ''}`;
  }

  el('btnOpenVideo').disabled = !s.mp4Path;
  el('btnOpenReport').disabled = !s.reportPath;
  el('btnOpenFolder').disabled = !s.runDir;

  renderLogs(s.logs || []);
  renderUncertain(s.uncertainItems || []);
  renderPostRunFeedback(s.postRunFeedback || null);
}

function renderPostRunFeedback(fb) {
  const panel = el('feedbackPanel');
  if (!panel) return;
  if (!fb) {
    renderedFeedbackKey = null;
    panel.classList.add('hidden');
    return;
  }
  const key = `${fb.runId || ''}:${fb.answered ? '1' : '0'}:${(fb.questions_for_user || []).length}:${(fb.human_interventions || []).length}`;
  panel.classList.remove('hidden');
  if (renderedFeedbackKey === key) return;
  renderedFeedbackKey = key;

  const titleEl = panel.querySelector('.feedback-head strong');
  if (titleEl) {
    titleEl.textContent = `🧠 AI Tự Học & Hỏi Phản Hồi — ${fb.gameName || 'Game'}${fb.runId ? ` (${fb.runId})` : ''}`;
  }

  const badge = el('feedbackBadge');
  if (badge) {
    badge.textContent = fb.answered ? 'Đã lưu kiến thức cho AI' : 'Chờ bạn phản hồi';
    badge.className = `pill ${fb.answered ? 'pill-green' : 'pill-amber'}`;
  }

  const goalBox = el('feedbackGoalBox');
  if (goalBox) {
    const gm = fb.growthMetrics || null;
    const hasGoalData = Boolean(fb.goal_status && fb.goal_status !== 'unknown') || Boolean(fb.growth_diagnosis) || Boolean(gm);
    goalBox.classList.toggle('hidden', !hasGoalData);
    if (hasGoalData) {
      const statusLabels = {
        achieved: { text: '✅ Đạt mục tiêu', cls: 'pill-green' },
        partial: { text: '🟡 Đạt một phần', cls: 'pill-amber' },
        stalled: { text: '⚠️ Chững lại / Không tăng', cls: 'pill-red' },
        unknown: { text: 'ℹ️ Chưa đủ dữ liệu', cls: 'pill-amber' },
      };
      const st = statusLabels[fb.goal_status] || statusLabels.unknown;
      const goalNames = {
        level: 'Tăng Level',
        power: 'Tăng Lực chiến',
        both: 'Level & Lực chiến',
      };
      const chips = [`<span class="pill ${st.cls}">${st.text}</span>`];
      chips.push(`<span class="goal-chip">Mục tiêu: ${esc(goalNames[fb.sessionGoal || gm?.sessionGoal] || 'Cân bằng')}</span>`);
      if (gm?.startLevel != null && gm?.endLevel != null) {
        const dLv = gm.deltaLevel ?? gm.endLevel - gm.startLevel;
        chips.push(`<span class="goal-chip">Lv.${gm.startLevel} → Lv.${gm.endLevel} (${dLv >= 0 ? '+' : ''}${dLv})</span>`);
      } else if (gm?.maxLevelSeen) {
        chips.push(`<span class="goal-chip">Cao nhất Lv.${gm.maxLevelSeen}</span>`);
      }
      if (gm?.startPower != null && gm?.endPower != null) {
        const dPw = gm.deltaPower ?? gm.endPower - gm.startPower;
        chips.push(
          `<span class="goal-chip">LC ${formatCompactNumber(gm.startPower)} → ${formatCompactNumber(gm.endPower)} (${dPw >= 0 ? '+' : ''}${formatCompactNumber(dPw)})</span>`
        );
      }
      goalBox.innerHTML = `<div class="goal-metrics-row">${chips.join('')}</div>${
        fb.growth_diagnosis ? `<div class="goal-diagnosis">${esc(fb.growth_diagnosis)}</div>` : ''
      }`;
    }
  }

  el('feedbackSummary').textContent = fb.summary || 'Đã hoàn tất phiên chạy.';

  const learned = Array.isArray(fb.auto_learned) ? fb.auto_learned : [];
  el('feedbackLearnedWrap').classList.toggle('hidden', learned.length === 0);
  el('feedbackLearnedList').innerHTML = learned.map((item) => `<li>${esc(item)}</li>`).join('');

  const interventions = Array.isArray(fb.human_interventions) ? fb.human_interventions : [];
  el('feedbackInterventionsCount').textContent = String(interventions.length);
  el('feedbackInterventionsWrap').classList.toggle('hidden', interventions.length === 0);
  const savedIntAnswers = Array.isArray(fb.interventionAnswers) ? fb.interventionAnswers : [];
  el('feedbackInterventions').innerHTML = interventions
    .map((h, idx) => {
      const actionTxt =
        h.kind === 'drag'
          ? `Kéo (${h.x},${h.y}) → (${h.toX},${h.toY}) [${h.dir}] (${h.holdMs || 0}ms)`
          : h.kind === 'key'
          ? `Phím [${h.key}]`
          : `Click (${h.x},${h.y})`;
      const summaryLabel = `${h.elapsedSec}s @ ${h.screenState}: ${actionTxt}`;
      const prevAns = savedIntAnswers[idx]?.answer || '';
      const dotStart =
        h.xNorm != null && h.yNorm != null
          ? `<span class="h-dot" style="left:${Math.min(98, Math.max(2, h.xNorm / 10))}%;top:${Math.min(98, Math.max(2, h.yNorm / 10))}%"></span>`
          : '';
      const dotEnd =
        h.kind === 'drag' && h.toXNorm != null && h.toYNorm != null
          ? `<span class="h-dot-end" style="left:${Math.min(98, Math.max(2, h.toXNorm / 10))}%;top:${Math.min(98, Math.max(2, h.toYNorm / 10))}%"></span>`
          : '';
      const thumbHtml = h.screenshotName
        ? `<div class="h-thumb-wrap" title="Đỏ: điểm bắt đầu/click · Xanh: điểm kết thúc kéo">
             <img src="/api/run-file?type=intervention&name=${encodeURIComponent(h.screenshotName)}" alt="${esc(h.id)}" />
             ${dotStart}${dotEnd}
           </div>`
        : '';
      return `<div class="feedback-h-item">
        ${thumbHtml}
        <div class="h-body">
          <div class="h-meta">#${idx + 1} · ${esc(h.elapsedSec)}s (sau Step ${esc(h.stepAfter)} · màn hình: ${esc(h.screenState)})</div>
          <div class="h-sub"><strong>${esc(actionTxt)}</strong>${h.inIframe ? ' (trong iframe)' : ''} · Trước đó bot: ${esc(String(h.lastBotAction || '').slice(0, 70))}</div>
          <input type="text" class="feedback-h-input" data-h-summary="${esc(summaryLabel)}" value="${esc(prevAns)}" placeholder="Giải thích vì sao bạn tự thao tác ở màn hình này..." />
        </div>
      </div>`;
    })
    .join('');

  const qs = Array.isArray(fb.questions_for_user) ? fb.questions_for_user : [];
  el('feedbackQuestionsWrap').classList.toggle('hidden', qs.length === 0);
  const savedAnswers = Array.isArray(fb.userAnswers) ? fb.userAnswers : [];
  el('feedbackQuestions').innerHTML = qs
    .map((q, idx) => {
      const prevAns = savedAnswers[idx]?.answer || '';
      return `<div class="feedback-q-item">
        <div class="feedback-q-text">Q${idx + 1}: ${esc(q.question)}</div>
        ${q.context ? `<div class="feedback-q-ctx">Bối cảnh: ${esc(q.context)}</div>` : ''}
        <input type="text" class="feedback-q-input" data-q-index="${idx}" data-question="${esc(q.question)}" value="${esc(prevAns)}" placeholder="Nhập câu trả lời / cách xử lý đúng cho AI..." />
      </div>`;
    })
    .join('');

  el('feedbackGeneralNote').value = fb.generalNote || '';
  el('btnSubmitFeedback').disabled = false;
  el('btnSubmitFeedback').textContent = fb.answered ? '💾 Cập nhật lại phản hồi cho AI' : '💾 Lưu & Dạy AI cho lần chạy sau';

  // Dong bo lai learnedNotes moi nhat tu server sau khi AI tu rut kinh nghiem
  fetch('/api/config')
    .then((r) => r.json())
    .then((cfg) => {
      if (Array.isArray(cfg.games)) games = cfg.games;
    })
    .catch(() => {});
}

function renderLogs(items) {
  const box = el('logList');
  if (!items.length) {
    box.innerHTML = '<div class="empty-note">Chưa có thao tác nào.</div>';
    return;
  }
  box.innerHTML = items
    .slice(0, 40)
    .map(
      (l) => `<div class="log-item${l.state === 'human_help' ? ' human-help' : ''}">
        <div class="log-meta">
          <span><span class="tag">${esc(l.state)}</span> · ${esc(l.elapsedSec)}s (Step ${esc(l.step)})</span>
          <span>${
            l.x != null
              ? `(${esc(l.x)},${esc(l.y)})${l.to_x != null ? `→(${esc(l.to_x)},${esc(l.to_y)})` : ''}${l.move_dir ? ` [${esc(l.move_dir)}]` : ''}${l.repeat > 1 ? ` x${esc(l.repeat)}` : ''}`
              : esc(l.action)
          } · ${esc(l.tokens || 0)} tok</span>
        </div>
        <div>${esc(l.reason || '')}</div>
      </div>`
    )
    .join('');
}

function renderUncertain(items) {
  el('uncertainCount').textContent = String(items.length);
  const box = el('uncertainList');
  if (!items.length) {
    box.innerHTML = '<div class="empty-note">Không có cảnh báo.</div>';
    return;
  }
  box.innerHTML = items
    .map((u) => `<div class="uncertain-item">• <strong>${esc(u.elapsedSec)}s</strong> [Step ${esc(u.step)}]: ${esc(u.note)}</div>`)
    .join('');
}

function connectEvents() {
  const es = new EventSource('/api/events');
  es.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'snapshot') renderState(msg.data);
    else if (msg.type === 'log' && lastState) {
      lastState.logs = [msg.data, ...(lastState.logs || [])].slice(0, 120);
      renderLogs(lastState.logs);
    } else if (msg.type === 'uncertain' && lastState) {
      lastState.uncertainItems = [...(lastState.uncertainItems || []), msg.data];
      renderUncertain(lastState.uncertainItems);
    }
  };
}

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
});

el('gameSelect').addEventListener('change', (e) => {
  selectedGameId = e.target.value;
  const g = getSelectedGame();
  if (g) {
    el('gameUrl').value = g.url || '';
    el('giftcodeGuide').value = g.giftcodeGuide || '';
  } else {
    el('giftcodeGuide').value = '';
  }
  updateProfileSummary();
  if (g?.platform === 'mumu') checkMuMuStatus(false);
});

el('giftcodeList').addEventListener('input', updateGiftcodeCount);
el('durationMin').addEventListener('input', () => {
  const val = Number(el('durationMin').value);
  if (Number.isFinite(val) && val >= 1) {
    localStorage.setItem(DURATION_STORAGE_KEY, String(val));
  }
  syncIdlePreviewMetrics();
});
el('maxRpm').addEventListener('input', () => {
  const rawStr = String(el('maxRpm').value ?? '').trim();
  const val = Number(rawStr);
  if (rawStr !== '' && Number.isFinite(val) && val >= 0) {
    localStorage.setItem(MAX_RPM_STORAGE_KEY, String(Math.round(val)));
  }
  syncIdlePreviewMetrics();
  updateRpdHint();
});
el('visionStrategy').addEventListener('change', updateRpdHint);

el('gameUrl').addEventListener('input', () => {
  const val = el('gameUrl').value.trim();
  const matched = games.find((g) => g.platform === 'web' && g.url === val);
  selectedGameId = matched ? matched.id : '__custom__';
  el('gameSelect').value = selectedGameId;
  updateProfileSummary();
});

el('newGamePlatform').addEventListener('change', () => {
  syncEditorPlatformFields();
  if (el('newGamePlatform').value === 'mumu') checkMuMuStatus(true);
});

el('btnDetectMuMu').addEventListener('click', () => checkMuMuStatus(true));
el('btnCheckMuMuMain').addEventListener('click', () => checkMuMuStatus(false));

el('btnToggleAddGame').addEventListener('click', () => openGameEditor(null));

el('btnEditGame').addEventListener('click', () => {
  const g = getSelectedGame();
  if (!g) return alert('Hay chon 1 game trong danh sach (hoac bam + Them) de sua.');
  openGameEditor(g);
});

el('btnCancelNewGame').addEventListener('click', () => {
  editingGameId = null;
  el('addGameBox').classList.add('hidden');
  syncPlatformVisibility();
});

el('btnSaveNewGame').addEventListener('click', async () => {
  const payload = {
    id: editingGameId,
    name: el('newGameName').value.trim(),
    nativeName: el('newGameNativeName')?.value.trim() || '',
    platform: el('newGamePlatform').value,
    url: el('newGameUrl').value.trim(),
    adbDevice: el('newGameAdbDevice').value.trim(),
    packageName: el('newGamePackage').value.trim(),
    orientation: el('newGameOrientation').value,
    language: el('newGameLang').value,
    genre: el('newGameGenre').value,
    allowDrag: el('newGameAllowDrag').checked,
    aiNotes: el('newGameNotes').value.trim(),
    researchNotes: el('newGameResearchNotes')?.value.trim(),
    learnedNotes: el('newGameLearnedNotes')?.value.trim(),
    giftcodeGuide: el('newGameGiftcodeGuide').value.trim(),
  };
  const res = await fetch('/api/games', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || 'Khong luu duoc game.');
  games = data.games || [];
  editingGameId = null;
  el('addGameBox').classList.add('hidden');
  renderGames(data.selected?.id || payload.url);
});

el('btnDeleteGame').addEventListener('click', async () => {
  const g = getSelectedGame();
  if (!g || games.length <= 1) return;
  const res = await fetch(`/api/games?id=${encodeURIComponent(g.id)}`, { method: 'DELETE' });
  const data = await res.json();
  if (res.ok && Array.isArray(data.games)) {
    games = data.games;
    renderGames(games[0]?.id || '');
  }
});

el('sessionGoal')?.addEventListener('change', (e) => {
  const goal = ['level', 'power', 'both'].includes(e.target.value) ? e.target.value : 'both';
  localStorage.setItem(GOAL_STORAGE_KEY, goal);
  applyGoalPresetToModules(goal);
});

el('btnResearchGame')?.addEventListener('click', async () => {
  const gameName = el('newGameName').value.trim();
  const nativeName = el('newGameNativeName')?.value.trim() || '';
  const gameUrl = el('newGameUrl').value.trim();
  const platform = el('newGamePlatform').value;
  const language = el('newGameLang').value;
  const aiNotes = el('newGameNotes').value.trim();
  if (!gameName && !nativeName && !gameUrl) {
    return alert('Vui lòng nhập Tên game hoặc Tên gốc/từ khóa trước khi Research.');
  }
  const btn = el('btnResearchGame');
  const hint = el('researchStatusHint');
  btn.disabled = true;
  btn.textContent = '⏳ Đang Research...';
  if (hint) hint.textContent = 'Đang tìm hướng dẫn cày Level & Lực chiến qua Google Search...';
  try {
    const res = await fetch('/api/games/research', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gameId: editingGameId || '',
        gameName,
        nativeName,
        gameUrl,
        platform,
        language,
        aiNotes,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (hint) hint.textContent = `❌ ${data.error || 'Lỗi khi Research'}`;
    } else if (!data.found) {
      if (hint) {
        hint.textContent = `⚠️ ${data.note || 'Chưa tìm thấy guide uy tín — thử điền Tên gốc/từ khóa rõ hơn.'}`;
      }
    } else {
      if (el('newGameResearchNotes')) el('newGameResearchNotes').value = data.researchNotes || '';
      if (Array.isArray(data.games)) games = data.games;
      const srcCount = Array.isArray(data.sources) ? data.sources.length : 0;
      if (hint) {
        hint.textContent = `✅ Đã tổng hợp (${srcCount} nguồn${data.detectedPageTitle ? ` · "${data.detectedPageTitle}"` : ''})`;
      }
    }
  } catch {
    if (hint) hint.textContent = '❌ Lỗi kết nối tới server khi Research.';
  } finally {
    btn.disabled = false;
    btn.textContent = '🌐 Research cách chơi';
  }
});

el('btnStart').addEventListener('click', async () => {
  const curUrl = el('gameUrl').value.trim();
  const matched = getSelectedGame();
  if (activePreset === 'giftcode') {
    const codesText = el('giftcodeList').value;
    const codes = parseGiftcodes(codesText);
    if (codes.length === 0) {
      return alert('Vui lòng nhập ít nhất 1 mã Giftcode (mỗi dòng 1 mã).');
    }
    const giftcodeGuide = el('giftcodeGuide').value.trim();
    if (matched && giftcodeGuide) matched.giftcodeGuide = giftcodeGuide;
    const maxRpm = getMaxRpm();
    localStorage.setItem(MAX_RPM_STORAGE_KEY, String(maxRpm));
    const payload = {
      gameId: matched?.id || '',
      gameName: matched ? matched.name : 'Game H5',
      platform: matched?.platform || 'web',
      gameUrl: matched?.platform === 'mumu' ? '' : curUrl,
      adbDevice: matched?.adbDevice || '',
      packageName: matched?.packageName || '',
      orientation: matched?.orientation || 'portrait',
      language: matched?.language || 'vi',
      aiNotes: matched?.aiNotes || '',
      giftcodeGuide,
      codesText,
      codeDelayMs: Math.max(800, Math.round(Number(el('giftcodeDelaySec').value || 2.2) * 1000)),
      maxRpm,
      visionStrategy: el('visionStrategy')?.value || 'auto_fallback',
      skipLoginWait: el('skipLoginWait').checked,
    };
    const res = await fetch('/api/giftcode/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) alert(data.error || 'Không thể bắt đầu nhập code.');
    return;
  }

  const durationMinutes = getDurationMinutes();
  const maxRpm = getMaxRpm();
  localStorage.setItem(DURATION_STORAGE_KEY, String(durationMinutes));
  localStorage.setItem(MAX_RPM_STORAGE_KEY, String(maxRpm));
  saveModulesToStorage();
  const sessionGoal = el('sessionGoal')?.value || 'both';
  const targetLevel = Math.max(0, Math.round(Number(el('targetLevelInput')?.value || 0) || 0));
  const targetPower = Math.max(0, Math.round(Number(el('targetPowerInput')?.value || 0) || 0));
  localStorage.setItem(GOAL_STORAGE_KEY, sessionGoal);
  const payload = {
    gameId: matched?.id || '',
    gameName: matched ? matched.name : 'Game H5',
    platform: matched?.platform || 'web',
    gameUrl: matched?.platform === 'mumu' ? '' : curUrl,
    adbDevice: matched?.adbDevice || '',
    packageName: matched?.packageName || '',
    orientation: matched?.orientation || 'portrait',
    language: matched?.language || 'vi',
    genre: matched?.genre || 'auto',
    allowDrag: Boolean(matched?.allowDrag),
    aiNotes: matched?.aiNotes || '',
    learnedNotes: matched?.learnedNotes || '',
    researchNotes: matched?.researchNotes || '',
    sessionGoal,
    targetLevel,
    targetPower,
    durationSeconds: Math.round(durationMinutes * 60),
    maxRpm,
    visionStrategy: el('visionStrategy')?.value || 'auto_fallback',
    skipLoginWait: el('skipLoginWait').checked,
    modules,
  };
  const res = await fetch('/api/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) alert(data.error || 'Khong the bat dau.');
});

el('btnConfirmReady').addEventListener('click', () => fetch('/api/confirm-ready', { method: 'POST' }));

el('btnPause').addEventListener('click', () => {
  const endpoint = lastState?.status === 'paused' ? '/api/resume' : '/api/pause';
  fetch(endpoint, { method: 'POST' });
});

el('btnStop').addEventListener('click', () => fetch('/api/stop', { method: 'POST' }));

el('btnFocusGame')?.addEventListener('click', async () => {
  const res = await fetch('/api/focus-game', { method: 'POST' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    alert(data.error || 'Không tìm thấy tab Chrome game đang mở.');
  }
});

el('btnOpenVideo').addEventListener('click', () => window.open('/api/run-file?type=mp4', '_blank'));

el('btnOpenReport').addEventListener('click', async () => {
  const res = await fetch('/api/run-file?type=report');
  el('reportContent').textContent = await res.text();
  el('reportModal').classList.remove('hidden');
});

el('btnCloseModal').addEventListener('click', () => el('reportModal').classList.add('hidden'));

el('btnOpenFolder').addEventListener('click', () => fetch('/api/open-folder', { method: 'POST' }));

el('btnSubmitFeedback')?.addEventListener('click', async () => {
  const fb = lastState?.postRunFeedback;
  if (!fb) return;
  const answers = Array.from(document.querySelectorAll('.feedback-q-input')).map((inp) => ({
    question: inp.dataset.question || '',
    answer: inp.value.trim(),
  }));
  const interventionAnswers = Array.from(document.querySelectorAll('.feedback-h-input')).map((inp) => ({
    summary: inp.dataset.hSummary || '',
    answer: inp.value.trim(),
  }));
  const generalNote = el('feedbackGeneralNote').value.trim();
  const btn = el('btnSubmitFeedback');
  btn.disabled = true;
  btn.textContent = 'Đang lưu...';
  try {
    const res = await fetch('/api/run-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runDir: fb.runDir || lastState?.runDir || '',
        gameId: fb.gameId || lastState?.gameId || '',
        answers,
        interventionAnswers,
        generalNote,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Không lưu được phản hồi.');
      btn.disabled = false;
      btn.textContent = '💾 Lưu & Dạy AI cho lần chạy sau';
      return;
    }
    if (Array.isArray(data.games)) games = data.games;
    btn.textContent = '✅ Đã lưu & Dạy AI thành công';
  } catch {
    alert('Lỗi kết nối khi lưu phản hồi.');
    btn.disabled = false;
    btn.textContent = '💾 Lưu & Dạy AI cho lần chạy sau';
  }
});

fetchInitialConfig().then(connectEvents);
