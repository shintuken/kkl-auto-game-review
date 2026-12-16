import { GENRE_PRESETS, getViewport } from './config.mjs';

export function safeParseJson(rawText) {
  let text = String(rawText || '').trim();
  if (!text) return {};
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(text);
  } catch {}

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let candidate = start >= 0 && end > start ? text.slice(start, end + 1) : start >= 0 ? text.slice(start) : text;
  candidate = candidate
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g, '$1"$2":');
  try {
    return JSON.parse(candidate);
  } catch (err) {
    // Neu JSON bi cat ngang vi het maxOutputTokens, dong string va cac container theo dung thu tu.
    const scan = (value) => {
      const stack = [];
      let inString = false;
      let escaped = false;
      for (const ch of value) {
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{' || ch === '[') stack.push(ch);
        else if (ch === '}' && stack.at(-1) === '{') stack.pop();
        else if (ch === ']' && stack.at(-1) === '[') stack.pop();
      }
      return { stack, inString };
    };

    let repaired = candidate.trimEnd();
    let state = scan(repaired);
    if (state.inString) repaired += '"';
    repaired = repaired.replace(/,\s*$/, '');

    // Bo object key dang do truoc khi dong ngoac.
    state = scan(repaired);
    if (state.stack.at(-1) === '{') {
      repaired = repaired
        .replace(/,\s*"(?:[^"\\]|\\.)*"\s*:\s*$/, '')
        .replace(/,\s*"(?:[^"\\]|\\.)*"\s*$/, '')
        .replace(/({\s*)"(?:[^"\\]|\\.)*"\s*:\s*$/, '$1')
        .replace(/({\s*)"(?:[^"\\]|\\.)*"\s*$/, '$1');
    }

    state = scan(repaired);
    repaired += state.stack
      .reverse()
      .map((opening) => (opening === '[' ? ']' : '}'))
      .join('');
    repaired = repaired.replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(repaired);
    } catch {
      throw err;
    }
  }
}

let cachedFlashModels = null;
const retiredModels = new Set(['gemini-2.5-flash', 'gemini-2.5-flash-lite']);
const slotCooldownUntil = new Map(); // key: `${providerTag}::${model}` -> timestamp ms
const slotRecentCalls = new Map();   // key: `${providerTag}::${model}` -> number[] (timestamps in 60s)
const keyRecentCalls = new Map();    // key: `${providerTag}` -> number[] (timestamps in 60s across all models)
const keyTotalCalls = new Map();     // key: `${providerTag}` -> lifetime call count in process
let geminiKeyCursor = 0;
const PREFERRED_LITE_MODELS = ['gemini-3.1-flash-lite-preview', 'gemini-3.5-flash-lite'];

function keyTag(key) {
  if (!key) return 'none';
  return key.length <= 10 ? key : `${key.slice(0, 6)}..${key.slice(-4)}`;
}

function slotId(tag, model) {
  return `${tag}::${model}`;
}

function pruneRecent(map, key, now = Date.now()) {
  const arr = map.get(key);
  if (!arr) return 0;
  while (arr.length > 0 && now - arr[0] >= 60000) arr.shift();
  return arr.length;
}

function getSlotRpm(id, now = Date.now()) {
  return pruneRecent(slotRecentCalls, id, now);
}

function getKeyRpm(tag, now = Date.now()) {
  return pruneRecent(keyRecentCalls, tag, now);
}

function recordSlotCall(id, tag, now = Date.now()) {
  for (const [m, k] of [[slotRecentCalls, id], [keyRecentCalls, tag]]) {
    const arr = m.get(k) || [];
    while (arr.length > 0 && now - arr[0] >= 60000) arr.shift();
    arr.push(now);
    m.set(k, arr);
  }
  keyTotalCalls.set(tag, (keyTotalCalls.get(tag) || 0) + 1);
}

function isSlotAvailable(tag, model, now = Date.now(), maxPerSlotRpm = 12) {
  if (!model || retiredModels.has(model)) return false;
  const id = slotId(tag, model);
  if ((slotCooldownUntil.get(id) || 0) > now) return false;
  return getSlotRpm(id, now) < maxPerSlotRpm;
}

export async function getFlashModelCandidates(apiKeys, preferredModel) {
  const keys = (Array.isArray(apiKeys) ? apiKeys : [apiKeys]).filter(Boolean);
  if (keys.length === 0) return [...PREFERRED_LITE_MODELS];
  const notRetired = (m) => m && !retiredModels.has(m);
  if (cachedFlashModels) return cachedFlashModels.filter(notRetired);

  const preferredOrder = [
    preferredModel,
    'gemini-3.1-flash-lite-preview',
    'gemini-3.5-flash-lite',
    'gemini-flash-lite-latest',
    'gemini-3.5-flash',
    'gemini-3.6-flash',
    'gemini-3.8-flash',
    'gemini-flash-latest',
  ].filter(Boolean);

  for (const apiKey of keys) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        { signal: AbortSignal.timeout(6000) }
      );
      if (!res.ok) continue;
      const data = await res.json();
      const apiModels = (data.models || [])
        .filter(
          (m) =>
            (m.supportedGenerationMethods || []).includes('generateContent') &&
            /flash/i.test(m.name) &&
            !/image|tts|audio|live|thinking|omni|2\.5/i.test(m.name)
        )
        .map((m) => m.name.replace(/^models\//, ''))
        .filter((m) => !retiredModels.has(m));
      const prioritized = preferredOrder.filter((m) => apiModels.includes(m));
      const remaining = apiModels.filter((m) => !prioritized.includes(m) && !/preview/i.test(m));
      cachedFlashModels = [...new Set([...prioritized, ...remaining, ...apiModels])];
      return cachedFlashModels.filter(notRetired);
    } catch {
      continue;
    }
  }
  return [...new Set(preferredOrder)].filter(notRetired);
}

