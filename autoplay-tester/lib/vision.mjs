import { getViewport } from './config.mjs';

let cachedFlashModels = null;
const retiredModels = new Set(['gemini-2.5-flash', 'gemini-2.5-flash-lite']);
const slotCooldownUntil = new Map(); // key: `${providerTag}::${model}` -> timestamp ms
const slotRecentCalls = new Map();   // key: `${providerTag}::${model}` -> number[] (timestamps in 60s)
const PREFERRED_LITE_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];

function keyTag(key) {
  if (!key) return 'none';
  return key.length <= 10 ? key : `${key.slice(0, 6)}..${key.slice(-4)}`;
}

function slotId(tag, model) {
  return `${tag}::${model}`;
}

function getSlotRpm(id, now = Date.now()) {
  const arr = slotRecentCalls.get(id);
  if (!arr) return 0;
  while (arr.length > 0 && now - arr[0] >= 60000) arr.shift();
  return arr.length;
}

function recordSlotCall(id, now = Date.now()) {
  const arr = slotRecentCalls.get(id) || [];
  while (arr.length > 0 && now - arr[0] >= 60000) arr.shift();
  arr.push(now);
  slotRecentCalls.set(id, arr);
}

function isSlotAvailable(tag, model, now = Date.now(), maxPerSlotRpm = 13) {
  if (!model || retiredModels.has(model)) return false;
  const id = slotId(tag, model);
  if ((slotCooldownUntil.get(id) || 0) > now) return false;
  return getSlotRpm(id, now) < maxPerSlotRpm;
}

export async function getFlashModelCandidates(apiKey, preferredModel) {
  if (!apiKey) return [...PREFERRED_LITE_MODELS];
  const now = Date.now();
  const tag = keyTag(apiKey);
  const isAvailable = (m) => isSlotAvailable(tag, m, now, 13);
  if (cachedFlashModels) return cachedFlashModels.filter(isAvailable);

  const preferredOrder = [
    preferredModel,
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.1-flash-lite-preview',
    'gemini-flash-lite-latest',
    'gemini-3.5-flash',
    'gemini-3.6-flash',
    'gemini-3.8-flash',
    'gemini-flash-latest',
  ].filter(Boolean);

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return [...new Set(preferredOrder)].filter(isAvailable);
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
    return cachedFlashModels.filter(isAvailable);
  } catch {
    return [...new Set(preferredOrder)].filter(isAvailable);
  }
}

