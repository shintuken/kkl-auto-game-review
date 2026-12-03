# KKL Auto & Game Review Workflow

Bộ công cụ tự động hóa quy trình test tân thủ, quay video gameplay và thẩm định sản phẩm game (`BM-01` / `BM-02`).

## Cấu trúc thư mục
- `01_Checklist_Dau_Vao_Chung.csv` / `.md`: Bảng checklist đầu vào chuẩn theo SLA 12 ngày.
- `02_Khung_Slide_Linh_Hoạt_BM01_BM02.md`: Khung slide linh hoạt cho Quick Review (`BM-01`) và Deep Review (`BM-02`).
- `03_Kien_Truc_Auto_Quay_Lv1.md`: Kiến trúc tổng thể hệ thống auto-play & capture.
- `autoplay-tester/`: Ứng dụng web **KKL Auto** (`http://127.0.0.1:3456`).

---

## Hướng dẫn cài đặt trên máy mới (sau khi tải / `git clone` từ GitHub)

### 1. Phần mềm cần có sẵn trên Windows
1. **Google Chrome** (hoặc Microsoft Edge).
2. **Node.js (LTS v20+ / v22+ / v26+)**: Tải tại https://nodejs.org/
3. **FFmpeg** (dùng để chuyển video `.webm` → `.mp4` và resize ảnh tiết kiệm token):
   Mở PowerShell chạy:
   ```powershell
   winget install Gyan.FFmpeg
   ```
   *(Cài xong mở lại PowerShell mới để nhận lệnh `ffmpeg`).*

### 2. Cài thư viện & tạo file cấu hình `.env`
Mở PowerShell tại thư mục `autoplay-tester`:
```powershell
cd autoplay-tester
.\setup.bat
```
*(Hoặc chạy tay 3 lệnh sau nếu muốn tự thao tác)*:
```powershell
npm.cmd install
.\node_modules\.bin\playwright-core.cmd install ffmpeg
copy .env.example .env
```

### 3. Điền Gemini API Key
Mở file `autoplay-tester\.env` và dán API Key từ [Google AI Studio](https://aistudio.google.com/apikey) vào dòng:
```env
GEMINI_API_KEY=DAN_KEY_CUA_BAN_VAO_DAY
```
> File `.env`, `chrome-test-profile/`, `runs/` và `node_modules/` đã được đưa vào `.gitignore` để **không bao giờ bị đẩy lên GitHub**.

### 4. Khởi chạy KKL Auto
```powershell
node --watch server.mjs
```
Trình duyệt sẽ tự mở giao diện điều khiển tại **`http://127.0.0.1:3456`**.

---

## Đồng bộ 2 chiều (Công ty ↔ Nhà) & Tiếp tục nâng cấp với Antigravity
1. Khi về nhà: mở **Antigravity IDE** → **Open Folder / Set Active Workspace** vào thư mục `game-review-workflow` để tiếp tục chỉnh sửa/nâng cấp code.
2. Trước khi làm việc trên máy khác: chạy `git pull` để kéo bản mới nhất.
3. Sau khi nâng cấp xong:
   ```powershell
   git add .
   git commit -m "Update KKL Auto"
   git push
   ```