function describeModuleRule(mod, rank, isRoguelikeMode = false) {
  const opts = mod.options || {};
  switch (mod.id) {
    case 'main_quest':
      return `#${rank} CHÍNH TUYẾN: Tìm ô/thanh "Chính Tuyến"/"Nhiệm vụ". Thấy "vượt ải/đạt cấp XX/chưa mở" -> state="quest_blocked". Đứng yên hoặc "(Hoàn thành)" -> state="quest_bar", click giữa thanh.${
        isRoguelikeMode
          ? ' Trong trận Roguelike có joystick -> dùng move/drag né, KHÔNG wait.'
          : ' Đang auto-đánh -> state="combat", action="wait".'
      }`;

    case 'upgrade_power': {
      const burstRule = opts.burstRedDot !== false
        ? 'Nút hành động thật ở dưới ("Tăng Cấp/Nhanh","Cường Hóa","Kích Hoạt","Đột Phá") còn NL(>0) -> state="upgrade_red_dot", repeat_clicks=5.'
        : 'Nút nâng cấp dưới bảng -> repeat_clicks=1.';
      const equipRule = opts.includeQuickEquip
        ? '"Mặc nhanh": 1 lần (state="upgrade", repeat_clicks=1).'
        : 'Không bấm "Mặc nhanh" nếu thiếu vòng vàng; không repeat>1 cho tab.';
      return `#${rank} NÂNG CẤP: Ngoài màn chính mở icon có VÒNG TRÒN NỀN ĐỎ dấu (!) TRẮNG ở góc hoặc MŨI TÊN XANH (↑) ở cụm giữa/phải (KHÔNG nhầm ký hiệu trang trí tĩnh như <!> xanh lá trong icon; tránh shop nạp cột trái) -> state="upgrade", LUÔN repeat_clicks=1 khi mở icon sảnh. Tab tiêu đề (!) đang chọn sáng CHỈ là báo hiệu, CẤM bấm lặp! Vào màn nâng cấp thấy trống/xám -> thử tab khác ở đáy hoặc chờ 1s trước khi thoát. Nhìn dưới bảng tìm nút hành động thật hoặc đan mũi tên xanh (↑)>0. ${burstRule} ${equipRule} Hết NL/nút xám/dính shop nạp -> bấm X/Trở về (state="upgrade"). Hết sạch vòng tròn ! đỏ ngoài màn chính -> state="red_dot_done".`;
    }

    case 'dungeon_boss':
      return `#${rank} PHÓ BẢN/BOSS: Mở Phó bản/Boss/Tháp/PVP có lượt/chấm đỏ -> state="side_quest". Bấm Khiêu chiến/Quét nhanh/Nhận; xong bấm Thoát/X.`;

    case 'claim_events':
      return `#${rank} EVENT/PHÚC LỢI: Mở chấm đỏ Phúc Lợi/Điểm danh/Thư/Thành tựu/Sự kiện -> state="event_claim", bấm "Nhận"/"Nhận miễn phí". Gặp thanh toán/VNĐ/QR -> bấm X ngay.`;

    case 'scout_shop': {
      if (opts.lastMinutesOnly) {
        return `#${rank} SHOP/IAA (CHẾ ĐỘ 90s CUỐI): Khi trạng thái bước báo CHƯA TỚI thì CẤM mở Shop. Khi báo ĐÃ VÀO 90s CUỐI, được mở Shop/Thẻ tháng/Gói tân thủ/QC để ghi hình (KHÔNG mua tiền thật), xong bấm X -> state="scout_shop".`;
      }
      return `#${rank} SHOP/IAA: Mở Shop/Thẻ tháng/Gói tân thủ/QC để ghi hình (KHÔNG mua tiền thật), xong bấm X -> state="scout_shop".`;
    }

    default:
      return '';
  }
}