function describeModuleRule(mod, rank, elapsedSec, durationSeconds) {
  const opts = mod.options || {};
  switch (mod.id) {
    case 'main_quest':
      return `[ƯU TIÊN #${rank} - NHIỆM VỤ CHÍNH TUYẾN]:
   - Tìm thanh "Chính Tuyến" / ô "Nhiệm vụ" chính (thường ở giữa dưới hoặc góc trên trái tùy game).
   - Nếu thấy thông báo "vượt ải", "đạt ải", "đạt level/cấp XX mở", "chưa mở khóa" -> đặt state="quest_blocked" để nhường sang ưu tiên tiếp theo.
   - Nếu có "(Hoàn thành)" hoặc nhân vật đứng yên -> state="quest_bar", click chính giữa thanh/ô nhiệm vụ chính đó. Đang auto-đánh -> state="combat", action="wait".`;

    case 'upgrade_power': {
      const burstRule = opts.burstRedDot !== false
        ? `CHỈ đặt state="upgrade_red_dot", repeat_clicks=5 cho NÚT HÀNH ĐỘNG nâng cấp thật ở PHẦN DƯỚI bảng / dưới nguyên liệu (VD: "Tăng Cấp", "Tăng Cấp Nhanh", "Cường Hóa", "Bồi Dưỡng Nhanh", "Kích Hoạt", "Đột Phá") khi nút sáng màu và còn nguyên liệu (>0), KỂ CẢ khi nút đó KHÔNG gắn chấm đỏ!`
        : `Bấm từng phát 1 (repeat_clicks=1) cho mọi nút nâng cấp thật ở phần dưới bảng.`;
      const equipRule = opts.includeQuickEquip
        ? `Nút "Mặc nhanh" chỉ bấm 1 lần (state="upgrade", repeat_clicks=1).`
        : `TUYỆT ĐỐI KHÔNG bấm nút "Mặc nhanh" nếu không có vòng vàng NPC; cũng không dùng repeat_clicks>1 cho tab điều hướng.`;
      return `[ƯU TIÊN #${rank} - NÂNG CẤP TÀI NGUYÊN & LỰC CHIẾN]:
   - Ngoài màn chính: tìm icon có CHẤM ĐỎ / dấu (!) (Nhân Vật, Rèn, Kỹ Năng, Tọa Kỵ, Sủng Vật, Thêm...) -> state="upgrade", mở vào (tránh bấm lại icon vừa thoát).
   - PHÂN BIỆT TAB BÁO HIỆU vs NÚT BẤM THẬT: Ô/tab nằm ở ĐỈNH BẢNG hoặc thanh tab bên cạnh có dấu chấm đỏ / (!) (VD: tab "Tăng Bậc (!)", "Tọa Kỵ (!)" đang được chọn sáng sẵn) CHỈ LÀ TIÊU ĐỀ BÁO CÒN ĐỒ NÂNG BÊN TRONG, KHÔNG PHẢI NÚT NÂNG CẤP -> CẤM bấm lặp lại vào tiêu đề tab đang mở sẵn! Hãy nhìn xuống PHÍA DƯỚI bảng để bấm nút hành động thật ("Tăng Cấp", "Tăng Cấp Nhanh", "Cường Hóa"...) hoặc icon đan/vật phẩm có MŨI TÊN XANH (↑) còn số lượng (>0). Nếu nguyên liệu ghi 0 hoặc nút xám -> bỏ qua không bấm.
   - Bên trong tính năng: ${burstRule} ${equipRule}
   - Hết nguyên liệu / nút hành động đều xám / không nâng được nữa -> ĐẶT state="upgrade" và bấm ĐÚNG TỌA ĐỘ nút X / Trở về thoát ra tìm mục khác. Ngoài màn chính hết sạch chấm đỏ -> state="red_dot_done".`;
    }

    case 'dungeon_boss':
      return `[ƯU TIÊN #${rank} - PHÓ BẢN & SĂN BOSS]:
   - Tìm & mở mục Phó bản, Boss đơn, Tháp vượt ải, Đấu trường PVP có lượt/chấm đỏ -> state="side_quest".
   - Bên trong: bấm Khiêu chiến / Quét nhanh / Nhận thưởng; đánh xong bấm Thoát / Trở về / X về màn chính.`;

    case 'claim_events':
      return `[ƯU TIÊN #${rank} - NHẬN THƯỞNG EVENT & PHÚC LỢI]:
   - Tìm chấm đỏ ở Phúc Lợi, Điểm danh, Quà đăng nhập, Thư, Thành tựu, Sự kiện -> state="event_claim", bấm "Nhận" / "Nhận miễn phí".
   - Nếu bấm mở sang màn thanh toán tiền thật/QR/gói VNĐ -> bấm X / Quay lại đóng ngay!`;

    case 'scout_shop': {
      const nearEnd = durationSeconds - elapsedSec <= 90;
      if (opts.lastMinutesOnly && !nearEnd) {
        return `[ƯU TIÊN #${rank} - KHẢO SÁT SHOP (CHỜ CUỐI PHIÊN)]: Chưa tới 90s cuối, tạm chưa mở Shop.`;
      }
      return `[ƯU TIÊN #${rank} - KHẢO SÁT SHOP & MONETIZATION (CHỤP REVIEW)]:
   - Mở các mục Shop / Cửa hàng / Thẻ tháng / Gói tân thủ / Quỹ / Nút xem QC (IAA) để ghi hình (KHÔNG xác nhận mua/thanh toán tiền thật), xem xong bấm X qua mục khác -> state="scout_shop".`;
    }

    default:
      return '';
  }
}

