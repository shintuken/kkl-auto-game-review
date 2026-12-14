import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getGraySize, getVisionSize } from './config.mjs';

let cachedFfmpegPath = null;
let cachedHasFullFfmpeg = null;

function findFileRecursive(dir, filename, maxDepth = 4) {
  if (!dir || maxDepth < 0 || !fs.existsSync(dir)) return null;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isFile() && ent.name.toLowerCase() === filename.toLowerCase()) return full;
      if (ent.isDirectory() && maxDepth > 0) {
        const hit = findFileRecursive(full, filename, maxDepth - 1);
        if (hit) return hit;
      }
    }
  } catch {}
  return null;
}

export function findFfmpeg() {
  if (cachedFfmpegPath) return cachedFfmpegPath;
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    cachedFfmpegPath = process.env.FFMPEG_PATH;
    return cachedFfmpegPath;
  }
  const localAppData = process.env.LOCALAPPDATA || '';
  const wingetPackages = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
  const wingetFfmpeg = findFileRecursive(wingetPackages, 'ffmpeg.exe', 4);
  if (wingetFfmpeg) {
    cachedFfmpegPath = wingetFfmpeg;
    return cachedFfmpegPath;
  }
  if (fs.existsSync('C:\\ffmpeg\\bin\\ffmpeg.exe')) {
    cachedFfmpegPath = 'C:\\ffmpeg\\bin\\ffmpeg.exe';
    return cachedFfmpegPath;
  }
  cachedFfmpegPath = 'ffmpeg';
  return cachedFfmpegPath;
}

function hasFullFfmpeg() {
  if (cachedHasFullFfmpeg !== null) return cachedHasFullFfmpeg;
  try {
    const out = execFileSync(findFfmpeg(), ['-encoders'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
    cachedHasFullFfmpeg = /\bmjpeg\b/i.test(out);
  } catch {
    cachedHasFullFfmpeg = false;
  }
  return cachedHasFullFfmpeg;
}

function runWindowsResizeAndGray(imgBuffer, tmpApiJpgPath, vSize, gSize, point = null) {
  const tmpIn = `${tmpApiJpgPath || path.join(os.tmpdir(), `kkl_in_${process.pid}.img`)}.src`;
  fs.writeFileSync(tmpIn, imgBuffer);
  try {
    const drawMarker = point ? [
      '$pen=New-Object System.Drawing.Pen([System.Drawing.Color]::Red,3);',
      `$g1.DrawRectangle($pen,${point.x - 14},${point.y - 14},28,28);`,
      `$g1.DrawLine($pen,${point.x - 3},${point.y},${point.x + 3},${point.y});`,
      `$g1.DrawLine($pen,${point.x},${point.y - 3},${point.x},${point.y + 3});$pen.Dispose();`,
    ].join('') : '';
    const outPart = tmpApiJpgPath
      ? `$b1=New-Object System.Drawing.Bitmap(${vSize.width},${vSize.height});$g1=[System.Drawing.Graphics]::FromImage($b1);$g1.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::Bilinear;$g1.DrawImage($img,0,0,${vSize.width},${vSize.height});${drawMarker}$enc=[System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders()|Where-Object{$_.MimeType -eq 'image/jpeg'};$ep=New-Object System.Drawing.Imaging.EncoderParameters(1);$ep.Param[0]=New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality,[long]75);$b1.Save('${tmpApiJpgPath.replace(/'/g, "''")}',$enc,$ep);$g1.Dispose();$b1.Dispose();`
      : '';
    const ps = [
      'Add-Type -AssemblyName System.Drawing;',
      `$img=[System.Drawing.Image]::FromFile('${tmpIn.replace(/'/g, "''")}');`,
      'try {',
      outPart,
      `$b2=New-Object System.Drawing.Bitmap(${gSize.width},${gSize.height});$g2=[System.Drawing.Graphics]::FromImage($b2);$g2.DrawImage($img,0,0,${gSize.width},${gSize.height});`,
      `$arr=New-Object byte[](${gSize.width * gSize.height});$i=0;for($y=0;$y -lt ${gSize.height};$y++){for($x=0;$x -lt ${gSize.width};$x++){$c=$b2.GetPixel($x,$y);$arr[$i]=[byte]([Math]::Round(0.299*$c.R+0.587*$c.G+0.114*$c.B));$i++}};`,
      '$g2.Dispose();$b2.Dispose();',
      '[Console]::Out.Write([Convert]::ToBase64String($arr))',
      '} finally { $img.Dispose() }',
    ].join('');
    const b64Gray = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 6000,
    });
    return Buffer.from(b64Gray.trim(), 'base64');
  } finally {
    try {
      if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
    } catch {}
  }
}

function detectImageCodec(buf) {
  if (buf && buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'png';
  }
  return 'mjpeg';
}

export function prepareFrameForVision(imgBuffer, tmpApiJpgPath, orientation = 'portrait', marker = null) {
  const vSize = getVisionSize(orientation);
  const gSize = getGraySize(orientation);
  const inCodec = detectImageCodec(imgBuffer);
  const validNorm = (n) => Number.isFinite(n) && n >= 0 && n <= 1000;
  const point = marker && validNorm(marker.xNorm) && validNorm(marker.yNorm) ? {
    x: Math.min(vSize.width - 1, Math.round(marker.xNorm * vSize.width / 1000)),
    y: Math.min(vSize.height - 1, Math.round(marker.yNorm * vSize.height / 1000)),
  } : null;
  if (hasFullFfmpeg()) {
    for (const draw of point ? [true, false] : [false]) {
      const overlay = draw
        ? `,drawbox=x=${point.x - 14}:y=${point.y - 14}:w=28:h=28:c=red:t=3,drawbox=x=${point.x - 3}:y=${point.y - 3}:w=6:h=6:c=red:t=fill`
        : '';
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
            `[0:v]split=2[a][b];[a]scale=${vSize.width}:${vSize.height}${overlay}[out1];[b]scale=${gSize.width}:${gSize.height},format=gray[out2]`,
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
        return { apiBase64: resizedBuf.toString('base64'), grayBuf, markerDrawn: draw };
      } catch {}
    }
  }
  if (process.platform === 'win32') {
    try {
      const grayBuf = runWindowsResizeAndGray(imgBuffer, tmpApiJpgPath, vSize, gSize, point);
      const resizedBuf = fs.readFileSync(tmpApiJpgPath);
      return { apiBase64: resizedBuf.toString('base64'), grayBuf, markerDrawn: !!point };
    } catch {}
  }
  return { apiBase64: imgBuffer.toString('base64'), grayBuf: null, markerDrawn: false };
}

export function computeGrayFromBuffer(imgBuffer, orientation = 'portrait') {
  const gSize = getGraySize(orientation);
  const inCodec = detectImageCodec(imgBuffer);
  if (hasFullFfmpeg()) {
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
    } catch {}
  }
  if (process.platform === 'win32') {
    try {
      return runWindowsResizeAndGray(imgBuffer, null, null, gSize);
    } catch {}
  }
  return null;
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