function compactLearnedNotes(rawNotes, maxChars = 700) {
  const lines = String(rawNotes || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';

  const seenRules = new Set();
  const prioritized = [];
  const normal = [];
  for (const line of lines) {
    const arrowIdx = line.indexOf('=>');
    const core = (arrowIdx >= 0 ? line.slice(arrowIdx + 2) : line).replace(/^[-•*\s]+/, '').trim();
    const key = core.toLowerCase();
    if (!core || /^(không rõ|chưa rõ|tạm bỏ qua|bỏ qua bước này|none)$/i.test(core) || seenRules.has(key)) continue;
    seenRules.add(key);
    const shortLine = arrowIdx >= 0 ? `- ${core}` : line;
    if (/QA hướng dẫn thêm/i.test(line)) prioritized.push(shortLine);
    else normal.push(shortLine);
  }

  const out = [];
  let totalLen = 0;
  for (const item of [...prioritized, ...normal]) {
    if (totalLen + item.length + 1 > maxChars && out.length > 0) break;
    out.push(item);
    totalLen += item.length + 1;
  }
  return out.join('\n');
}

export function buildDynamicPromptParts({
  gameName,
  platform = 'web',
  orientation = 'portrait',
  viewport: customViewport = null,
  language = 'vi',
  genre = 'auto',
  allowDrag = false,
  aiNotes = '',
  learnedNotes = '',
  researchNotes = '',
  deadZonesHint = '',
  sessionGoal = 'both',
  modules,
  elapsedSec,
  durationSeconds,
  lastActionDesc,
  modeHint,
}) {
  const viewport = customViewport || getViewport(orientation);
  const allMods = modules || [];
  const enabledModules = allMods.filter((m) => m.enabled);
  const isEnabled = (id) => enabledModules.some((m) => m.id === id);

  const upgradeEnabled = isEnabled('upgrade_power');
  const mainQuestEnabled = isEnabled('main_quest');
  const dungeonEnabled = isEnabled('dungeon_boss');
  const eventEnabled = isEnabled('claim_events');
  const shopEnabled = isEnabled('scout_shop');

  const preset = GENRE_PRESETS[genre];
  const isRoguelikeMode =
    preset?.realtimeAction === true ||
    Boolean(allowDrag) ||
    /roguelike|joystick|né\s*(chiêu|skill|đạn)|lên\s*xuống\s*qua\s*lại|di\s*chuyển|wasd|mũi\s*tên/i.test(
      aiNotes || ''
    );
  const canDragOrMove = Boolean(allowDrag) || isRoguelikeMode;

  const moduleRules =
    enabledModules.length > 0
      ? enabledModules
          .map((m, idx) => describeModuleRule(m, idx + 1, isRoguelikeMode))
          .join('\n')
      : '#1: Làm theo vòng vàng NPC và đóng popup nạp tiền.';

  const disabledNotes = [];
  if (!upgradeEnabled) disabledNotes.push('- CẤM tự mở nâng cấp/chấm đỏ tài nguyên (nếu lỡ vào không có vòng vàng thì bấm X thoát).');
  if (!dungeonEnabled) disabledNotes.push('- CẤM tự mở Phó bản/Boss/Đấu trường.');
  if (!eventEnabled) disabledNotes.push('- CẤM tự mở Phúc lợi/Điểm danh/Sự kiện/Thư.');
  if (!mainQuestEnabled) disabledNotes.push('- CẤM bấm thanh Chính Tuyến / nút bắt đầu vượt ải chính.');
  if (!shopEnabled) disabledNotes.push('- CẤM tự mở Shop/Cửa hàng nạp/Thẻ tháng/Gói tân thủ/Quỹ/Xem QC.');

  const allowedStates = [
    'tutorial_ring',
    ...(upgradeEnabled ? ['upgrade_red_dot', 'upgrade', 'red_dot_done'] : []),
    ...(mainQuestEnabled ? ['quest_bar', 'quest_blocked'] : []),
    ...(dungeonEnabled ? ['side_quest'] : []),
    ...(eventEnabled ? ['event_claim'] : []),
    ...(shopEnabled ? ['scout_shop'] : []),
    'lobby',
    'character_create',
    'combat',
    'dialogue',
    'popup',
    'loading',
    'unknown',
  ].join('|');

  const tutorialRingExtra = upgradeEnabled ? ' (nút nâng cấp có chấm đỏ -> state="upgrade_red_dot", repeat_clicks=5)' : '';
  const langHint =
    language === 'zh'
      ? 'Tiếng Trung (開始遊戲/开战/挑戰/任務/領取/跳過/選擇/一鍵裝備; tránh 儲值/充值/首充/購買).'
      : language === 'en'
      ? 'Tiếng Anh (Start/Quest/Battle/Claim/Skip/Equip; tránh Purchase/Top-up).'
      : 'Tiếng Việt.';

  const dragHint = canDragOrMove
    ? isRoguelikeMode
      ? [
          'ROGUELIKE/JOYSTICK:',
          '- Joystick dưới màn hình: action="move", move_dir("up"|"down"|"left"|"right"|"up_left"|"up_right"|"down_left"|"down_right"), x_norm/y_norm=tâm joystick, hold_ms(450..650 né đạn; 900..1100 qua EXIT/nhặt hộp); hoặc action="drag"(lệch ~130, hold_ms=480).',
          '- SINH TỒN: Nhân vật tự bắn xa. CẤM chọn "up" khi thấy quái/Boss/đạn/thanh máu! Giữ nửa dưới sân: chạy ngang/lùi ("left","right","down_left","down_right","down").',
          '- Đầu tầng mới đứng yên trên bục xanh chưa có quái/đạn: nhích chéo nhẹ 1 lần ("up_left"/"up_right",400).',
          '- Popup quái mới (>>> 新怪出现 <<<): state="popup", click đóng.',
          '- Sạch quái thấy hộp cứu trợ (00:xx后消失) / cầu tím phát sáng: move thẳng tới nhặt (hold_ms=900).',
          '- Bảng 3 thẻ kỹ năng: dừng chạy, click chọn 1 thẻ (ưu tiên "最多玩家选择", tránh "刷新").',
          '- Thấy CONGRATULATIONS + cửa EXIT phía trên (sạch quái): move "up" (hold_ms=1100). Màn đen loading: action="wait".',
        ].join('\n')
      : 'Cần kéo thả: action="drag", điền x_norm/y_norm, to_x_norm/to_y_norm, hold_ms (200..700).'
    : '';

  const trimmedAiNotes = String(aiNotes || '').trim().slice(0, 1600);
  const customNoteBlock = trimmedAiNotes ? `\nNOTE GAME "${gameName || 'này'}":\n${trimmedAiNotes}` : '';
  const trimmedResearch = String(researchNotes || '').trim().slice(0, 800);
  const researchBlock = trimmedResearch ? `\nKIẾN THỨC RESEARCH CÁCH CHƠI:\n${trimmedResearch}` : '';
  const compactedLearned = compactLearnedNotes(learnedNotes, 500);
  const learnedBlock = compactedLearned ? `\nKINH NGHIỆM ĐÃ HỌC:\n${compactedLearned}` : '';

  const goalLine =
    sessionGoal === 'level'
      ? 'MỤC TIÊU PHIÊN = TĂNG LEVEL: Ưu tiên đẩy Chính Tuyến, vào ải mới, nhận AFK/EXP, đánh Phó bản EXP; chỉ nâng lực chiến khi kẹt ải.'
      : sessionGoal === 'power'
      ? 'MỤC TIÊU PHIÊN = TĂNG LỰC CHIẾN: Ưu tiên ở Sảnh mở Gacha/Chiêu mộ, nâng Tướng/Trang bị/Kỹ năng/Tọa kỵ, mở rương Kho, nhận Event đổi tài nguyên; chỉ đi ải khi hết thứ nâng.'
      : 'MỤC TIÊU PHIÊN = CẢ LEVEL & LỰC CHIẾN: Vừa đẩy Chính tuyến/vượt ải lên cấp, vừa quét sạch nâng cấp/Gacha mỗi khi qua ải hoặc bị chặn.';

  const isMuMu = platform === 'mumu';
  const regionHint = isMuMu
    ? 'Toàn màn hình MuMu (0..1000).'
    : `Vùng game (${orientation === 'landscape' ? 'y_norm>60' : 'y_norm>70'}, bỏ thanh cổng trên cùng).`;
  const entryLine = isMuMu
    ? '- Vào game: màn tải/Đăng nhập/Server/Tạo NV -> bấm bắt đầu/xác nhận.'
    : `- Cổng game: tìm "${gameName || 'đang chọn'}" bấm "Chơi ngay" 1 lần; màn Server/Tạo NV -> bấm bắt đầu.`;
  const backHint = isMuMu ? ' (hoặc action="back" nếu kẹt)' : '';
  const actionList = [canDragOrMove ? (isRoguelikeMode ? 'click|move|drag' : 'click|drag') : 'click', ...(isMuMu ? ['back'] : []), 'wait'].join('|');
  const dragSchema = canDragOrMove
    ? ',"to_x_norm":number|null,"to_y_norm":number|null,"move_dir":"up|down|left|right|up_left|up_right|down_left|down_right"|null,"hold_ms":number|null'
    : '';

  const systemPrompt = `AI QA chơi "${gameName || 'Game'}" (${isMuMu ? 'MuMu' : 'Web'}, ${orientation === 'landscape' ? '16:9' : '9:16'}, ${viewport.width}x${viewport.height}). ${regionHint} ${langHint}
${goalLine}${genre !== 'auto' && preset?.promptHint ? `\nTHỂ LOẠI (${preset.label}): ${preset.promptHint}` : ''}
${dragHint ? `${dragHint}\n` : ''}${customNoteBlock}${researchBlock}${learnedBlock}${deadZonesHint.trim() ? `\n${deadZonesHint.trim()}` : ''}
LỚP NỀN (CAO NHẤT):
- Tải game/%: state="loading", action="wait".
${entryLine}
- Nút hướng dẫn xám/bấm >=3 lần không đổi -> bấm X/Trở về${backHint}.
- Thoại có đếm ngược ("Xs sau bỏ qua"/Skip): state="dialogue", bấm Bỏ qua (repeat_clicks=2..3).
- Hộp thoại/vòng vàng/bàn tay/mũi tên KHÔNG đếm ngược -> LUÔN THẮNG CHẤM ĐỎ: state="tutorial_ring", click ĐÚNG TÂM nút mục tiêu (KHÔNG bấm khung thoại)${tutorialRingExtra}.
- Bẫy nạp: "Nhận miễn phí" ok; "Mua/VNĐ/QR" -> "Từ chối"/"Để sau"/X; phân vân -> "uncertain_note".
${disabledNotes.length > 0 ? `MỤC ĐANG TẮT (CẤM THỰC HIỆN):\n${disabledNotes.join('\n')}\n` : ''}ƯU TIÊN BẬT (cao->thấp — làm hết #1 mới xuống #2 -> #3, chỉ xuống dưới khi mục trên hết việc/bị chặn):
${moduleRules}
- Tăng tốc: CHỈ dùng repeat_clicks=5..8 cho nút nâng cấp BÊN TRONG bảng ("upgrade_red_dot"), ngoài sảnh bấm mở icon LUÔN repeat_clicks=1. "extra_clicks" tối đa 2 điểm chỉ khi nút sau đã hiện rõ, thường null.
- ĐỌC CHỈ SỐ SẠCH: detected_level (cấp tài khoản) & detected_power (Lực chiến số nguyên: "22.5万/Vạn"->225000, "1.2M"->1200000); đặt is_main_hud_stats=true CHỈ KHI đang thấy thanh Avatar/Chỉ số chính trên Sảnh hoặc bảng Nhân vật (đặt false khi đang đánh ải/loading/chọn thẻ tạm).
Trả JSON (0..1000, trái->phải, trên->dưới):
{"state":"${allowedStates}","detected_level":number|null,"detected_power":number|null,"is_main_hud_stats":boolean,"action":"${actionList}","x_norm":number,"y_norm":number${dragSchema},"repeat_clicks":number,"extra_clicks":[{"x_norm":number,"y_norm":number,"delay_ms":number}]|null,"uncertain_note":string|null,"reason":"<=10 từ tiếng Việt"}`;

  let userPrompt = `${elapsedSec.toFixed(0)}s/${durationSeconds}s. Trước: ${lastActionDesc || 'Không'}.${modeHint ? `\nLƯU Ý: ${modeHint}` : ''}`;
  if (enabledModules.some((m) => m.id === 'scout_shop' && m.options?.lastMinutesOnly)) {
    userPrompt += durationSeconds - elapsedSec <= 90
      ? '\nShop 90s cuối: ĐÃ VÀO 90s CUỐI (được mở ghi hình)'
      : '\nShop 90s cuối: CHƯA TỚI (không mở)';
  }
  return { systemPrompt, userPrompt };
}

export function buildDynamicPrompt(params) {
  const { systemPrompt, userPrompt } = buildDynamicPromptParts(params);
  return `${systemPrompt}\n${userPrompt}`;
}

export function selectBalancedSlots({ keys, models, providerPrefix, maxPerSlotRpm, cursorOffset = 0, now = Date.now() }) {
  const n = keys.length;
  if (n === 0 || models.length === 0) return [];

  // Xep hang key theo muc tai 60s thap nhat -> tong luot goi it nhat -> round-robin offset
  const rankedKeys = keys
    .map((key, idx) => {
      const tag = `${providerPrefix}:${keyTag(key)}`;
      return {
        key,
        tag,
        keyRpm: getKeyRpm(tag, now),
        total: keyTotalCalls.get(tag) || 0,
        rrRank: (idx - (cursorOffset % n) + n) % n,
      };
    })
    .sort((a, b) => a.keyRpm - b.keyRpm || a.total - b.total || a.rrRank - b.rrRank);

  // Dan deu vong qua tung key truoc khi sang model thu 2 de tranh don tai vao 1 key
  const out = [];
  for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
    const modelName = models[mIdx];
    for (const kInfo of rankedKeys) {
      if (isSlotAvailable(kInfo.tag, modelName, now, maxPerSlotRpm)) {
        out.push({
          key: kInfo.key,
          tag: kInfo.tag,
          modelName,
          rpm: getSlotRpm(slotId(kInfo.tag, modelName), now),
          keyRpm: kInfo.keyRpm,
        });
      }
    }
  }
  return out;
}

