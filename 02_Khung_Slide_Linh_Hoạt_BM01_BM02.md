# Khung Slide Linh Hoạt Chuẩn Hóa Theo Workflow BM-01 & BM-02

Thiết kế này giữ nguyên **xương sống phân tích sắc bén** của deck mẫu 20 slide (*Khởi Đầu Một Hòn Đảo*), nhưng giải quyết 2 bài toán thực tế của bạn:
1. **Khớp với SLA 2 vòng** trong sơ đồ quy trình (không tốn 20 slide cho game rớt ngay Vòng 1).
2. **Không dùng 1 Brand Template cứng nhắc**: Tách biệt **Cấu trúc thông tin cố định (Blueprint)** khỏi **Giao diện động theo từng game (Dynamic Theme)**.

---

## PHẦN 1: CẤU TRÚC 2 TẦNG (MỞ RỘNG MƯỢT TỪ VÒNG 1 SANG VÒNG 2)

### Tầng 1 — BM-01: Quick Review (7–8 Slide | SLA 3 ngày | 7–13 giờ công)
Mục tiêu: Trả lời nhanh cho Người Phê Duyệt & BD có nên đi tiếp vào đàm phán giá và làm PnL không (**Pass / Chờ bổ sung / Dừng**).

| Slide | Tiêu đề chuẩn | Nội dung cốt lõi | Nguồn tự động |
| :---: | :--- | :--- | :--- |
| **1** | **Cover & Quick Verdict** | Tên game, Key Art, Reviewer, Ngày review + **Nhãn đề xuất sơ bộ** (`PASS` / `CẦN BỔ SUNG` / `DỪNG`) + Link Video Lv1 | AI + Ops |
| **2** | **Thông Tin Sản Phẩm** | Bảng thông tin nhanh: Ngày ra mắt, thị trường, số server, APK/Full, thể loại, Artstyle, mô hình IAA/IAP, NSX/NPH | Checklist Mục A, B |
| **3** | **Trải Nghiệm Lv1 & Core Loop** | Sơ đồ Core Loop 4 bước + Luồng combat chính từ video Lv1 + 2–3 ảnh in-game đã chú thích tiếng Việt | AI Auto Quay + Vision |
| **4** | **Monetization Sơ Bộ (IAA/IAP)** | Điểm đặt quảng cáo thưởng (IAA) quan sát được ở Lv1 + các gói IAP đầu game / Thẻ tháng | AI OCR + Vision |
| **5** | **Thị Trường & Đối Thủ VN** | Số liệu tổng quan (Downloads, Revenue, % thị trường) + Kể tên 2–3 game tương đồng tại VN | Sensor Tower + Ops |
| **6** | **Điểm Mạnh / Yếu & Rủi Ro Sơ Bộ** | 3 điểm sáng, 3 điểm cấn + Cảnh báo kiểm duyệt VN (bản đồ, IAA 5s, IP/bản quyền) | Ops + AI Checklist |
| **7** | **Nhận Định Giá Chào & Câu Hỏi Cho BD** | Đánh giá sơ bộ mức LF/MG chào so với chất lượng game + Danh sách câu hỏi cần BD làm rõ với đối tác | Ops + BD |

> **Chú ý SLA**: Nếu Vòng 1 bị **Dừng**, lưu ngay file `BM-01` + lý do -> tiết kiệm 50–60% công sức. Nếu **Pass**, toàn bộ Slide 1–6 của `BM-01` được giữ lại và **nở rộng** thành `BM-02` mà không phải làm lại từ đầu.

---

### Tầng 2 — BM-02: Deep Review (18–20 Slide | SLA 5 ngày | 14–21 giờ công)
Mục tiêu: Phân tích sâu phục vụ duyệt cuối cùng cùng với bảng PnL (`BM-03`) và giá deal mới nhất từ BD.

