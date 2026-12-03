import { VIEWPORT } from './config.mjs';

let cachedFlashModels = null;
const retiredModels = new Set(['gemini-2.5-flash', 'gemini-2.5-flash-lite']);
const rateLimitedUntil = new Map();

export async function getFlashModelCandidates(apiKey, preferredModel) {
  const now = Date.now();
  const isAvailable = (m) => m && !retiredModels.has(m) && (rateLimitedUntil.get(m) || 0) <= now;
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
  ].filter(isAvailable);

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
          !/image|tts|audio|live|thinking|omni|2\.5/i.test(m.name)
      )
      .map((m) => m.name.replace(/^models\//, ''))
      .filter((m) => !retiredModels.has(m));
    const prioritized = preferredOrder.filter((m) => apiModels.includes(m));
    const remaining = apiModels.filter((m) => !prioritized.includes(m) && !/preview/i.test(m));
    cachedFlashModels = [...new Set([...prioritized, ...remaining, ...apiModels])];
    return cachedFlashModels.filter(isAvailable);
  } catch {
    return [...new Set(preferredOrder)];
  }
}

function describeModuleRule(mod, rank, elapsedSec, durationSeconds) {
  const opts = mod.options || {};
  switch (mod.id) {
    case 'main_quest':
      return `[ƯU TIÊN #${rank} - NHIỆM VỤ CHÍNH TUYẾN]:
   - Tìm thanh "Chính Tuyến" / ô "Nhiệm vụ" chính (thường ở giữa dưới x_norm 330..650, y_norm 775..845 hoặc góc trên trái tùy game).
   - Nếu thấy thông báo "vượt ải", "đạt ải", "đạt level/cấp XX mở", "chưa mở khóa" -> đặt state="quest_blocked" để nhường sang ưu tiên tiếp theo.
   - Nếu có "(Hoàn thành)" hoặc nhân vật đứng yên -> state="quest_bar", click chính giữa thanh/ô nhiệm vụ chính đó. Đang auto-đánh -> state="combat", action="wait".`;

    case 'upgrade_power': {
      const burstRule = opts.burstRedDot !== false
        ? `CHỈ đặt state="upgrade_red_dot", repeat_clicks=5 khi NHÌN THẤY CHẤM ĐỎ nằm trực diện trên góc BUTTON nâng cấp sáng màu (VD: Bồi dưỡng nhanh, Cường hóa, Tăng cấp, Tăng bậc).`
        : `Bấm từng phát 1 (repeat_clicks=1) cho mọi nút nâng cấp.`;
      const equipRule = opts.includeQuickEquip
        ? `Nút "Mặc nhanh" vẫn chỉ bấm 1 lần (state="upgrade", repeat_clicks=1).`
        : `TUYỆT ĐỐI KHÔNG dùng repeat_clicks>1 cho nút "Mặc nhanh" không có chấm đỏ hoặc tab điều hướng.`;
      return `[ƯU TIÊN #${rank} - NÂNG CẤP TÀI NGUYÊN & LỰC CHIẾN]:
   - Ngoài màn chính: tìm icon có CHẤM ĐỎ (Nhân Vật, Rèn, Kỹ Năng, Đồng Hành/Sủng/Thú cưỡi/Thêm...) -> state="upgrade", mở vào (tránh bấm lại icon vừa thoát).
   - Bên trong tính năng: ${burstRule} ${equipRule}
   - Hết chấm đỏ/hết đồ/nút xám -> ĐẶT state="upgrade" và bấm ĐÚNG TỌA ĐỘ nút X / Trở về (góc phải) thoát ra tìm chấm đỏ khác. Ngoài màn chính hết sạch chấm đỏ -> state="red_dot_done".`;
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

export function buildDynamicPrompt({ gameName, modules, elapsedSec, durationSeconds, lastActionDesc, modeHint }) {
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
    disabledNotes.push('- MỤC NHIỆM VỤ CHÍNH ĐANG TẮT: CẤM bấm thanh Chính Tuyến ở giữa dưới.');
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

  return `AI QA KKL Auto chơi game H5 "${gameName || 'Game H5'}" (${Math.round(durationSeconds / 60)}p, màn ${VIEWPORT.width}x${VIEWPORT.height}). Chỉ thao tác vùng game (y_norm > 70, bỏ thanh cổng game trên cùng).

LỚP NỀN BẮT BUỘC (LUÔN CAO HƠN CÁC MỤC BÊN DƯỚI):
- Tải game ("đang khởi tạo", "đang tải", %): state="loading", action="wait".
- Trang chủ cổng game: tìm đúng game "${gameName || 'đang chọn'}" và bấm "Chơi ngay" 1 lần. Màn Server/Tạo nhân vật: bấm "Bắt đầu game"/"Tạo nhân vật".
- NGOẠI LỆ TUTORIAL: Nút hướng dẫn bị XÁM MÀU/mờ hoặc bấm >= 3 lần không đổi -> ĐÓNG tính năng đó (bấm đúng tọa độ X / Trở về).
- VÒNG VÀNG / BÀN TAY / MŨI TÊN NPC HƯỚNG DẪN (còn sáng): LUÔN THẮNG CHẤM ĐỎ -> state="tutorial_ring", click ĐÚNG TÂM vòng vàng${tutorialRingExtra}.
- BẪY NẠP & THANH TOÁN: Sự kiện có nút "Nhận"/"Nhận miễn phí" không chuyển thanh toán -> cứ bấm nhận. Gói bẫy ("Nhận x2/Mua" vs "Từ chối/Để sau") -> bấm "Từ chối"/"Để sau"/X. Mở màn thanh toán VNĐ/QR -> bấm X đóng ngay. Phân vân -> ghi vào "uncertain_note".
${disabledNotes.length > 0 ? '\nCÁC MỤC ĐANG TẮT (TUYỆT ĐỐI KHÔNG THỰC HIỆN):\n' + disabledNotes.join('\n') : ''}

THỨ TỰ CÁC TÍNH NĂNG ĐƯỢC BẬT (từ cao xuống thấp):
${moduleRules}

${modeHint || ''}
Thời gian: ${elapsedSec.toFixed(0)}s/${durationSeconds}s. Bước trước: ${lastActionDesc || 'Không'}.

Trả JSON chuẩn (tọa độ 0..1000):
{"state":"${allowedStates}","detected_level":number|null,"action":"click|wait","x_norm":number,"y_norm":number,"repeat_clicks":number,"uncertain_note":string|null,"reason":"ngắn gọn tiếng Việt"}`;
}

export async function askGeminiNextAction({
  apiKey,
  modelRef,
  gameName,
  base64Jpg,
  modules,
  elapsedSec,
  durationSeconds,
  lastActionDesc,
  modeHint,
}) {
  const prompt = buildDynamicPrompt({ gameName, modules, elapsedSec, durationSeconds, lastActionDesc, modeHint });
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

  const candidates = await getFlashModelCandidates(apiKey, modelRef.current);
  const now = Date.now();
  const tryOrder = [...new Set([modelRef.current, ...candidates])]
    .filter((m) => m && !retiredModels.has(m) && (rateLimitedUntil.get(m) || 0) <= now)
    .slice(0, 8);

  const errSummary = [];
  if (tryOrder.length === 0) {
    throw new Error('Tat ca model Flash deu dang tam nghi 10p do cham gioi han 429 (RPD/RPM).');
  }
  for (const modelName of tryOrder) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12000),
      });

      if (res.ok) {
        if (modelName !== modelRef.current && /lite/i.test(modelName)) {
          modelRef.current = modelName;
        }
        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        const usage = data?.usageMetadata || {};
        return {
          decision: JSON.parse(rawText),
          modelUsed: modelName,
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
        rateLimitedUntil.set(modelName, Date.now() + 600000);
      }
      await res.text().catch(() => '');
      errSummary.push(`${modelName}:${res.status}`);
      if (res.status === 404 || res.status === 429 || res.status === 503) {
        await new Promise((r) => setTimeout(r, 350));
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

  throw new Error(`Tat ca model Flash deu loi: ${errSummary.join(' | ')}`);
}