function classifyGemini429CooldownMs(errText) {
  if (/perday|per_day|daily|rpd|GenerateRequestsPerDay/i.test(errText || '')) {
    return { ms: 600000, kind: '429_RPD' }; // Het quota ngay -> nghi 10 phut
  }
  return { ms: 60000, kind: '429_RPM' }; // Qua tai RPM phut -> nghi 60 giay
}

async function tryGeminiSlots({ geminiKeys, modelRef, systemPrompt = '', prompt, base64Jpg = null, maxOutputTokens = 260, errSummary }) {
  if (!geminiKeys.length) return null;
  const now = Date.now();
  const discovered = await getFlashModelCandidates(geminiKeys, modelRef.current);
  const liteModels = [...new Set([...PREFERRED_LITE_MODELS, ...discovered.filter((m) => /lite/i.test(m))])].filter(
    (m) => !retiredModels.has(m)
  );
  const fallbackModels = discovered.filter((m) => !liteModels.includes(m) && !retiredModels.has(m));

  // Khi maxRpm <= 15 giu tran Free Tier (Lite <= 12, Flash <= 4); khi Tier 1 (maxRpm > 15 hoac 0 = unlimited) mo tran theo maxRpm
  const targetMaxRpm = Number(modelRef.maxRpm);
  const isUnlimited = targetMaxRpm === 0;
  const isHighTier = isUnlimited || (Number.isFinite(targetMaxRpm) && targetMaxRpm > 15);
  const litePerSlotCap = isUnlimited
    ? Infinity
    : isHighTier
    ? Math.max(15, Math.ceil(targetMaxRpm / geminiKeys.length))
    : 12;
  const fallbackPerSlotCap = isUnlimited
    ? Infinity
    : isHighTier
    ? Math.max(8, Math.ceil(targetMaxRpm / geminiKeys.length))
    : 4;

  const cursor = geminiKeyCursor;
  geminiKeyCursor = (geminiKeyCursor + 1) % geminiKeys.length;

  const liteSlots = selectBalancedSlots({
    keys: geminiKeys,
    models: liteModels,
    providerPrefix: 'gem',
    maxPerSlotRpm: litePerSlotCap,
    cursorOffset: cursor,
    now,
  });

  const fallbackSlots = selectBalancedSlots({
    keys: geminiKeys,
    models: fallbackModels.slice(0, 4),
    providerPrefix: 'gem',
    maxPerSlotRpm: fallbackPerSlotCap,
    cursorOffset: cursor,
    now,
  });

  const slotsToTry = [...liteSlots, ...fallbackSlots].slice(0, Math.max(10, geminiKeys.length * 3));
  if (slotsToTry.length === 0) {
    errSummary.push('Gemini:all_slots_cooldown');
    return null;
  }

  const parts = [{ text: prompt }];
  if (base64Jpg) {
    parts.push({ inlineData: { mimeType: 'image/jpeg', data: base64Jpg } });
  }
  const baseBody = {
    ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens,
      responseMimeType: 'application/json',
    },
  };

  for (let i = 0; i < slotsToTry.length; i += 1) {
    const { key, tag, modelName } = slotsToTry[i];
    const id = slotId(tag, modelName);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
    const isGemini3 = /^gemini-3\./i.test(modelName);
    const useMinimalThinking = isGemini3 && /flash/i.test(modelName);
    let allowThinkingCfg = useMinimalThinking;
    let allowMediaRes = isGemini3 && Boolean(base64Jpg);
    try {
      let res = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const genCfg = { ...baseBody.generationConfig };
        if (allowThinkingCfg) genCfg.thinkingConfig = { thinkingLevel: 'minimal' };
        if (allowMediaRes) genCfg.mediaResolution = 'MEDIA_RESOLUTION_MEDIUM';
        const reqBody = { ...baseBody, generationConfig: genCfg };
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key,
          },
          body: JSON.stringify(reqBody),
          signal: AbortSignal.timeout(8000),
        });
        if (res.status === 400 && (allowThinkingCfg || allowMediaRes)) {
          if (allowMediaRes) allowMediaRes = false;
          else allowThinkingCfg = false;
          continue;
        }
        break;
      }

      if (res.ok) {
        recordSlotCall(id, tag);
        if (/lite/i.test(modelName)) modelRef.current = modelName;
        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        const usage = data?.usageMetadata || {};
        return {
          decision: safeParseJson(rawText),
          modelUsed: geminiKeys.length > 1 ? `${modelName} (${keyTag(key)})` : modelName,
          provider: 'gemini',
          usage: {
            promptTokens: usage.promptTokenCount || 0,
            cachedTokens: usage.cachedContentTokenCount || 0,
            outputTokens: usage.candidatesTokenCount || 0,
            totalTokens: usage.totalTokenCount || 0,
          },
        };
      }

      const errText = await res.text().catch(() => '');
      let statusLabel = String(res.status);
      if (res.status === 404) {
        retiredModels.add(modelName);
      } else if (res.status === 429) {
        const cd = classifyGemini429CooldownMs(errText);
        slotCooldownUntil.set(id, Date.now() + cd.ms);
        statusLabel = cd.kind;
      } else if (res.status === 503) {
        slotCooldownUntil.set(id, Date.now() + 15000);
      }
      errSummary.push(`${modelName}(${keyTag(key)}):${statusLabel}`);
      if (res.status === 404 || res.status === 429 || res.status === 503) {
        continue;
      }
      throw new Error(`Gemini API ${res.status} (${modelName})`);
    } catch (err) {
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        slotCooldownUntil.set(id, Date.now() + 15000);
        errSummary.push(`${modelName}(${keyTag(key)}):timeout`);
        continue;
      }
      throw err;
    }
  }
  return null;
}

