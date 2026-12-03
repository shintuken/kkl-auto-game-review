@echo off
echo === KKL Auto - Cai dat moi truong ===

where node >nul 2>nul
if errorlevel 1 (
  echo [LOI] Chua cai Node.js. Hay tai va cai tai https://nodejs.org/
  pause
  exit /b 1
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [CANH BAO] Chua tim thay ffmpeg tren PATH. Hay chay: winget install Gyan.FFmpeg
)

echo [1/3] Cai dat thu vien Node.js (playwright-core)...
call npm.cmd install
if errorlevel 1 (
  echo [LOI] npm install that bai.
  pause
  exit /b 1
)

echo [2/3] Cai dat Playwright ffmpeg binary...
call .\node_modules\.bin\playwright-core.cmd install ffmpeg
if errorlevel 1 (
  echo [LOI] Khong cai duoc Playwright ffmpeg.
  pause
  exit /b 1
)

echo [3/3] Kiem tra file .env...
if not exist ".env" (
  copy .env.example .env >nul
  echo [OK] Da tao file .env tu .env.example. Hay mo .env va dan GEMINI_API_KEY cua ban vao!
) else (
  echo [OK] File .env da ton tai, giu nguyen cau hinh.
)

echo.
echo === HOAN TAT! Chay lenh sau de bat KKL Auto: ===
echo     node --watch server.mjs
echo.
pause
