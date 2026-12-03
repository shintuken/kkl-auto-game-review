# Checklist Đầu Vào Thẩm Định Sản Phẩm Game (Gộp Mục 2 & Mục 3)

Checklist này hợp nhất toàn bộ **Dữ liệu Sản phẩm / Thị trường (Mục 2)** và **Thông tin Thương mại / Pháp lý (Mục 3)** theo đúng sơ đồ SLA 12 ngày làm việc (**Vòng 1 `BM-01`** → **Phản hồi BD** → **Vòng 2 `BM-02` + `BM-03`**).

---

## Quy ước cột & Trách nhiệm
- **Bắt buộc V1**: Cần có ở **D0** hoặc trong **D0–D3** để kịp xuất **BM-01 (Quick Review)**.
- **Bổ sung V2**: Có thể bổ sung ở **D4–D8** để hoàn thiện **BM-02 (Deep Review)** và **BM-03 (PnL)**.
- **AI Auto**: Phần hệ thống tự động bóc tách từ quá trình quay Lv1, OCR giao diện game và dữ liệu công khai (bạn chỉ cần duyệt lại).

---

## Bảng Checklist Tổng Hợp

| STT | Nhóm thông tin | Hạng mục cần điền | Vòng áp dụng | Phụ trách chính | Mức độ | Gợi ý điền / Nguồn lấy | Giá trị điền (Input) |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **A** | **ĐẦU VÀO KHỞI TẠO SLA (D0)** | | | | | | |
| 1 | Định danh game | Tên game gốc & Tên dự kiến VN | V1 (BM-01) | BD | Bắt buộc V1 | VD: `開局一座島` / `Khởi Đầu Một Hòn Đảo` | |
| 2 | Link / Build game | Link Store / TapTap / WeChat / APK / IPA | V1 (BM-01) | BD | Bắt buộc V1 | Kèm hướng dẫn cài nếu cần VPN/giả lập | |
| 3 | Tài khoản test | Tài khoản tân thủ Lv1 (hoặc guest/QR) | V1 (BM-01) | BD / Ops | Bắt buộc V1 | Đủ điều kiện bật game vào tới màn hình Lv1 | |
| 4 | Đối tác chào | Tên Nhà sản xuất (Dev) & Nhà phát hành (Pub) | V1 (BM-01) | BD | Bắt buộc V1 | VD: CMGE / SuperNova | |
| 5 | Giá chào ban đầu | LF (License Fee), MG, Rev-share, Thời hạn HĐ | V1 (BM-01) | BD | Bắt buộc V1 | Ghi "Chưa có" nếu đang xin báo giá | |
| 6 | Bản quyền / IP | Tình trạng IP (Gốc / Mua bản quyền / Độc quyền VN) | V1 (BM-01) | BD | Bắt buộc V1 | Quan trọng cho Slide QnA & kiểm duyệt | |
| **B** | **THÔNG TIN SẢN PHẨM & ĐỐI TÁC (Slide 4–5)** | | | | | | |
| 7 | Lịch sử phát hành | Ngày ra mắt & Thị trường đang chạy | V1 (BM-01) | AI Auto / Ops | Bắt buộc V1 | VD: 07/2026 tại TW/HK/MO | |
| 8 | Quy mô vận hành | Số lượng server hiện tại & Dung lượng (APK / Full) | V1 (BM-01) | AI Auto / Ops | Bắt buộc V1 | Kiểm tra trực tiếp trong game lúc đăng nhập | |
| 9 | Phân loại game | Thể loại (Genre / Sub-genre) & Nền tảng | V1 (BM-01) | AI Auto / Ops | Bắt buộc V1 | VD: Roguelike Tower Defense · Android/iOS | |
| 10 | Định hướng hình ảnh | Đề tài (Theme) & Phong cách đồ họa (Artstyle) | V1 (BM-01) | AI Auto / Ops | Bắt buộc V1 | VD: Anime 2D + Chibi, chủ đề biển đảo | |
| 11 | Mô hình thu phí | Hình thức thu phí chính | V1 (BM-01) | AI Auto / Ops | Bắt buộc V1 | IAA / IAP / Hybrid (IAA + IAP) | |
| 12 | Hồ sơ NSX / NPH | Quy mô công ty, sản phẩm tiêu biểu, lịch sử IPO/tài chính | V2 (BM-02) | AI Auto / BD | Bổ sung V2 | Kèm link nguồn uy tín (TapTap, báo tài chính) | |
| **C** | **TRẢI NGHIỆM LV1, CORE LOOP & MONETIZATION (Slide 6–12)** | | | | | | |
| 13 | Video Gameplay Lv1 | Video quay thô từ Lv1 theo Shotlist + Timestamps | V1 (BM-01) | AI Auto Quay | Bắt buộc V1 | 15–25 phút, rõ FTUE, combat, shop, QC | |
| 14 | Core Loop & Gameplay | Mô tả vòng lặp cốt lõi (4 bước) & cơ chế combat | V1 (BM-01) | AI Auto + Ops | Bắt buộc V1 | Bóc tách từ video Lv1 + ảnh chụp màn hình | |
| 15 | Hệ thống tính năng | Hoạt động PVE, PVP, Co-op, Guild, nâng cấp, tính năng phụ | V2 (BM-02) | AI Auto + Ops | Bổ sung V2 | Kết hợp các màn hình mở ở Lv1 và UI khóa theo level | |
| 16 | Điểm đặt IAA | Danh sách vị trí xem quảng cáo thưởng & tần suất | V1 (BM-01) | AI Auto + Ops | Bắt buộc V1 | VD: Hồi sinh, X2 thưởng, quay tướng, reset shop | |
| 17 | Hệ thống IAP | Các gói nạp trọng tâm, Thẻ tháng/Vĩnh viễn, Quỹ, Battle Pass | V1 (BM-01) | AI Auto + Ops | Bắt buộc V1 | Đính kèm ảnh chụp các tab Shop đã OCR/dịch | |
| 18 | Giữ chân (Retention) | Cơ chế Outgame (cộng đồng/offline) & Ingame (AFK, BXH, phúc lợi) | V2 (BM-02) | Ops / AI Auto | Bổ sung V2 | VD: Tặng 3040 lượt quay, AFK chest, Guild | |
| 19 | Nhận định nhanh của Ops | 3 điểm mạnh nhất, 3 điểm yếu/cấn nhất khi chơi Lv1 | V1 (BM-01) | Ops (Reviewer) | Bắt buộc V1 | Ghi chú ngắn 3–5 gạch đầu dòng (hoặc voice note) | |
| **D** | **THỊ TRƯỜNG, ĐỐI THỦ & MKT (Slide 14–16 & BM-03)** | | | | | | |
| 20 | Nguồn & Chu kỳ số liệu | Công cụ đo (Sensor Tower / AppMagic) & Khoảng ngày | V1 (BM-01) | Ops / Bạn cung cấp | Bắt buộc V1 | VD: Sensor Tower (29/07 – 25/11/2026) | |
| 21 | Hiệu suất thị trường | Tổng Downloads, Tổng Revenue & Top % quốc gia | V1 (BM-01) | Bạn cung cấp | Bắt buộc V1 | Đính kèm ảnh chụp biểu đồ Download & Revenue | |
| 22 | Đối thủ tại Việt Nam | Tên 2–3 game cùng thể loại/tệp user tại VN | V1 (BM-01) | Ops + Bạn cung cấp | Bắt buộc V1 | VD: Thú Cưng Bão Đạn, Vận Mệnh Anh Hùng... | |
| 23 | Ma trận so sánh 5 tiêu chí | Gameplay, Đề tài/IP, Đồ họa, Thu phí, Tập khách hàng | V2 (BM-02) | AI Auto + Ops | Bổ sung V2 | AI dựng bảng nháp từ tên 3 đối thủ bạn chọn | |
| 24 | Giả định MKT cho PnL | CPI dự kiến, D1/D7/D30 Retention, ARPU / ARPPU (trong 2 ngày) | V2 (BM-03) | MKT | Bổ sung V2 | Dùng để chạy bảng PnL theo giá chào/giá deal | |
| **E** | **THƯƠNG MẠI, PHÁP LÝ VN & PHÊ DUYỆT (Slide 18–19)** | | | | | | |
| 25 | Rủi ro kiểm duyệt VN | Bản đồ/biển đảo, hình ảnh nhạy cảm, cơ chế QC 5s, Gacha | V1 (BM-01) | AI Auto + Ops | Bắt buộc V1 | Đánh dấu đỏ ngay ở V1 nếu dính lỗi chí mạng | |
| 26 | Rủi ro kỹ thuật / Localization | Font chữ, độ nặng text tiếng Trung, độ ổn định server | V2 (BM-02) | Ops / AI Auto | Bổ sung V2 | Đánh giá chi phí Việt hóa & sửa UI | |
| 27 | Giá deal cập nhật (D5–D9) | Mức LF / MG / Rev-share sau vòng đàm phán song song | V2 (BM-03) | BD | Bổ sung V2 | Cập nhật trước bước tổng hợp Vòng 2 | |
| 28 | Kết luận đề xuất | Kiến nghị: Pass / Có điều kiện / Chờ bổ sung / Dừng + Owner tiếp theo | V1 & V2 | Ops / Phê duyệt | Bắt buộc | Chốt rõ lý do lưu BM-01 hoặc Owner + deadline V2 | |