async function tryOpenAiSlots({ openaiKeys, openaiModel, modelRef, systemPrompt = '', prompt, base64Jpg = null, maxOutputTokens = 260, errSummary }) {
  if (!openaiKeys.length) return null;
  const now = Date.now();
  const modelName = openaiModel || 'gpt-4.1-mini';
  const availableKeys = openaiKeys
    .filter((k) => isSlotAvailable(`oai:${keyTag(k)}`, modelName, now, 60))
    .sort((a, b) => getSlotRpm(slotId(`oai:${keyTag(a)}`, modelName), now) - getSlotRpm(slotId(`oai:${keyTag(b)}`, modelName), now));
  if (availableKeys.length === 0) {
    errSummary.push('OpenAI:cooldown');
    return null;
  }

  for (const key of availableKeys) {
    const id = slotId(`oai:${keyTag(key)}`, modelName);
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: modelName,
          temperature: 0.1,
          max_tokens: maxOutputTokens,
          response_format: { type: 'json_object' },
          messages: [
            ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
            {
              role: 'user',
              content: base64Jpg
                ? [
                    { type: 'text', text: prompt },
                    {
                      type: 'image_url',
                      image_url: {
                        url: `data:image/jpeg;base64,${base64Jpg}`,
                        detail: 'high',
                      },
                    },
                  ]
                : prompt,
            },
          ],
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (res.ok) {
        recordSlotCall(id, `oai:${keyTag(key)}`);
        const data = await res.json();
        const rawText = data?.choices?.[0]?.message?.content || '{}';
        const usage = data?.usage || {};
        modelRef.lastProvider = 'openai';
        return {
          decision: safeParseJson(rawText),
          modelUsed: `openai/${modelName}`,
          provider: 'openai',
          usage: {
            promptTokens: usage.prompt_tokens || 0,
            outputTokens: usage.completion_tokens || 0,
            totalTokens: usage.total_tokens || 0,
          },
        };
      }

      const errText = await res.text().catch(() => '');
      if (res.status === 429) {
        const isNoCredit = /credit_balance_exhausted|insufficient_quota/i.test(errText);
        slotCooldownUntil.set(id, Date.now() + (isNoCredit ? 1800000 : 60000));
        errSummary.push(`openai/${modelName}:${isNoCredit ? 'no_credit' : '429'}`);
        continue;
      }
      errSummary.push(`openai/${modelName}:${res.status}`);
      if (res.status === 503) continue;
      throw new Error(`OpenAI API ${res.status} (${modelName})`);
    } catch (err) {
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        errSummary.push(`openai/${modelName}:timeout`);
        continue;
      }
      throw err;
    }
  }
  return null;
}

export async function callVisionJson({ apiKey, modelRef, systemPrompt = '', prompt, base64Jpg = null, maxOutputTokens = 260 }) {
  const geminiKeys = (modelRef.geminiApiKeys?.length ? modelRef.geminiApiKeys : apiKey ? [apiKey] : []).filter(Boolean);
  const openaiKeys = (modelRef.openaiApiKeys || []).filter(Boolean);
  const strategy = modelRef.visionStrategy || (geminiKeys.length > 0 && openaiKeys.length > 0 ? 'auto_fallback' : geminiKeys.length > 0 ? 'gemini_only' : 'openai_only');
  modelRef.turnCounter = (modelRef.turnCounter || 0) + 1;

  const errSummary = [];
  let result = null;

  if (strategy === 'openai_only') {
    result = await tryOpenAiSlots({
      openaiKeys,
      openaiModel: modelRef.openaiModel,
      modelRef,
      systemPrompt,
      prompt,
      base64Jpg,
      maxOutputTokens,
      errSummary,
    });
  } else if (strategy === 'round_robin' && geminiKeys.length > 0 && openaiKeys.length > 0) {
    const preferOpenAi = modelRef.turnCounter % 2 === 0;
    if (preferOpenAi) {
      result = await tryOpenAiSlots({
        openaiKeys,
        openaiModel: modelRef.openaiModel,
        modelRef,
        systemPrompt,
        prompt,
        base64Jpg,
        maxOutputTokens,
        errSummary,
      });
      if (!result) {
        result = await tryGeminiSlots({ geminiKeys, modelRef, systemPrompt, prompt, base64Jpg, maxOutputTokens, errSummary });
      }
    } else {
      result = await tryGeminiSlots({ geminiKeys, modelRef, systemPrompt, prompt, base64Jpg, maxOutputTokens, errSummary });
      if (!result) {
        result = await tryOpenAiSlots({
          openaiKeys,
          openaiModel: modelRef.openaiModel,
          modelRef,
          systemPrompt,
          prompt,
          base64Jpg,
          maxOutputTokens,
          errSummary,
        });
      }
    }
  } else if (strategy === 'auto_fallback') {
    result = await tryGeminiSlots({ geminiKeys, modelRef, systemPrompt, prompt, base64Jpg, maxOutputTokens, errSummary });
    if (!result && openaiKeys.length > 0) {
      result = await tryOpenAiSlots({
        openaiKeys,
        openaiModel: modelRef.openaiModel,
        modelRef,
        systemPrompt,
        prompt,
        base64Jpg,
        maxOutputTokens,
        errSummary,
      });
    }
  } else {
    result = await tryGeminiSlots({ geminiKeys, modelRef, systemPrompt, prompt, base64Jpg, maxOutputTokens, errSummary });
  }

  if (result) return result;
  throw new Error(`Tat ca model Vision deu loi hoac tam nghi: ${errSummary.join(' | ') || 'Khong co API key kha dung'}`);
}

