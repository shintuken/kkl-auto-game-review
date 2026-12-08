import { getViewport } from './config.mjs';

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

function describeModuleRule(mod, rank, elapsedSec, durationSeconds, isRoguelikeMode = false) {
  const opts = mod.options || {};
  switch (mod.id) {
    case 'main_quest':
      return `[ƯU TIÊN #${rank} - NHIỆM VỤ CHÍNH TUYẾN]:
   - Tìm thanh "Chính Tuyến" / ô "Nhiệm vụ" chính (thường ở giữa dưới hoặc góc trên trái tùy game).
   - Nếu thấy thông báo "vượt ải", "đạt ải", "đạt level/cấp XX mở", "chưa mở khóa" -> đặt state="quest_blocked" để nhường sang ưu tiên tiếp theo.
   - Nếu có "(Hoàn thành)" hoặc nhân vật đứng yên ở màn chính -> state="quest_bar", click chính giữa thanh/ô nhiệm vụ chính đó.${
     isRoguelikeMode
       ? ' Khi đang trong trận chiến Roguelike có joystick -> KHÔNG trả action="wait" để đứng yên; hãy dùng action="move" hoặc "drag" điều khiển joystick di chuyển né skill/quái!'
       : ' Đang auto-đánh -> state="combat", action="wait".'
   }`;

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
  learnedNotes = '',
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

  const isRoguelikeMode =
    Boolean(allowDrag) ||
    /roguelike|joystick|né\s*(chiêu|skill|đạn)|lên\s*xuống\s*qua\s*lại|di\s*chuyển|wasd|mũi\s*tên/i.test(
      aiNotes || ''
    );
  const canDragOrMove = Boolean(allowDrag) || isRoguelikeMode;

  const moduleRules =
    enabledModules.length > 0
      ? enabledModules
          .map((m, idx) => describeModuleRule(m, idx + 1, elapsedSec, durationSeconds, isRoguelikeMode))
          .join('\n')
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
      ? 'Ngôn ngữ game là Tiếng Trung (chú ý nút 開始遊戲/开始游戏/开战/挑戰/挑战/任務/任务/領取/领取/跳過/跳过/選擇/选择/一鍵裝備; tránh nạp tiền 儲值/充值/首充/購買/购买).'
      : language === 'en'
      ? 'Ngôn ngữ game là Tiếng Anh (Start/Quest/Battle/Claim/Skip/Equip; tránh Purchase/Top-up/Shop buy).'
      : 'Ngôn ngữ game là Tiếng Việt.';

  const dragHint = canDragOrMove
    ? isRoguelikeMode
      ? [
          'ĐIỀU KHIỂN DI CHUYỂN & VÒNG LẶP 1 MÀN ROGUELIKE:',
          '- ĐIỀU KHIỂN JOYSTICK: Thấy joystick ảo tròn / 4 mũi tên (thường ở vùng dưới giữa màn hình, VD x_norm≈500, y_norm≈790) hoặc cần di chuyển:',
          '  + Dùng action="move", đặt "move_dir" ("up"|"down"|"left"|"right"|"up_left"|"up_right"|"down_left"|"down_right"), điền x_norm/y_norm = TÂM joystick (nếu thấy), và "hold_ms" (450..750 khi né đạn; 900..1100 khi đi hết phòng qua EXIT).',
          '  + Hoặc action="drag" với x_norm/y_norm = tâm joystick, to_x_norm/to_y_norm = lệch ~130 đơn vị, hold_ms=550.',
          '- NGUYÊN TẮC SINH TỒN SỐ 1 (GIỮ KHOẢNG CÁCH, CẤM LAO VÀO BOSS/QUÁI):',
          '  + Nhân vật TỰ BẮN TẦM XA — KHÔNG cần chạy lại gần quái/Boss! Đụng thân Boss hoặc quái sẽ tụt máu rất nhanh.',
          '  + Quái & Boss (kể cả Boss Slime tím khổng lồ, quái có thanh máu hoặc đạn bay) luôn ở NỬA TRÊN / GIỮA sân. Khi thấy BẤT KỲ quái, Boss, thanh máu hay đạn bay nào trên màn hình: TUYỆT ĐỐI KHÔNG chọn "up" đâm thẳng lên trên!',
          '  + Luôn giữ nhân vật ở NỬA DƯỚI sân: ưu tiên chạy ngang hoặc lùi chéo xuống ("left", "right", "down_left", "down_right", "down") để né đạn và giữ khoảng cách an toàn. Nếu đang đứng sát Boss hoặc giữa sân -> lập tức chạy "down" / "down_left" / "down_right" lùi xuống dưới!',
          '- KÍCH HOẠT ĐẦU MÀN (CHỈ 1 LẦN): Chỉ nhích chéo nhẹ ("up_left" hoặc "up_right", hold_ms=400) KHI nhân vật vừa mới vào tầng đứng yên trên bục xanh và CHƯA thấy quái/Boss/đạn. Nếu bước trước đã di chuyển rồi thì KHÔNG lặp lại bước này.',
          '- GIAI ĐOẠN 2 (POPUP QUÁI MỚI): Hiện bảng cảnh báo tạm dừng trận (VD ">>> 新怪出现 <<<") -> state="popup", action="click" đóng ngay.',
          '- GIAI ĐOẠN 3 (NHẶT CẦU TÍM / HỘP CỨU TRỢ XANH-VÀNG — KHI KHÔNG CÓ QUÁI/BOSS): Khi đã sạch quái (không còn thanh máu Boss/quái hay đạn bay) mà thấy hộp/rương cứu trợ (hộp màu vàng hoặc xanh, thường có vòng tròn sáng dưới đất hoặc chữ đếm ngược kiểu "00:xx后消失") HOẶC cầu tím phát sáng -> dùng action="move" hướng thẳng về phía hộp cứu trợ / vòng sáng / cầu đó ("up", "up_left", "up_right", "left", "right", "down_left", "down_right", hold_ms=900) để nhân vật tự chạy vào nhặt! (Lưu ý: không nhầm Boss tím hoặc đạn tím là cầu nâng cấp).',
          '- GIAI ĐOẠN 4 (CHỌN 1 TRONG 3 THẺ KỸ NĂNG): Mở bảng 3 thẻ (VD "点击使用星辉石强化一个技能") -> dừng chạy, action="click" chọn 1 thẻ (ưu tiên nhãn "最多玩家选择", tránh bấm "刷新").',
          '- GIAI ĐOẠN 5 (QUA CỬA EXIT): Khi thấy chữ "CONGRATULATIONS" và cửa "EXIT" phát sáng phía trên (sạch quái) -> action="move", move_dir="up" (hold_ms=1100) vào cửa EXIT.',
          '- GIAI ĐOẠN 6 (CHUYỂN TẦNG): Màn đen vòng xoay loading -> state="loading", action="wait".',
        ].join('\n')
      : 'Nếu hướng dẫn/gameplay yêu cầu KÉO THẢ (VD kéo tướng từ A sang B): dùng action="drag", điền x_norm/y_norm (điểm bắt đầu), to_x_norm/to_y_norm (điểm đích), và hold_ms (200 nếu thả ngay, 700 nếu cần giữ).'
    : '';

  const customNoteBlock = aiNotes
    ? `\nĐẶC TÍNH RIÊNG CỦA GAME "${gameName || 'này'}" (ƯU TIÊN TUÂN THỦ):\n${aiNotes}\n`
    : '';
  const learnedBlock = learnedNotes
    ? `\nKINH NGHIỆM AI ĐÃ HỌC TỪ CÁC LẦN CHẠY & NGƯỜI DÙNG DẠY (ÁP DỤNG NGAY):\n${learnedNotes}\n`
    : '';

  const isMuMu = platform === 'mumu';
  const regionHint = isMuMu
    ? 'Toàn bộ màn hình 0..1000 đều là game trên giả lập MuMu (kể cả sát mép trên y_norm 0..70).'
    : `Chỉ thao tác vùng game (${orientation === 'landscape' ? 'y_norm > 60' : 'y_norm > 70'}, bỏ thanh cổng game trên cùng).`;
  const entryLine = isMuMu
    ? '- Vào game: nếu đang ở màn hình tải / Đăng nhập / Chọn Server / Tạo nhân vật -> bấm nút bắt đầu / xác nhận.'
    : `- Trang chủ cổng game: tìm đúng game "${gameName || 'đang chọn'}" và bấm "Chơi ngay" 1 lần. Màn Server/Tạo nhân vật: bấm "Bắt đầu game"/"Tạo nhân vật".`;
  const backHint = isMuMu ? ' (hoặc dùng action="back" nếu kẹt popup không thấy nút X)' : '';
  const actionList = [canDragOrMove ? (isRoguelikeMode ? 'click|move|drag' : 'click|drag') : 'click', ...(isMuMu ? ['back'] : []), 'wait'].join('|');
  const dragSchema = canDragOrMove
    ? ',"to_x_norm":number|null,"to_y_norm":number|null,"move_dir":"up|down|left|right|up_left|up_right|down_left|down_right"|null,"hold_ms":number|null'
    : '';

  return `AI QA KKL Auto chơi game "${gameName || 'Game'}" (${isMuMu ? 'Giả lập MuMu' : 'Web H5'}, ${orientation === 'landscape' ? 'màn ngang 16:9' : 'màn dọc 9:16'}, ${viewport.width}x${viewport.height}, ${Math.round(durationSeconds / 60)}p). ${regionHint} ${langHint}
${dragHint ? `${dragHint}\n` : ''}${customNoteBlock}${learnedBlock}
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

async function tryGeminiSlots({ geminiKeys, modelRef, prompt, base64Jpg = null, maxOutputTokens = 240, errSummary }) {
  if (!geminiKeys.length) return null;
  const now = Date.now();
  const discovered = await getFlashModelCandidates(geminiKeys, modelRef.current);
  const liteModels = [...new Set([...PREFERRED_LITE_MODELS, ...discovered.filter((m) => /lite/i.test(m))])].filter(
    (m) => !retiredModels.has(m)
  );
  const fallbackModels = discovered.filter((m) => !liteModels.includes(m) && !retiredModels.has(m));

  // Giu tran dung Free Tier trong Google AI Studio: Lite <= 12 RPM/slot, Flash thuong <= 4 RPM/slot
  const targetMaxRpm = Number(modelRef.maxRpm);
  const litePerSlotCap =
    geminiKeys.length === 1 && targetMaxRpm > 15
      ? Math.min(25, targetMaxRpm)
      : 12;
  const fallbackPerSlotCap = 4;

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
  const body = {
    contents: [{ parts }],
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
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });

      if (res.ok) {
        recordSlotCall(id, tag);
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

async function tryOpenAiSlots({ openaiKeys, openaiModel, modelRef, prompt, base64Jpg = null, maxOutputTokens = 240, errSummary }) {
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

export async function callVisionJson({ apiKey, modelRef, prompt, base64Jpg = null, maxOutputTokens = 240 }) {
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
        prompt,
        base64Jpg,
        maxOutputTokens,
        errSummary,
      });
      if (!result) {
        result = await tryGeminiSlots({ geminiKeys, modelRef, prompt, base64Jpg, maxOutputTokens, errSummary });
      }
    } else {
      result = await tryGeminiSlots({ geminiKeys, modelRef, prompt, base64Jpg, maxOutputTokens, errSummary });
      if (!result) {
        result = await tryOpenAiSlots({
          openaiKeys,
          openaiModel: modelRef.openaiModel,
          modelRef,
          prompt,
          base64Jpg,
          maxOutputTokens,
          errSummary,
        });
      }
    }
  } else if (strategy === 'auto_fallback') {
    result = await tryGeminiSlots({ geminiKeys, modelRef, prompt, base64Jpg, maxOutputTokens, errSummary });
    if (!result && openaiKeys.length > 0) {
      result = await tryOpenAiSlots({
        openaiKeys,
        openaiModel: modelRef.openaiModel,
        modelRef,
        prompt,
        base64Jpg,
        maxOutputTokens,
        errSummary,
      });
    }
  } else {
    result = await tryGeminiSlots({ geminiKeys, modelRef, prompt, base64Jpg, maxOutputTokens, errSummary });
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
  learnedNotes = '',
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
    learnedNotes,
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

export async function analyzeRunForFeedback({
  apiKey,
  modelRef,
  gameName,
  aiNotes = '',
  learnedNotes = '',
  stopReason = '',
  totalElapsedSec = 0,
  maxLevelSeen = 0,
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
    return `#${l.step} ${l.elapsedSec}s [${l.state}->${l.action}]${coord}: ${String(l.reason || l.error || '').slice(0, 120)}`;
  });

  // Giu toi da ~65 dong tieu bieu (dau + loi/phan van + cuoi) de prompt nhe
  let sampleLines = compactRows;
  if (compactRows.length > 65) {
    const head = compactRows.slice(0, 18);
    const midHighlights = compactRows
      .slice(18, -28)
      .filter((line) => /error|chống lao|kẹt|phân vân|popup|exit|cầu|hộp|tăng|bỏ qua|chờ/i.test(line))
      .slice(0, 20);
    const tail = compactRows.slice(-28);
    sampleLines = [...head, '...(rut gon)...', ...midHighlights, '...(phan cuoi)...', ...tail];
  }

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

  const prompt = `Ban la AI QA Reviewer tu rut kinh nghiem sau 1 phien auto choi game "${gameName || 'Game'}".
Thong tin phien:
- Thoi gian chay: ${totalElapsedSec}s | Ly do dung: ${stopReason} | Level cao nhat: ${maxLevelSeen || 'chua doc duoc'} | Tong buoc: ${logs.length}
- Note goc cua nguoi dung: ${aiNotes || 'Chua co'}
- Kinh nghiem da hoc truoc do: ${learnedNotes || 'Chua co'}
- Cac diem AI phan van:
${uncertainText}
- CAC LAN NGUOI DUNG PHAI CAN THIEP BANG TAY (do bot lam sai/bi ket):
${interventionsText}

Nhat ky thao tac:
${sampleLines.join('\n')}

NHIEM VU:
1. "summary": Tom tat ngan gon 2-3 cau tieng Viet ve phien vua chay (diem lam tot, diem bi ket/lap va cac lan nguoi dung phai can thiep tay neu co).
2. "auto_learned": Toi da 3 quy tac ngan gon, cu the ma AI tu rut ra duoc tu nhat ky tren de lan chay sau khong lap lai sai sot (KHONG lap lai noi dung da co trong Note goc/Kinh nghiem cu; neu khong co bai hoc moi thi de mang rong []).
3. "questions_for_user": Toi da 3 cau hoi cu the bang tieng Viet hoi lai nguoi dung QA ve nhung nut bam, popup, man hinh hoac thao tac tay nguoi dung da can thiep (neu moi thu chay muot khong co gi can hoi thi de []).

Tra ve JSON chuan:
{"summary":"...","auto_learned":["..."],"questions_for_user":[{"id":"q1","context":"Step/tinh huong ngan gon","question":"Cau hoi ro rang cho nguoi dung?"}]}`;

  const res = await callVisionJson({
    apiKey,
    modelRef,
    prompt,
    base64Jpg: null,
    maxOutputTokens: 700,
  });
  const d = res.decision || {};
  return {
    summary: String(d.summary || '').trim(),
    auto_learned: Array.isArray(d.auto_learned)
      ? d.auto_learned.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 3)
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