| Cụm | Slide | Kế thừa / Mở rộng từ mẫu 20 slide | Ghi chú linh hoạt |
| :---: | :---: | :--- | :--- |
| **Mở đầu** | 1–2 | **Cover + Mục lục (4 phần)** + Tóm tắt 1 câu USP nổi bật nhất của game | Tách slide Cover & Mục lục riêng như mẫu |
| **01. Tổng Quan** | 3 | *Section Divider: Tổng Quan* | Dùng hình nhân vật đặc trưng của game |
| | 4–5 | **Thông tin sản phẩm** + **Hồ sơ NSX/NPH** (trích nguồn tài chính/uy tín) | Giữ nguyên cấu trúc bảng + card đối tác |
| | 6–7 | **Core Loop (4 nút)** + **Gameplay Flow (4 bước combat)** + vị trí chèn QC | Tùy thể loại game có thể đổi thành 3–5 nút |
| | 8 | **Tính năng & Hoạt động** (Hoạt động / Phát triển nhân vật / Bonus) | Nhóm lại theo đặc thù RPG, SLG, Casual hay TD |
| | 9 | **Artstyle & Tạo hình** (So sánh UI/2D/Chibi hoặc Skin/Environment) | Nếu game 3D/SLG, thay "2D vs Chibi" bằng "Tướng / Bản đồ / Hiệu ứng skill" |
| **02. Giữ Chân & Thu Phí** | 10 | *Section Divider: Giữ Chân và Thu Phí* | |
| | 11 | **Hệ thống Monetization**: Chia đôi **IAA** (chi tiết điểm đặt + ảnh) & **IAP** (Gói trọng tâm, Shop, Thẻ) | Nếu game thuần IAP (không có IAA), mở rộng sang *Gacha/VIP/Battle Pass* |
| | 12 | **Vận hành / Giữ chân**: **Outgame** (sự kiện, cộng đồng, streamer) & **Ingame** (AFK, BXH, Guild, phúc lợi) | |
| **03. Thị Trường** | 13 | *Section Divider: Đánh Giá Thị Trường* | |
| | 14 | **Thị trường / Hiệu suất**: Số liệu Sensor Tower (Revenue, Downloads, % quốc gia, biểu đồ) | Gắn thẳng link/tổng hợp từ số liệu bạn cung cấp |
| | 15–16 | **So sánh 3 game cùng thể loại tại VN** + **Bảng ma trận 5 tiêu chí** | So trực diện để thấy khoảng trống thị trường |
| **04. Tổng Kết** | 17 | *Section Divider: Tổng Kết* | |
| | 18 | **Ma trận SWOT (4 góc)**: Ưu điểm / Cơ hội / Nhược điểm / Rủi ro (gồm pháp lý VN) | |
| | 19 | **Tóm tắt PnL (liên kết BM-03) & QnA Thương mại** (Giá deal LF/MG mới nhất, IP/Bản quyền) | Nâng cấp từ slide QnA mẫu để khớp bước Duyệt Vòng 2 |
| | 20 | **Kết luận & Action Next Step** (Owner + Deadline cho từng đầu việc) + Thank You | Khớp yêu cầu *"Mỗi việc tiếp theo có Owner + deadline"* trong sơ đồ |

---

## PHẦN 2: CƠ CHẾ DYNAMIC THEME (MỖI GAME 1 STYLE KHÔNG BỊ CỨNG NHẮC)

Vì **mỗi game là 1 file PPTX riêng, không có Brand Template cố định**, hệ thống tạo slide sẽ hoạt động theo công thức:

$$\text{Slide Deck Mới} = \text{Layout Archetypes (Cố định)} + \text{Game Visual Theme (Trích xuất động)}$$

1. **Tự động trích xuất Theme từ Key Art / Icon của game mới**:
   - **Color Palette (4 màu)**:
     - `Background`: Tông nền nhẹ hợp thể loại (VD: Kem/cát cho game Biển đảo/Casual; Nền giấy cổ cho Tiên hiệp/Tam Quốc; Nền tối `#0F172A` cho Sci-fi/Dark Fantasy).
     - `Primary`: Màu tiêu đề, header bảng, khung section.
     - `Accent`: Màu nhấn số liệu, badge `PASS`, nút mũi tên Core Loop.
     - `Text`: Tự tính độ tương phản (đen/trắng/xanh đậm) đảm bảo dễ đọc trên máy chiếu.
   - **Motif trang trí (1 chi tiết nhẹ ở footer/góc)**: Lấy từ bối cảnh game (sóng biển, mây cổ phong, lưới cyber, hoặc khung gỗ RPG).
   - **Typography**: Giữ 1 cặp font tiếng Việt an toàn tuyệt đối (hỗ trợ đầy đủ dấu tiếng Việt trên Windows, PowerPoint và Canva như *Montserrat / Be Vietnam Pro / Inter* cho tiêu đề & nội dung) để không bao giờ lỗi font khi mở đa nền tảng.

2. **Thư viện 7 Archetype Bố Cục Chuẩn (Code hóa bằng Python `python-pptx`)**:
   - AI không tự vẽ tự do gây vỡ layout, mà ánh xạ nội dung từng slide vào **1 trong 7 bố cục đã tính sẵn khoảng cách**:
     1. `Layout_Cover`: Ảnh key art full-bleed + overlay tối nhẹ + Badge tên game + Khối metadata Reviewer/Ngày.
     2. `Layout_Divider`: Card màu chủ đạo bo góc + Tiêu đề lớn bên trái + Ảnh nhân vật tách nền bên phải.
     3. `Layout_Table_2Col`: Bảng thông tin 2 cột + Card tóm tắt/Ghi chú bên cạnh.
     4. `Layout_Flow_4Step`: 4 hộp mũi tên ngang hoặc vòng tròn kèm ảnh screenshot thu nhỏ bên dưới mỗi bước.
     5. `Layout_Split_Compare`: Chia đôi màn hình (trái `IAA` / phải `IAP`, hoặc trái `Outgame` / phải `Ingame`) kèm lưới ảnh UI.
     6. `Layout_Market_Chart`: Cột KPI lớn bên trái + Biểu đồ cột/đường bên phải + Matrix so sánh.
     7. `Layout_SWOT_4Quad`: 4 ô pastel phân biệt rõ (Xanh lá = Ưu, Xanh dương = Cơ hội, Vàng/Cam = Nhược, Đỏ = Rủi ro).