export function buildDynamicPrompt({
  gameName,
  platform = 'web',
  orientation = 'portrait',
  viewport: customViewport = null,
  language = 'vi',
  allowDrag = false,
  aiNotes = '',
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

  const moduleRules =
    enabledModules.length > 0
      ? enabledModules.map((m, idx) => describeModuleRule(m, idx + 1, elapsedSec, durationSeconds)).join('\n')
      : `[ƯU TIÊN #1]: Chỉ làm theo vòng vàng hướng dẫn NPC và đóng popup nạp tiền.`;

  const disabledNotes = [];
  if (!upgradeEnabled) {
    disabledNotes.push(
      '- MỤC NÂNG CẤP TÀI NGUYÊN ĐANG TẮT: CẤM tự ý mở Nhân Vật, Rèn, Kỹ Năng, Sủng, Thú cưỡi, Đồng hành hay bấm chấm đỏ nâng cấp! (Nếu đang lỡ ở trong màn nâng cấp mà không có vòng vàng NPC thì bấm Trở về/X thoát ra ngay).'
    );
  }
  if (!dungeonEnabled) {
    disabledNotes.push('- MỤC PHÓ BẢN & BOSS ĐANG TẮT: CẤM tự ý mở Phó bản, Săn Boss, Đấu trường.');
  }
  if (!eventEnabled) {
    disabledNotes.push('- MỤC NHẬN THƯỞNG EVENT ĐANG TẮT: CẤM tự ý mở Phúc lợi, Điểm danh, Sự kiện, Thư.');
  }
  if (!mainQuestEnabled) {
    disabledNotes.push('- MỤC NHIỆM VỤ CHÍNH ĐANG TẮT: CẤM bấm thanh Chính Tuyến.');
  }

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

  const tutorialRingExtra = upgradeEnabled
    ? ' (nếu vòng vàng chỉ nút nâng cấp có chấm đỏ góc nút -> state="upgrade_red_dot", repeat_clicks=5)'
    : '';

  const langHint =
    language === 'zh'
      ? 'Ngôn ngữ game là Tiếng Trung (chú ý nút 開始遊戲/挑戰/任務/領取/跳過/一鍵裝備; tránh nạp tiền 儲值/首充/購買).'
      : language === 'en'
      ? 'Ngôn ngữ game là Tiếng Anh (Start/Quest/Battle/Claim/Skip/Equip; tránh Purchase/Top-up/Shop buy).'
      : 'Ngôn ngữ game là Tiếng Việt.';

  const dragHint = allowDrag
    ? 'Nếu hướng dẫn/gameplay yêu cầu KÉO THẢ (VD kéo tướng từ A sang B): dùng action="drag", điền x_norm/y_norm (điểm bắt đầu) và to_x_norm/to_y_norm (điểm đích).'
    : '';

  const customNoteBlock = aiNotes
    ? `\nĐẶC TÍNH RIÊNG CỦA GAME "${gameName || 'này'}" (ƯU TIÊN TUÂN THỦ):\n${aiNotes}\n`
    : '';

  const isMuMu = platform === 'mumu';
  const regionHint = isMuMu
    ? 'Toàn bộ màn hình 0..1000 đều là game trên giả lập MuMu (kể cả sát mép trên y_norm 0..70).'
    : `Chỉ thao tác vùng game (${orientation === 'landscape' ? 'y_norm > 60' : 'y_norm > 70'}, bỏ thanh cổng game trên cùng).`;
  const entryLine = isMuMu
    ? '- Vào game: nếu đang ở màn hình tải / Đăng nhập / Chọn Server / Tạo nhân vật -> bấm nút bắt đầu / xác nhận.'
    : `- Trang chủ cổng game: tìm đúng game "${gameName || 'đang chọn'}" và bấm "Chơi ngay" 1 lần. Màn Server/Tạo nhân vật: bấm "Bắt đầu game"/"Tạo nhân vật".`;
  const backHint = isMuMu ? ' (hoặc dùng action="back" nếu kẹt popup không thấy nút X)' : '';
  const actionList = [allowDrag ? 'click|drag' : 'click', ...(isMuMu ? ['back'] : []), 'wait'].join('|');
  const dragSchema = allowDrag ? ',"to_x_norm":number|null,"to_y_norm":number|null' : '';

  return `AI QA KKL Auto chơi game "${gameName || 'Game'}" (${isMuMu ? 'Giả lập MuMu' : 'Web H5'}, ${orientation === 'landscape' ? 'màn ngang 16:9' : 'màn dọc 9:16'}, ${viewport.width}x${viewport.height}, ${Math.round(durationSeconds / 60)}p). ${regionHint} ${langHint} ${dragHint}
${customNoteBlock}
LỚP NỀN BẮT BUỘC (LUÔN CAO HƠN CÁC MỤC BÊN DƯỚI):
- Tải game ("đang khởi tạo", "đang tải", %): state="loading", action="wait".
${entryLine}
- NGOẠI LỆ TUTORIAL: Nút hướng dẫn bị XÁM MÀU/mờ hoặc bấm >= 3 lần không đổi -> ĐÓNG tính năng đó (bấm đúng tọa độ X / Trở về${backHint}).
- PHÂN BIỆT THOẠI NPC vs HƯỚNG DẪN BẮT BUỘC:
  + HỘP THOẠI NÓI CHUYỆN (cần bỏ qua): Có dòng thời gian đếm ngược bỏ qua ("Xs sau bỏ qua", "sau bỏ qua", nút "Bỏ qua"/Skip) -> state="dialogue", bấm chỗ "Bỏ qua" / hộp thoại để bỏ qua.
  + HỘP THOẠI / VÒNG VÀNG / BÀN TAY / MŨI TÊN HƯỚNG DẪN (KHÔNG có thời gian đếm ngược bỏ qua): LUÔN THẮNG CHẤM ĐỎ -> state="tutorial_ring". TUYỆT ĐỐI KHÔNG bấm vào chữ thoại hay bỏ qua! Hãy nhìn theo hướng mũi tên / vòng sáng / khung phát sáng mà hộp thoại đang HƯỚNG VỀ để click ĐÚNG TÂM nút/icon mục tiêu đó${tutorialRingExtra}.
- BẪY NẠP & THANH TOÁN: Sự kiện có nút "Nhận"/"Nhận miễn phí" không chuyển thanh toán -> cứ bấm nhận. Gói bẫy ("Nhận x2/Mua" vs "Từ chối/Để sau") -> bấm "Từ chối"/"Để sau"/X. Mở màn thanh toán VNĐ/QR -> bấm X đóng ngay. Phân vân -> ghi vào "uncertain_note".
${disabledNotes.length > 0 ? '\nCÁC MỤC ĐANG TẮT (TUYỆT ĐỐI KHÔNG THỰC HIỆN):\n' + disabledNotes.join('\n') : ''}

THỨ TỰ CÁC TÍNH NĂNG ĐƯỢC BẬT (từ cao xuống thấp):
${moduleRules}

${modeHint || ''}
- TĂNG TỐC THAO TÁC: Nếu nâng cấp ("upgrade_red_dot") còn nhiều nguyên liệu -> đặt repeat_clicks=5..8. Nếu đang thoại có chữ "sau bỏ qua" ("dialogue") -> đặt repeat_clicks=2..3 để bấm qua cả chuỗi. Có thể kèm tối đa 2 điểm trong "extra_clicks" CHỈ khi chắc chắn nút bấm tiếp theo đang hiện rõ (VD nhận thưởng xong bấm X đóng), bình thường để null.
Thời gian: ${elapsedSec.toFixed(0)}s/${durationSeconds}s. Bước trước: ${lastActionDesc || 'Không'}.

Trả JSON chuẩn (tọa độ chuẩn hóa 0..1000, trái->phải 0..1000, trên->dưới 0..1000):
{"state":"${allowedStates}","detected_level":number|null,"action":"${actionList}","x_norm":number,"y_norm":number${dragSchema},"repeat_clicks":number,"extra_clicks":[{"x_norm":number,"y_norm":number,"delay_ms":number}]|null,"uncertain_note":string|null,"reason":"ngắn gọn tiếng Việt"}`;
}

async function tryGeminiSlots({ geminiKeys, modelRef, prompt, base64Jpg, errSummary }) {
  if (!geminiKeys.length) return null;
  const now = Date.now();
  const discovered = await getFlashModelCandidates(geminiKeys[0], modelRef.current);
  const liteModels = [...new Set([...PREFERRED_LITE_MODELS, ...discovered.filter((m) => /lite/i.test(m))])].filter(
    (m) => !retiredModels.has(m)
  );
  const fallbackModels = discovered.filter((m) => !liteModels.includes(m) && !retiredModels.has(m));

  // Xoay đều giữa các slot (Key x LiteModel) theo RPM 60s thấp nhất trước để chia tải & tránh đụng 15 RPM/model
  const liteSlots = [];
  for (const modelName of liteModels) {
    for (const key of geminiKeys) {
      const tag = `gem:${keyTag(key)}`;
      if (isSlotAvailable(tag, modelName, now, 13)) {
        liteSlots.push({ key, tag, modelName, rpm: getSlotRpm(slotId(tag, modelName), now) });
      }
    }
  }
  liteSlots.sort((a, b) => a.rpm - b.rpm);

  const fallbackSlots = [];
  for (const modelName of fallbackModels.slice(0, 4)) {
    for (const key of geminiKeys) {
      const tag = `gem:${keyTag(key)}`;
      if (isSlotAvailable(tag, modelName, now, 5)) {
        fallbackSlots.push({ key, tag, modelName, rpm: getSlotRpm(slotId(tag, modelName), now) });
      }
    }
  }
  fallbackSlots.sort((a, b) => a.rpm - b.rpm);

  const slotsToTry = [...liteSlots, ...fallbackSlots].slice(0, 10);
  if (slotsToTry.length === 0) {
    errSummary.push('Gemini:all_slots_cooldown');
    return null;
  }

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

  for (let i = 0; i < slotsToTry.length; i += 1) {
    const { key, tag, modelName } = slotsToTry[i];
    const id = slotId(tag, modelName);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12000),
      });

      if (res.ok) {
        recordSlotCall(id);
        if (/lite/i.test(modelName)) modelRef.current = modelName;
        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        const usage = data?.usageMetadata || {};
        return {
          decision: JSON.parse(rawText),
          modelUsed: geminiKeys.length > 1 ? `${modelName} (${keyTag(key)})` : modelName,
          provider: 'gemini',
          usage: {
            promptTokens: usage.promptTokenCount || 0,
            outputTokens: usage.candidatesTokenCount || 0,
            totalTokens: usage.totalTokenCount || 0,
          },
        };
      }

      if (res.status === 404) {
        retiredModels.add(modelName);
      } else if (res.status === 429) {
        slotCooldownUntil.set(id, Date.now() + 600000);
      }
      await res.text().catch(() => '');
      errSummary.push(`${modelName}(${keyTag(key)}):${res.status}`);
      if (res.status === 404 || res.status === 429 || res.status === 503) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      throw new Error(`Gemini API ${res.status} (${modelName})`);
    } catch (err) {
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        errSummary.push(`${modelName}:timeout`);
        continue;
      }
      throw err;
    }
  }
  return null;
}