const callGeminiJson = callVisionJson;

export async function askGeminiNextAction({
  apiKey,
  modelRef,
  gameName,
  platform,
  orientation,
  viewport,
  language,
  genre = 'auto',
  allowDrag,
  aiNotes,
  learnedNotes = '',
  researchNotes = '',
  deadZonesHint = '',
  sessionGoal = 'both',
  base64Jpg,
  modules,
  elapsedSec,
  durationSeconds,
  lastActionDesc,
  modeHint,
}) {
  const { systemPrompt, userPrompt } = buildDynamicPromptParts({
    gameName,
    platform,
    orientation,
    viewport,
    language,
    genre,
    allowDrag,
    aiNotes,
    learnedNotes,
    researchNotes,
    deadZonesHint,
    sessionGoal,
    modules,
    elapsedSec,
    durationSeconds,
    lastActionDesc,
    modeHint,
  });
  return callGeminiJson({ apiKey, modelRef, systemPrompt, prompt: userPrompt, base64Jpg, maxOutputTokens: 360 });
}

export async function askGeminiGiftcodeAction({
  apiKey,
  modelRef,
  gameName,
  platform = 'web',
  orientation = 'portrait',
  viewport: customViewport = null,
  language = 'vi',
  aiNotes = '',
  giftcodeGuide = '',
  base64Jpg,
  stepIndex = 1,
  lastActionDesc = '',
}) {
  const viewport = customViewport || getViewport(orientation);
  const isMuMu = platform === 'mumu';
  const regionHint = isMuMu
    ? 'Toàn màn hình MuMu (0..1000).'
    : `Vùng game (${orientation === 'landscape' ? 'y_norm > 60' : 'y_norm > 70'}).`;
  const langHint =
    language === 'zh'
      ? 'Tiếng Trung (福利/禮包碼/兌換碼/領取).'
      : language === 'en'
      ? 'Tiếng Anh (Welfare/Giftcode/Redeem/Claim).'
      : 'Tiếng Việt.';

  const prompt = `AI tìm màn hình NHẬP GIFTCODE game "${gameName || 'Game'}" (${isMuMu ? 'MuMu' : 'Web H5'}, ${viewport.width}x${viewport.height}). ${regionHint} ${langHint}
HƯỚNG DẪN VÀO CHỖ NHẬP CODE CỦA NGƯỜI DÙNG:
${giftcodeGuide || 'Tìm Sảnh Phúc Lợi / Sự Kiện / Avatar / Cài đặt -> tab Mã Kích Hoạt / Giftcode / Đổi Mã.'}
${aiNotes ? `LƯU Ý GAME: ${aiNotes}` : ''}

QUY TẮC:
1. Nếu ĐÃ THẤY RÕ đồng thời CẢ ô text để nhập code VÀ nút xác nhận/Nhận thưởng/Đổi -> đặt status="ready_to_type", điền đúng tâm (0..1000) vào input_x_norm/input_y_norm và claim_x_norm/claim_y_norm (không cần click nữa).
2. Nếu chưa tới chỗ nhập code: bấm đúng icon/tab tiếp theo theo hướng dẫn -> status="navigating", action="click", điền x_norm/y_norm.
3. Nếu có popup quảng cáo/nạp tiền chắn đường -> đóng X / Từ chối (status="popup_close"${isMuMu ? ' hoặc action="back"' : ''}). Nếu đang loading -> action="wait".
Bước ${stepIndex}, trước đó: ${lastActionDesc || 'Chưa có'}.

Trả JSON:
{"status":"navigating|ready_to_type|popup_close|loading","action":"click|back|wait","x_norm":number|null,"y_norm":number|null,"input_x_norm":number|null,"input_y_norm":number|null,"claim_x_norm":number|null,"claim_y_norm":number|null,"reason":"ngắn gọn tiếng Việt"}`;

  return callGeminiJson({ apiKey, modelRef, prompt, base64Jpg });
}

export async function askGeminiGiftcodePostClaim({
  apiKey,
  modelRef,
  gameName,
  orientation = 'portrait',
  base64Jpg,
}) {
  const prompt = `Kiểm tra màn hình SAU KHI BẤM NHẬN THƯỞNG GIFTCODE game "${gameName || 'Game'}" (${orientation}).
Cho biết có popup phần thưởng/thông báo CHẮN GIỮA MÀN HÌNH cần bấm đóng mới nhập tiếp mã sau được không?
(Lưu ý: nếu chỉ là dòng chữ toast bay qua không che ô nhập và nút Nhận Thưởng vẫn bấm được bình thường -> has_blocking_popup=false).
Trả JSON (0..1000):
{"has_blocking_popup":boolean,"dismiss_x_norm":number|null,"dismiss_y_norm":number|null,"still_on_giftcode_screen":boolean,"note":"ngắn gọn"}`;

  return callGeminiJson({ apiKey, modelRef, prompt, base64Jpg });
}

