# Kiến Trúc Tự Động Chơi & Quay Gameplay Tân Thủ Từ Lv1

## 1. Giới hạn thực tế & Khả thi (Đánh giá thẳng thắn)
- **Tôi (trong khung chat này)** không thể tự điều khiển màn hình máy tính hay giả lập của bạn từ xa.
- **Cách làm thực tế**: Chạy một **Agent Python cục bộ trên máy Windows của bạn** (nơi bạn đã mở sẵn game từ Lv1 trên giả lập Android như LDPlayer/BlueStacks/MuMu hoặc cửa sổ PC/WeChat Mini Program). Agent này dùng **Gemini Vision API** để nhìn màn hình, hiểu tiếng Trung/Nhật/Hàn, điều khiển chuột/ADB bấm chơi qua tân thủ, và dùng **FFmpeg / OBS** để quay + cắt ảnh tự động.

### Mức độ hiệu quả theo dòng game
| Dòng game | Độ khả thi Auto Lv1 | Giải pháp |
| :--- | :---: | :--- |
| **Idle / Tower Defense / Card RPG / SLG / Turn-based** (như *Khởi Đầu Một Hòn Đảo*) | **Cao (80–90%)** | AI Vision đọc nút bấm, hướng dẫn bàn tay chỉ dẫn, chọn kỹ năng roguelike, mở shop, nâng cấp tướng |
| **MMORPG / ARPG có nút Auto-Quest** | **Khá (70%)** | AI bấm theo ô nhiệm vụ chính (góc trái) + bật Auto-Combat + xử lý popup nâng cấp/thưởng |
| **Action / MOBA / Bắn súng / Nhịp điệu cần điều khiển tay liên tục** | **Thấp (20–40%)** | Độ trễ AI Vision (1–3 giây/bước) không đủ phản xạ real-time -> **Cần người quay đoạn combat**, AI chỉ auto phần đi menu/shop |
| **Dính CAPTCHA / QR WeChat / Xác minh SMS / Anti-cheat chặn ADB** | **Dừng chờ người** | Agent tự tạm dừng, gửi thông báo để bạn thao tác tay bước xác minh rồi chạy tiếp |

---

## 2. Luồng Chạy Tự Động (Local Auto-Play & Capture Pipeline)

1. **Bước 0 — Bạn chuẩn bị (30 giây)**:
   - Mở game tới màn hình đăng nhập/Lv1 trên giả lập (cố định kích thước cửa sổ) hoặc kết nối `ADB`.
   - Chạy lệnh khởi động Agent kèm **Shotlist** và **Thời lượng mục tiêu** (VD: 15–20 phút).

2. **Bước 1 — Khởi động quay sạch (OBS / FFmpeg + scrcpy)**:
   - Tự động quay ở `1080p 60fps` (đúng chuẩn kỹ thuật bạn đặt ra), tách riêng file video thô và log hành động kèm timestamp (`00:01:12 - Vao tran dau`, `00:05:40 - Mo Shop IAP`).

3. **Bước 2 — Vòng lặp AI Vision Điều Khiển Tân Thủ (mỗi 1.5 – 2.5 giây)**:
   - Chụp nhanh frame màn hình hiện tại (trong RAM, chưa lưu rác).
   - Gửi ảnh + trạng thái Shotlist cho Gemini Vision:
     - *Ưu tiên 1 (Tutorial)*: Thấy mũi tên/bàn tay chỉ dẫn hoặc nút sáng nổi bật -> Click đúng tọa độ đó để đi qua FTUE nhanh nhất.
     - *Ưu tiên 2 (Combat / Chọn nâng cấp)*: Chọn skill/tướng, bật tốc độ `X2` hoặc `Auto` nếu game mở khóa.
     - *Ưu tiên 3 (Săn Shotlist)*: Khi thoát màn hình hướng dẫn bắt buộc, AI chủ động bấm vào **Shop (IAP)**, **Gacha/Chiêu mộ**, **Túi/Nhân vật**, **Nút Xem QC (IAA)** (chỉ mở popup/xem quy tắc QC, tránh kẹt vô tận ở ad 30s), **Sự kiện tân thủ**.
   - Phát hiện kẹt màn hình (3 lần liên tiếp ảnh không đổi) -> Thử bấm `Back` / vùng trống bỏ qua hội thoại, hoặc tạm dừng báo bạn.

4. **Bước 3 — Hậu kỳ & Xuất Tài Nguyên Tự Động**:
   - **Video Gameplay**: Cắt bỏ đoạn loading treo/màn hình kẹt, tự gắn **YouTube Chapters** từ log timestamp -> Sẵn sàng up Unlisted.
   - **Bộ Ảnh Sạch cho Slide**: Tự động lưu ảnh nét (PNG 1080p) cho từng mục trong Shotlist + chạy OCR dịch tiếng Trung sang tiếng Việt để điền vào `BM-01` / `BM-02`.
