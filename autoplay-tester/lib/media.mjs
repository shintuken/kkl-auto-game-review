import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function findFfmpeg() {
  const wingetPath =
    'C:\\Users\\Admin\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg.Shared_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build-shared\\bin\\ffmpeg.exe';
  if (fs.existsSync(wingetPath)) return wingetPath;
  return 'ffmpeg';
}

export function prepareFrameForVision(jpgBuffer, tmpApiJpgPath) {
  try {
    const grayBuf = execFileSync(
      findFfmpeg(),
      [
        '-y',
        '-loglevel',
        'error',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        '-i',
        'pipe:0',
        '-filter_complex',
        '[0:v]split=2[a][b];[a]scale=504:768[out1];[b]scale=32:48,format=gray[out2]',
        '-map',
        '[out1]',
        '-q:v',
        '5',
        tmpApiJpgPath,
        '-map',
        '[out2]',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { input: jpgBuffer }
    );
    const resizedBuf = fs.readFileSync(tmpApiJpgPath);
    return { apiBase64: resizedBuf.toString('base64'), grayBuf };
  } catch {
    return { apiBase64: jpgBuffer.toString('base64'), grayBuf: null };
  }
}

export async function captureGrayOnly(page) {
  try {
    const buf = await page.screenshot({ type: 'jpeg', quality: 50 });
    return execFileSync(
      findFfmpeg(),
      [
        '-y',
        '-loglevel',
        'error',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        '-i',
        'pipe:0',
        '-vf',
        'scale=32:48,format=gray',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { input: buf }
    );
  } catch {
    return null;
  }
}

export function computeGameAreaMae(prevGray, currGray) {
  if (!prevGray || !currGray || prevGray.length !== 1536 || currGray.length !== 1536) return null;
  let sum = 0;
  const start = 96; // Bo qua 3 dong dau (thanh cong game phia tren)
  for (let i = start; i < 1536; i += 1) {
    sum += Math.abs(currGray[i] - prevGray[i]);
  }
  return sum / (1536 - start);
}

export function convertWebmToMp4(srcWebm, destMp4) {
  if (!srcWebm || !fs.existsSync(srcWebm)) return null;
  try {
    execFileSync(
      findFfmpeg(),
      ['-y', '-i', srcWebm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', destMp4],
      { stdio: 'ignore' }
    );
    return destMp4;
  } catch {
    return srcWebm;
  }
}