export async function analyzeRunForFeedback({
  apiKey,
  modelRef,
  gameName,
  sessionGoal = 'both',
  aiNotes = '',
  learnedNotes = '',
  stopReason = '',
  totalElapsedSec = 0,
  maxLevelSeen = 0,
  historyComparison = '',
  growthMetrics = {},
  uncertainItems = [],
  humanInterventions = [],
  fullLogs = [],
}) {
  const logs = Array.isArray(fullLogs) ? fullLogs : [];
  const compactRows = logs.map((l) => {
    const coord =
      l.x != null
        ? `(${l.x},${l.y}${l.to_x != null ? `->${l.to_x},${l.to_y}` : ''}${l.move_dir ? ` [${l.move_dir}]` : ''})`
        : '';
    const statsTag =
      l.detected_power != null || l.detected_level != null
        ? `[Lv:${l.detected_level ?? '?'}|LC:${l.detected_power ?? '?'}]`
        : '';
    return `#${l.step} ${l.elapsedSec}s [${l.state}->${l.action}]${coord}${statsTag}: ${String(l.reason || l.error || '').slice(0, 110)}`;
  });

  // Giu toi da ~65 dong tieu bieu (dau + loi/phan van + cuoi) de prompt nhe
  let sampleLines = compactRows;
  if (compactRows.length > 65) {
    const head = compactRows.slice(0, 18);
    const midHighlights = compactRows
      .slice(18, -28)
      .filter((line) => /error|chống lao|kẹt|phân vân|popup|exit|cầu|hộp|tăng|bỏ qua|chờ|LC:/i.test(line))
      .slice(0, 20);
    const tail = compactRows.slice(-28);
    sampleLines = [...head, '...(rut gon)...', ...midHighlights, '...(phan cuoi)...', ...tail];
  }

  const gm = growthMetrics || {};
  const goalLabel =
    sessionGoal === 'level' ? 'Tang Level' : sessionGoal === 'power' ? 'Tang Luc Chien' : 'Tang ca Level & Luc Chien';
  const lvSummary =
    gm.startLevel != null && gm.endLevel != null
      ? `${gm.startLevel} -> ${gm.endLevel} (chenh: ${gm.deltaLevel >= 0 ? '+' : ''}${gm.deltaLevel})`
      : `Max thay: ${maxLevelSeen || 'Chua doc duoc'}`;
  const powSummary =
    gm.startPower != null && gm.endPower != null
      ? `${gm.startPower.toLocaleString()} -> ${gm.endPower.toLocaleString()} (chenh: ${gm.deltaPower >= 0 ? '+' : ''}${gm.deltaPower.toLocaleString()})`
      : 'Chua doc duoc LC tren HUD';
  const breakdownStr = gm.actionBreakdown
    ? Object.entries(gm.actionBreakdown)
        .filter(([, v]) => v > 0)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ')
    : 'Khong ro';
  const jumpsStr =
    Array.isArray(gm.growthEvents) && gm.growthEvents.length > 0
      ? gm.growthEvents
          .slice(0, 10)
          .map(
            (e) =>
              `- Step ${e.step} (${e.elapsedSec}s): ${e.kind === 'power' ? 'Luc chien' : 'Level'} ${e.from} -> ${e.to} (+${e.delta}) | Sau cac buoc: ${e.context || 'n/a'}`
          )
          .join('\n')
      : 'Khong ghi nhan buoc nhay Level/Luc chien ro ret nao trong phien.';

  const uncertainText =
    uncertainItems.length > 0
      ? uncertainItems.map((u) => `- ${u.elapsedSec}s [Step ${u.step}]: ${u.note}`).join('\n')
      : 'Khong co';

  const interventionsText =
    Array.isArray(humanInterventions) && humanInterventions.length > 0
      ? humanInterventions
          .slice(0, 15)
          .map((h) => {
            const act =
              h.kind === 'drag'
                ? `Keo (${h.x},${h.y})->(${h.toX},${h.toY}) [${h.dir}] ${h.holdMs || 0}ms`
                : h.kind === 'key'
                ? `Phim [${h.key}]`
                : `Click (${h.x},${h.y})`;
            return `- ${h.id} (${h.elapsedSec}s sau Step ${h.stepAfter}, man hinh: ${h.screenState}, bot truoc do: ${String(h.lastBotAction || '').slice(0, 70)}): ${act}`;
          })
          .join('\n')
      : 'Khong co';

  const prompt = `Ban la AI QA Reviewer phan tich hieu qua sau 1 phien auto game "${gameName || 'Game'}".
CHI SO MUC TIEU & TANG TRUONG THUC TE:
- Muc tieu phien: ${goalLabel} | Thoi gian chay: ${totalElapsedSec}s | Ly do dung: ${stopReason}
- Level HUD: ${lvSummary}
- Luc Chien HUD: ${powSummary}
- Phan bo hanh dong (${logs.length} buoc): ${breakdownStr}
- Cac moc tang truong ghi nhan duoc:
${jumpsStr}

NGU CANH KHAC:
- Note goc nguoi dung: ${aiNotes || 'Chua co'}
- Kinh nghiem da hoc truoc do: ${learnedNotes || 'Chua co'}
- Cac diem AI phan van:
${uncertainText}
- Thao tac tay nguoi dung can thiep:
${interventionsText}

${historyComparison ? `SO SÁNH CÁC PHIÊN TRƯỚC (CHỐNG HỌC NGƯỢC):
${historyComparison}
Nếu lên cấp/lực chiến chậm hơn hoặc bấm trượt/kẹt nhiều hơn, hãy đối chiếu nhật ký và loại bỏ các quy tắc AI thử nghiệm gây phản tác dụng khỏi refined_learned_rules. Viết trend_note bằng một câu ngắn tiếng Việt về xu hướng.` : ''}
Nhat ky thao tac:
${sampleLines.join('\n')}

NHIEM VU:
1. "goal_status": "achieved" (dat muc tieu/tang ro ret), "partial" (tang nhe hoac moi dat 1 ve), hoac "stalled" (dung im/khong len Lv lan LC hoac bi ket).
2. "growth_diagnosis": Phan tich 2-4 cau tieng Viet DUNG TRONG TAM dua tren so lieu tren: neu TANG NHIEU thi chi ro nho thao tac/tinh nang nao o Step nao; neu KHONG TANG thi chi ro vi sao (VD: ket shop nap, click lap, sai muc tieu, thieu tai nguyen, khong mo duoc man nang tuong...).
3. "summary": Tom tat ngan gon 1-2 cau ve luong chay va can thiep tay (neu co).
4. "auto_learned": Toi da 3 quy tac moi cu the giup lan sau tang Level/Luc chien hieu qua hon (khong lap lai Note goc).
5. "refined_learned_rules": Gop + tinh gon danh sach quy tac AI tu hoc cu + moi thanh toi da 6 quy tac ngan gon nhat (bo quy tac trung hoac loi thoi).
6. "questions_for_user": Toi da 3 cau hoi cu the cho QA ve cac cho ket/thao tac tay (neu muot thi de []).

Tra ve JSON chuan:
{"trend_note":"","goal_status":"achieved|partial|stalled","growth_diagnosis":"...","summary":"...","auto_learned":["..."],"refined_learned_rules":["..."],"questions_for_user":[{"id":"q1","context":"Step/tinh huong","question":"Cau hoi?"}]}`;

  const res = await callVisionJson({
    apiKey,
    modelRef,
    prompt,
    base64Jpg: null,
    maxOutputTokens: 900,
  });
  const d = res.decision || {};
  const validStatus = ['achieved', 'partial', 'stalled'].includes(d.goal_status) ? d.goal_status : 'partial';
  return {
    trend_note: historyComparison && typeof d.trend_note === 'string' ? d.trend_note.trim() : '',
    goal_status: validStatus,
    growth_diagnosis: String(d.growth_diagnosis || '').trim(),
    summary: String(d.summary || '').trim(),
    auto_learned: Array.isArray(d.auto_learned)
      ? d.auto_learned.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 3)
      : [],
    refined_learned_rules: Array.isArray(d.refined_learned_rules)
      ? d.refined_learned_rules.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6)
      : [],
    questions_for_user: Array.isArray(d.questions_for_user)
      ? d.questions_for_user
          .filter((q) => q && q.question)
          .slice(0, 3)
          .map((q, idx) => ({
            id: String(q.id || `q${idx + 1}`),
            context: String(q.context || '').trim(),
            question: String(q.question || '').trim(),
          }))
      : [],
    modelUsed: res.modelUsed || modelRef.current,
    tokens: res.usage?.totalTokens || 0,
  };
}

