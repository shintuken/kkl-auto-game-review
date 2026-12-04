let modules = [];
let games = [];
let selectedGameId = null;
let editingGameId = null;
let dragSrcIndex = null;
let lastState = null;
let activePreset = 'newbie5';
let envApiSummary = { geminiKeysCount: 1, openaiKeysCount: 0, openaiModel: 'gpt-4.1-mini' };

const el = (id) => document.getElementById(id);

function updateRpdHint() {
  const hint = el('rpdEstimateHint');
  if (!hint) return;
  const rpm = Math.max(1, Number(el('maxRpm')?.value || 15));
  const strat = el('visionStrategy')?.value || 'auto_fallback';
  const gCount = envApiSummary.geminiKeysCount || 0;
  const oCount = envApiSummary.openaiKeysCount || 0;
  const approxRpd = gCount * 1000;
  const effectiveRpm = strat === 'round_robin' && gCount > 0 && oCount > 0 ? rpm * 0.5 : rpm;
  const estMinutes = approxRpd > 0 ? Math.round((approxRpd / Math.max(1, effectiveRpm * 0.78))) : 0;
  const parts = [];
  parts.push(gCount > 0 ? `${gCount} Gemini Key (~${approxRpd.toLocaleString()} RPD)` : '0 Gemini Key');
  if (oCount > 0) parts.push(`OpenAI (${envApiSummary.openaiModel})`);
  if (gCount > 0 && strat !== 'openai_only') {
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
  const isGiftcode = activePreset === 'giftcode';
  el('urlGroup').classList.toggle('hidden', isMuMu);
  el('mumuStatusGroup').classList.toggle('hidden', !isMuMu);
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
  const dragLabel = g.allowDrag ? ' · Có kéo thả' : '';
  const pkgLabel = g.platform === 'mumu' && g.packageName ? ` · App: ${g.packageName}` : '';
  const noteText = g.aiNotes ? ` | Note: ${g.aiNotes}` : ' | Chưa có Note riêng';
  box.textContent = `${platLabel} · ${orientLabel} · ${langLabel}${dragLabel}${pkgLabel}${noteText}`;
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
  el('durationMin').value = cfg.durationMinutes || 5;
  el('maxRpm').value = cfg.maxRpm ?? 15;
  if (cfg.visionStrategy && el('visionStrategy')) {
    el('visionStrategy').value = cfg.visionStrategy;
  }
  updateRpdHint();
  modules = cfg.defaultModules || [];
  renderModules();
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
      renderModules();
    });

    card.querySelector('.btn-up').addEventListener('click', () => {
      if (idx === 0) return;
      [modules[idx - 1], modules[idx]] = [modules[idx], modules[idx - 1]];
      renderModules();
    });

    card.querySelector('.btn-down').addEventListener('click', () => {
      if (idx === modules.length - 1) return;
      [modules[idx + 1], modules[idx]] = [modules[idx], modules[idx + 1]];
      renderModules();
    });

    card.querySelectorAll('[data-opt]').forEach((input) => {
      input.addEventListener('change', (e) => {
        mod.options = mod.options || {};
        mod.options[e.target.dataset.opt] = e.target.checked;
      });
    });

    list.appendChild(card);
  });
}