async function tryOpenAiSlots({ openaiKeys, openaiModel, modelRef, prompt, base64Jpg, errSummary }) {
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
          max_tokens: 240,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:image/jpeg;base64,${base64Jpg}`,
                    detail: 'high',
                  },
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (res.ok) {
        recordSlotCall(id);
        const data = await res.json();
        const rawText = data?.choices?.[0]?.message?.content || '{}';
        const usage = data?.usage || {};
        modelRef.lastProvider = 'openai';
        return {
          decision: JSON.parse(rawText),
          modelUsed: `openai/${modelName}`,
          provider: 'openai',
          usage: {
            promptTokens: usage.prompt_tokens || 0,
            outputTokens: usage.completion_tokens || 0,
            totalTokens: usage.total_tokens || 0,
          },
        };
      }

      if (res.status === 429) {
        slotCooldownUntil.set(id, Date.now() + 60000);
      }
      await res.text().catch(() => '');
      errSummary.push(`openai/${modelName}:${res.status}`);
      if (res.status === 429 || res.status === 503) continue;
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

export async function callVisionJson({ apiKey, modelRef, prompt, base64Jpg }) {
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
      prompt,
      base64Jpg,
      errSummary,
    });
  } else if (strategy === 'round_robin' && geminiKeys.length > 0 && openaiKeys.length > 0) {
    const preferOpenAi = modelRef.turnCounter % 2 === 0;
    if (preferOpenAi) {
      result = await tryOpenAiSlots({
        openaiKeys,
        openaiModel: modelRef.openaiModel,
        modelRef,
        prompt,
        base64Jpg,
        errSummary,
      });
      if (!result) {
        result = await tryGeminiSlots({ geminiKeys, modelRef, prompt, base64Jpg, errSummary });
      }
    } else {
      result = await tryGeminiSlots({ geminiKeys, modelRef, prompt, base64Jpg, errSummary });
      if (!result) {
        result = await tryOpenAiSlots({
          openaiKeys,
          openaiModel: modelRef.openaiModel,
          modelRef,
          prompt,
          base64Jpg,
          errSummary,
        });
      }
    }
  } else if (strategy === 'auto_fallback') {
    result = await tryGeminiSlots({ geminiKeys, modelRef, prompt, base64Jpg, errSummary });
    if (!result && openaiKeys.length > 0) {
      result = await tryOpenAiSlots({
        openaiKeys,
        openaiModel: modelRef.openaiModel,
        modelRef,
        prompt,
        base64Jpg,
        errSummary,
      });
    }
  } else {
    result = await tryGeminiSlots({ geminiKeys, modelRef, prompt, base64Jpg, errSummary });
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
  allowDrag,
  aiNotes,
  base64Jpg,
  modules,
  elapsedSec,
  durationSeconds,
  lastActionDesc,
  modeHint,
}) {
  const prompt = buildDynamicPrompt({
    gameName,
    platform,
    orientation,
    viewport,
    language,
    allowDrag,
    aiNotes,
    modules,
    elapsedSec,
    durationSeconds,
    lastActionDesc,
    modeHint,
  });
  return callGeminiJson({ apiKey, modelRef, prompt, base64Jpg });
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