export async function researchGameOnline({
  geminiApiKeys = [],
  model = 'gemini-3.5-flash',
  gameName = '',
  nativeName = '',
  gameUrl = '',
  platform = 'web',
  language = 'vi',
  detectedPageTitle = '',
  aiNotes = '',
}) {
  const keys = (geminiApiKeys || []).filter(Boolean);
  if (keys.length === 0) {
    throw new Error('Can it nhat 1 GEMINI_API_KEY de chay Research Google Search.');
  }

  const candidateModels = [
    ...new Set([
      model,
      'gemini-3.5-flash',
      'gemini-3.6-flash',
      'gemini-3.8-flash',
      'gemini-flash-latest',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite-preview',
    ]),
  ].filter((m) => m && !retiredModels.has(m));

  const searchPrompt = `Hay su dung Google Search de tim kiem huong dan cach choi, meo tan thu, cach tang Level nhanh va cach tang Luc chien hieu qua cho game duoi day:
- Ten hien thi: "${gameName}"
- Ten goc / Tu khoa tim kiem nguoi dung nhap: "${nativeName || 'Chua co'}"
- Tieu de trang web tu dong lay duoc: "${detectedPageTitle || 'Khong co'}"
- Nen tang: ${platform === 'mumu' ? 'Android Mobile (MuMu)' : 'Web H5'} | Ngon ngu game: ${language} | URL: ${gameUrl || 'Khong co'}
- Ghi chu san co: ${aiNotes || 'Khong co'}

QUY TAC CHONG BIA THONG TIN (BAT BUOC):
- Chi tong hop tu cac nguon tim duoc qua Google Search thuc te (TapTap, 9Game, Wiki, Facebook, YouTube, Forum...).
- Neu KHONG tim thay thong tin xac thuc khop voi game nay (vi la game clone/noi bo it tai lieu), hay dat "found": false va ghi ro trong "note" thay vi tu bia ten tinh nang tu game khac.
- Neu TIM THAY ("found": true), hay trich xuat ngan gon, thuc dung de AI dieu khien UI game hieu duoc:
  1. "level_tips": 2-3 y cach len Level nhanh (tinh nang cho nhieu EXP, main quest, sweep...).
  2. "power_tips": 2-3 y cach tang Luc chien manh nhat (Gacha o dau, nang gi truoc, mo khoa gi...).
  3. "traps_warnings": 1-2 luu y bay nap / cho khong nen tieu kim cuong bua bai.
  4. "ui_keywords": Cac tu khoa nut/menu quan trong bang dung ngon ngu game (${language}) ma nguoi choi can bam.

Tra ve DUY NHAT JSON chuan (khong markdown thua):
{"found":boolean,"resolved_title":"Ten game chinh xac tim duoc","level_tips":["..."],"power_tips":["..."],"traps_warnings":["..."],"ui_keywords":["..."],"note":"..."}`;

  const errs = [];
  for (const modelName of candidateModels) {
    for (const key of keys) {
      const tag = `gem:${keyTag(key)}`;
      const id = slotId(tag, modelName);
      if ((slotCooldownUntil.get(id) || 0) > Date.now()) continue;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
      try {
        const isGemini3Flash = /^gemini-3\./i.test(modelName) && /flash/i.test(modelName);
        let allowThinkingCfg = isGemini3Flash;
        let allowJsonMime = true;
        let res = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const generationConfig = {
            temperature: 0.2,
            maxOutputTokens: 3072,
            ...(allowJsonMime ? { responseMimeType: 'application/json' } : {}),
            ...(allowThinkingCfg ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {}),
          };
          res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': key,
            },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: searchPrompt }] }],
              tools: [{ google_search: {} }],
              generationConfig,
            }),
            signal: AbortSignal.timeout(22000),
          });
          if (res.status === 400 && allowThinkingCfg) {
            allowThinkingCfg = false;
            continue;
          }
          // Mot so model cu khong cho ket hop Google Search tool voi JSON MIME.
          if (res.status === 400 && allowJsonMime) {
            allowJsonMime = false;
            continue;
          }
          break;
        }

        if (res.ok) {
          recordSlotCall(id, tag);
          const data = await res.json();
          const cand = data?.candidates?.[0] || {};
          const rawText = cand?.content?.parts?.map((p) => p.text || '').join('\n') || '{}';
          const chunks = cand?.groundingMetadata?.groundingChunks || [];
          const sources = [];
          const seenUrl = new Set();
          for (const ch of chunks) {
            const u = ch?.web?.uri;
            const t = ch?.web?.title || u;
            if (u && !seenUrl.has(u)) {
              seenUrl.add(u);
              sources.push({ title: t, url: u });
            }
          }

          let parsed;
          let parseFailed = false;
          try {
            parsed = safeParseJson(rawText);
          } catch {
            parseFailed = true;
            parsed = {};
          }
          const usage = data?.usageMetadata || {};
          const isFound = Boolean(parsed.found) || sources.length > 0;
          const sections = [];
          if (isFound) {
            if (parsed.resolved_title) sections.push(`Game: ${parsed.resolved_title}`);
            if (Array.isArray(parsed.level_tips) && parsed.level_tips.length) {
              sections.push(`- Tăng Level: ${parsed.level_tips.join('; ')}`);
            }
            if (Array.isArray(parsed.power_tips) && parsed.power_tips.length) {
              sections.push(`- Tăng Lực chiến: ${parsed.power_tips.join('; ')}`);
            }
            if (Array.isArray(parsed.traps_warnings) && parsed.traps_warnings.length) {
              sections.push(`- Lưu ý/Tránh: ${parsed.traps_warnings.join('; ')}`);
            }
            if (Array.isArray(parsed.ui_keywords) && parsed.ui_keywords.length) {
              sections.push(`- Từ khóa UI: ${parsed.ui_keywords.join(', ')}`);
            }
          }

          return {
            found: isFound,
            resolvedTitle: parsed.resolved_title || detectedPageTitle || nativeName || gameName,
            researchNotes: sections.join('\n'),
            note:
              (!parseFailed && parsed.note) ||
              (isFound
                ? 'Đã tổng hợp từ Google Search.'
                : 'Không tìm thấy nguồn hướng dẫn xác thực cho game này.'),
            sources: sources.slice(0, 6),
            modelUsed: modelName,
            tokens: usage.totalTokenCount || 0,
          };
        }

        const errText = await res.text().catch(() => '');
        if (res.status === 404) retiredModels.add(modelName);
        else if (res.status === 429) {
          const cd = classifyGemini429CooldownMs(errText);
          slotCooldownUntil.set(id, Date.now() + cd.ms);
        }
        errs.push(`${modelName}:${res.status}`);
        if (res.status === 400 || res.status === 404 || res.status === 429 || res.status === 503) {
          continue;
        }
        throw new Error(`Gemini Search ${res.status} (${modelName}): ${errText.slice(0, 120)}`);
      } catch (err) {
        if (err.name === 'TimeoutError' || err.name === 'AbortError') {
          errs.push(`${modelName}:timeout`);
          continue;
        }
        throw err;
      }
    }
  }
  throw new Error(`Khong the chay Google Search Research: ${errs.join(' | ')}`);
}
