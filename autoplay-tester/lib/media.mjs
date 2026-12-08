import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { getGraySize, getVisionSize } from './config.mjs';

let cachedFfmpegPath = null;

export function findFfmpeg() {
  if (cachedFfmpegPath) return cachedFfmpegPath;
  const wingetPath =
    'C:\\Users\\Admin\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg.Shared_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build-shared\\bin\\ffmpeg.exe';
  cachedFfmpegPath = fs.existsSync(wingetPath) ? wingetPath : 'ffmpeg';
  return cachedFfmpegPath;
}

function detectImageCodec(buf) {
  if (buf && buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'png';
  }
  return 'mjpeg';
}

export function prepareFrameForVision(imgBuffer, tmpApiJpgPath, orientation = 'portrait') {
  const vSize = getVisionSize(orientation);
  const gSize = getGraySize(orientation);
  const inCodec = detectImageCodec(imgBuffer);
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
        inCodec,
        '-i',
        'pipe:0',
        '-filter_complex',
        `[0:v]split=2[a][b];[a]scale=${vSize.width}:${vSize.height}[out1];[b]scale=${gSize.width}:${gSize.height},format=gray[out2]`,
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
      { input: imgBuffer }
    );
    const resizedBuf = fs.readFileSync(tmpApiJpgPath);
    return { apiBase64: resizedBuf.toString('base64'), grayBuf };
  } catch {
    return { apiBase64: imgBuffer.toString('base64'), grayBuf: null };
  }
}

export function computeGrayFromBuffer(imgBuffer, orientation = 'portrait') {
  const gSize = getGraySize(orientation);
  const inCodec = detectImageCodec(imgBuffer);
  try {
    return execFileSync(
      findFfmpeg(),
      [
        '-y',
        '-loglevel',
        'error',
        '-f',
        'image2pipe',
        '-vcodec',
        inCodec,
        '-i',
        'pipe:0',
        '-vf',
        `scale=${gSize.width}:${gSize.height},format=gray`,
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { input: imgBuffer }
    );
  } catch {
    return null;
  }
}

export async function captureGrayOnly(page, orientation = 'portrait') {
  try {
    const buf = await page.screenshot({ type: 'jpeg', quality: 50 });
    return computeGrayFromBuffer(buf, orientation);
  } catch {
    return null;
  }
}

export function computeGameAreaMae(prevGray, currGray, orientation = 'portrait', skipTopRows = true) {
  const gSize = getGraySize(orientation);
  const expectedLen = gSize.width * gSize.height;
  if (!prevGray || !currGray || prevGray.length !== expectedLen || currGray.length !== expectedLen) return null;
  let sum = 0;
  const start = skipTopRows ? gSize.skipRows * gSize.width : 0;
  for (let i = start; i < expectedLen; i += 1) {
    sum += Math.abs(currGray[i] - prevGray[i]);
  }
  return sum / (expectedLen - start);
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