function applyPreset(name) {
  activePreset = name;
  document.querySelectorAll('.preset-btn').forEach((b) => b.classList.toggle('active', b.dataset.preset === name));
  syncPlatformVisibility();
  if (name === 'giftcode') return;

  const byId = Object.fromEntries(modules.map((m) => [m.id, m]));
  if (name === 'newbie5') {
    el('durationMin').value = 5;
    const order = ['main_quest', 'upgrade_power', 'dungeon_boss', 'claim_events', 'scout_shop'];
    modules = order.map((id) => ({
      ...byId[id],
      enabled: id !== 'scout_shop',
    }));
  } else if (name === 'event3') {
    el('durationMin').value = 3;
    const order = ['claim_events', 'scout_shop', 'upgrade_power', 'main_quest', 'dungeon_boss'];
    modules = order.map((id) => ({
      ...byId[id],
      enabled: ['claim_events', 'scout_shop', 'upgrade_power'].includes(id),
      options: id === 'scout_shop' ? { ...byId[id].options, lastMinutesOnly: false } : byId[id].options,
    }));
  }
  renderModules();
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
  el('newGamePlatform').value = gameToEdit?.platform || 'web';
  el('newGameUrl').value = gameToEdit ? gameToEdit.url : '';
  el('newGameAdbDevice').value = gameToEdit?.adbDevice || '';
  el('newGamePackage').value = gameToEdit?.packageName || '';
  el('newGameOrientation').value = gameToEdit?.orientation || 'portrait';
  el('newGameLang').value = gameToEdit?.language || 'vi';
  el('newGameAllowDrag').checked = Boolean(gameToEdit?.allowDrag);
  el('newGameNotes').value = gameToEdit?.aiNotes || '';
  el('newGameGiftcodeGuide').value = gameToEdit?.giftcodeGuide || '';
  syncEditorPlatformFields();
  el('addGameBox').classList.remove('hidden');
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
      : `${formatSec(s.elapsedSec)} / ${formatSec(s.durationSeconds)}`;
  el('btnConfirmReady').textContent = s.mode === 'giftcode' ? '🎁 BẮT ĐẦU NHẬP CODE' : '▶ BẮT ĐẦU AUTO-PLAY';
  el('kpiLevel').textContent = s.level ? `Lv.${s.level}` : 'Lv.-';
  const tokLabel = s.totalTokens >= 1000 ? `${(s.totalTokens / 1000).toFixed(1)}K` : String(s.totalTokens || 0);
  const rpmCur = s.rpmCurrent || 0;
  const rpmMax = s.maxRpm || 13;
  const isAtRpmLimit = rpmMax > 0 && rpmCur >= rpmMax;
  const kpiRpmTok = el('kpiRpmTok');
  kpiRpmTok.textContent = `${rpmCur}/${rpmMax} | ${tokLabel} Tok`;
  kpiRpmTok.className = `kpi-val ${isAtRpmLimit ? 'accent-red' : 'accent-green'}`;
  const rpmCard = el('rpmCard');
  if (rpmCard) {
    rpmCard.className = `kpi-card ${isAtRpmLimit ? 'kpi-rpm-limit' : 'kpi-rpm-ok'}`;
  }

  const rpmPill = el('rpmPill');
  rpmPill.textContent = `Free Tier Safe: ${rpmCur}/${rpmMax} RPM`;
  rpmPill.className = `pill ${isAtRpmLimit ? 'pill-red' : 'pill-green'}`;

  const active = ['waiting_login', 'running', 'paused', 'stopping'].includes(s.status);
  el('loginBanner').classList.toggle('hidden', s.status !== 'waiting_login');
  el('btnStart').disabled = active;
  el('btnPause').disabled = !(s.status === 'running' || s.status === 'paused');
  el('btnPause').textContent = s.status === 'paused' ? '▶ TIẾP TỤC' : '⏸ TẠM DỪNG';
  el('btnStop').disabled = !active;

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
      (l) => `<div class="log-item">
        <div class="log-meta">
          <span><span class="tag">${esc(l.state)}</span> · ${esc(l.elapsedSec)}s (Step ${esc(l.step)})</span>
          <span>${l.x != null ? `(${esc(l.x)},${esc(l.y)})${l.repeat > 1 ? ` x${esc(l.repeat)}` : ''}` : esc(l.action)} · ${esc(l.tokens || 0)} tok</span>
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
el('maxRpm').addEventListener('input', updateRpdHint);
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
});

el('btnSaveNewGame').addEventListener('click', async () => {
  const payload = {
    id: editingGameId,
    name: el('newGameName').value.trim(),
    platform: el('newGamePlatform').value,
    url: el('newGameUrl').value.trim(),
    adbDevice: el('newGameAdbDevice').value.trim(),
    packageName: el('newGamePackage').value.trim(),
    orientation: el('newGameOrientation').value,
    language: el('newGameLang').value,
    allowDrag: el('newGameAllowDrag').checked,
    aiNotes: el('newGameNotes').value.trim(),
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
  renderGames(data.selected?.id || payload.url);
  el('addGameBox').classList.add('hidden');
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
      maxRpm: Math.max(0, Number(el('maxRpm').value || 15)),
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

  const payload = {
    gameName: matched ? matched.name : 'Game H5',
    platform: matched?.platform || 'web',
    gameUrl: matched?.platform === 'mumu' ? '' : curUrl,
    adbDevice: matched?.adbDevice || '',
    packageName: matched?.packageName || '',
    orientation: matched?.orientation || 'portrait',
    language: matched?.language || 'vi',
    allowDrag: Boolean(matched?.allowDrag),
    aiNotes: matched?.aiNotes || '',
    durationSeconds: Math.max(30, Number(el('durationMin').value || 5) * 60),
    maxRpm: Math.max(0, Number(el('maxRpm').value || 15)),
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

el('btnOpenVideo').addEventListener('click', () => window.open('/api/run-file?type=mp4', '_blank'));

el('btnOpenReport').addEventListener('click', async () => {
  const res = await fetch('/api/run-file?type=report');
  el('reportContent').textContent = await res.text();
  el('reportModal').classList.remove('hidden');
});

el('btnCloseModal').addEventListener('click', () => el('reportModal').classList.add('hidden'));

el('btnOpenFolder').addEventListener('click', () => fetch('/api/open-folder', { method: 'POST' }));

fetchInitialConfig().then(connectEvents);
