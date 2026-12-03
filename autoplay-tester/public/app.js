let modules = [];
let games = [];
let dragSrcIndex = null;
let lastState = null;

const el = (id) => document.getElementById(id);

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

function renderGames(selectedUrl) {
  const sel = el('gameSelect');
  sel.innerHTML = '';
  games.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g.url;
    opt.textContent = `${g.name} (${g.url.replace(/^https?:\/\//, '')})`;
    opt.dataset.id = g.id;
    opt.dataset.name = g.name;
    sel.appendChild(opt);
  });
  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = 'URL tùy chỉnh (nhập tay bên dưới)';
  sel.appendChild(customOpt);

  const match = games.find((g) => g.url === selectedUrl) || games[0];
  if (match) {
    sel.value = match.url;
    el('gameUrl').value = match.url;
  } else {
    sel.value = '__custom__';
    el('gameUrl').value = selectedUrl || '';
  }
}

async function fetchInitialConfig() {
  const res = await fetch('/api/config');
  const cfg = await res.json();
  games = cfg.games || [];
  renderGames(cfg.gameUrl || '');
  el('durationMin').value = cfg.durationMinutes || 5;
  el('maxRpm').value = cfg.maxRpm ?? 13;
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
    const extraOpts =
      mod.id === 'upgrade_power'
        ? `<div class="module-opts">
             <label><input type="checkbox" data-opt="burstRedDot" ${mod.options?.burstRedDot !== false ? 'checked' : ''}/> Bấm liên tục chấm đỏ (x5)</label>
             <label><input type="checkbox" data-opt="includeQuickEquip" ${mod.options?.includeQuickEquip ? 'checked' : ''}/> Cho phép Mặc nhanh</label>
           </div>`
        : '';

    card.innerHTML = `
      <div class="module-top">
        <span class="drag-handle" title="Kéo để đổi ưu tiên">⋮⋮</span>
        <input type="checkbox" class="mod-toggle" ${mod.enabled ? 'checked' : ''} />
        <span class="rank-badge">${rankBadge}</span>
        <div class="module-info">
          <div class="module-title">${mod.title}</div>
          <div class="module-sub">${mod.subtitle}</div>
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
  document.querySelectorAll('.preset-btn').forEach((b) => b.classList.toggle('active', b.dataset.preset === name));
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
    }));
  }
  renderModules();
}

function renderState(s) {
  lastState = s;
  const statusMap = {
    idle: 'Sẵn sàng',
    waiting_login: 'Chờ đăng nhập',
    running: 'Đang chạy',
    paused: 'Tạm dừng',
    stopping: 'Đang dừng...',
    completed: 'Hoàn tất',
    error: 'Lỗi',
  };

  el('statusPill').textContent = statusMap[s.status] || s.status;
  el('kpiState').textContent = s.currentState || '-';
  el('kpiTime').textContent = `${formatSec(s.elapsedSec)} / ${formatSec(s.durationSeconds)}`;
  el('kpiLevel').textContent = s.level ? `Lv.${s.level}` : 'Lv.-';
  const tokLabel = s.totalTokens >= 1000 ? `${(s.totalTokens / 1000).toFixed(1)}K` : String(s.totalTokens || 0);
  el('kpiRpmTok').textContent = `${s.rpmCurrent || 0}/${s.maxRpm || 13} | ${tokLabel} Tok`;

  const rpmPill = el('rpmPill');
  rpmPill.textContent = `Free Tier Safe: ${s.rpmCurrent || 0}/${s.maxRpm || 13} RPM`;
  rpmPill.className = `pill ${(s.rpmCurrent || 0) >= (s.maxRpm || 13) ? 'pill-amber' : 'pill-green'}`;

  const active = ['waiting_login', 'running', 'paused', 'stopping'].includes(s.status);
  el('loginBanner').classList.toggle('hidden', s.status !== 'waiting_login');
  el('btnStart').disabled = active;
  el('btnPause').disabled = !(s.status === 'running' || s.status === 'paused');
  el('btnPause').textContent = s.status === 'paused' ? '▶ TIẾP TỤC' : '⏸ TẠM DỪNG';
  el('btnStop').disabled = !active;

  if (s.latestFrame) {
    el('previewImg').src = s.latestFrame;
    el('previewImg').classList.remove('hidden');
    el('previewEmpty').classList.add('hidden');
  }
  if (s.lastClick && s.lastClick.x != null) {
    const marker = el('clickMarker');
    marker.style.left = `${(s.lastClick.x / 600) * 100}%`;
    marker.style.top = `${(s.lastClick.y / 914) * 100}%`;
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
  if (e.target.value !== '__custom__') {
    el('gameUrl').value = e.target.value;
  }
});

el('gameUrl').addEventListener('input', () => {
  const val = el('gameUrl').value.trim();
  const matched = games.find((g) => g.url === val);
  el('gameSelect').value = matched ? matched.url : '__custom__';
});

el('btnToggleAddGame').addEventListener('click', () => {
  el('addGameBox').classList.toggle('hidden');
});

el('btnCancelNewGame').addEventListener('click', () => {
  el('addGameBox').classList.add('hidden');
});

el('btnSaveNewGame').addEventListener('click', async () => {
  const name = el('newGameName').value.trim();
  const url = el('newGameUrl').value.trim();
  const res = await fetch('/api/games', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, url }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || 'Khong luu duoc game.');
  games = data.games || [];
  renderGames(data.selected?.url || url);
  el('newGameName').value = '';
  el('newGameUrl').value = '';
  el('addGameBox').classList.add('hidden');
});

el('btnDeleteGame').addEventListener('click', async () => {
  const selOpt = el('gameSelect').selectedOptions[0];
  const id = selOpt?.dataset?.id;
  if (!id || games.length <= 1) return;
  const res = await fetch(`/api/games?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
  const data = await res.json();
  if (res.ok && Array.isArray(data.games)) {
    games = data.games;
    renderGames(games[0]?.url || '');
  }
});

el('btnStart').addEventListener('click', async () => {
  const curUrl = el('gameUrl').value.trim();
  const matched = games.find((g) => g.url === curUrl);
  const payload = {
    gameName: matched ? matched.name : 'Game H5',
    gameUrl: curUrl,
    durationSeconds: Math.max(30, Number(el('durationMin').value || 5) * 60),
    maxRpm: Math.max(0, Number(el('maxRpm').value || 13)),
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
