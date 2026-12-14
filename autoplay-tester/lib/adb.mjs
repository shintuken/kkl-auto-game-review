import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';

const MUMU_ADB_CANDIDATES = [
  process.env.ADB_PATH,
  'C:\\Program Files\\Netease\\MuMu\\nx_device\\12.0\\shell\\adb.exe',
  'C:\\Program Files\\Netease\\MuMuPlayer\\nx_device\\12.0\\shell\\adb.exe',
  'C:\\Program Files\\Netease\\MuMu\\nx_main\\adb.exe',
  'C:\\Program Files\\Netease\\MuMuPlayer\\nx_main\\adb.exe',
  'C:\\Program Files\\Netease\\MuMuPlayerGlobal-12.0\\shell\\adb.exe',
  'C:\\Program Files\\Netease\\MuMuPlayer-12.0\\shell\\adb.exe',
].filter(Boolean);

export function findAdbExecutable(customPath = '') {
  if (customPath && fs.existsSync(customPath)) return customPath;
  for (const p of MUMU_ADB_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  return 'adb';
}

export function findScrcpyExecutable() {
  try {
    const out = execFileSync('where.exe', ['scrcpy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    return first && fs.existsSync(first) ? first : null;
  } catch {
    return null;
  }
}

export function runAdb(adbPath, args, timeoutMs = 8000) {
  return execFileSync(adbPath, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function connectMuMuAndListDevices(adbPath) {
  const ports = ['127.0.0.1:16384', '127.0.0.1:7555'];
  for (const addr of ports) {
    try {
      execFileSync(adbPath, ['connect', addr], { timeout: 2500, stdio: 'ignore' });
    } catch {}
  }
  try {
    const out = runAdb(adbPath, ['devices'], 5000);
    const devices = [];
    for (const line of out.split(/\r?\n/)) {
      const m = line.trim().match(/^(\S+)\s+(device|offline|unauthorized)$/);
      if (m) devices.push({ id: m[1], status: m[2] });
    }
    return devices;
  } catch {
    return [];
  }
}

export function listInstalledPackages(adbPath, deviceId) {
  try {
    const args = deviceId ? ['-s', deviceId, 'shell', 'pm', 'list', 'packages', '-3'] : ['shell', 'pm', 'list', 'packages', '-3'];
    const out = runAdb(adbPath, args, 6000);
    return out
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^package:/, ''))
      .filter(Boolean)
      .sort();
  } catch {
    return [];
  }
}

export function launchPackage(adbPath, deviceId, packageName) {
  if (!packageName) return;
  const args = deviceId
    ? ['-s', deviceId, 'shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1']
    : ['shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'];
  execFileSync(adbPath, args, { timeout: 8000, stdio: 'ignore' });
}

export function parsePngDimensions(pngBuf) {
  if (!pngBuf || pngBuf.length < 24) return null;
  if (pngBuf[0] !== 0x89 || pngBuf[1] !== 0x50 || pngBuf[2] !== 0x4e || pngBuf[3] !== 0x47) return null;
  return {
    width: pngBuf.readUInt32BE(16),
    height: pngBuf.readUInt32BE(20),
  };
}

export function captureMuMuScreen(adbPath, deviceId) {
  const args = deviceId ? ['-s', deviceId, 'exec-out', 'screencap', '-p'] : ['exec-out', 'screencap', '-p'];
  const pngBuffer = execFileSync(adbPath, args, { timeout: 8000, maxBuffer: 25 * 1024 * 1024 });
  const dims = parsePngDimensions(pngBuffer);
  return { pngBuffer, dims };
}

export function tapMuMu(adbPath, deviceId, x, y) {
  const args = deviceId
    ? ['-s', deviceId, 'shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))]
    : ['shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))];
  execFileSync(adbPath, args, { timeout: 5000, stdio: 'ignore' });
}

export async function tapBurstMuMu(adbPath, deviceId, x, y, count = 1, intervalMs = 140) {
  if (count <= 1) return tapMuMu(adbPath, deviceId, x, y);
  const safeCount = Math.max(1, Math.min(10, Math.round(count)));
  const safeIntervalMs = Math.max(80, Math.min(500, Math.round(intervalMs)));
  const sec = (safeIntervalMs / 1000).toFixed(2);
  const tap = `input tap ${Math.round(x)} ${Math.round(y)} && echo tapped`;
  const command = Array(safeCount).fill(tap).join(` && sleep ${sec} && `);
  const args = deviceId ? ['-s', deviceId, 'shell', command] : ['shell', command];
  try {
    runAdb(adbPath, args, Math.max(6000, safeCount * (safeIntervalMs + 350) + 3000));
  } catch (error) {
    // Resume after taps acknowledged before the shell failed.
    const completed = String(error.stdout || '').split(/\r?\n/).filter((line) => line === 'tapped').length;
    for (let i = completed; i < safeCount; i += 1) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, safeIntervalMs));
      tapMuMu(adbPath, deviceId, x, y);
    }
  }
}

export function swipeMuMu(adbPath, deviceId, x1, y1, x2, y2, durationMs = 320) {
  const dur = Math.max(80, Math.round(durationMs));
  const args = deviceId
    ? [
        '-s',
        deviceId,
        'shell',
        'input',
        'swipe',
        String(Math.round(x1)),
        String(Math.round(y1)),
        String(Math.round(x2)),
        String(Math.round(y2)),
        String(dur),
      ]
    : [
        'shell',
        'input',
        'swipe',
        String(Math.round(x1)),
        String(Math.round(y1)),
        String(Math.round(x2)),
        String(Math.round(y2)),
        String(dur),
      ];
  execFileSync(adbPath, args, { timeout: Math.max(6000, dur + 4000), stdio: 'ignore' });
}

export function pressBackMuMu(adbPath, deviceId) {
  const args = deviceId ? ['-s', deviceId, 'shell', 'input', 'keyevent', '4'] : ['shell', 'input', 'keyevent', '4'];
  execFileSync(adbPath, args, { timeout: 4000, stdio: 'ignore' });
}

export function sendEnterMuMu(adbPath, deviceId) {
  const args = deviceId ? ['-s', deviceId, 'shell', 'input', 'keyevent', '66'] : ['shell', 'input', 'keyevent', '66'];
  execFileSync(adbPath, args, { timeout: 4000, stdio: 'ignore' });
}

export function clearInputMuMu(adbPath, deviceId, maxChars = 24) {
  const deletes = Array.from({ length: maxChars }, () => '67');
  const keys = ['123', ...deletes]; // KEYCODE_MOVE_END + repeated KEYCODE_DEL
  const args = deviceId
    ? ['-s', deviceId, 'shell', 'input', 'keyevent', ...keys]
    : ['shell', 'input', 'keyevent', ...keys];
  execFileSync(adbPath, args, { timeout: 5000, stdio: 'ignore' });
}

export function typeTextMuMu(adbPath, deviceId, text) {
  const cleaned = String(text || '').replace(/[\r\n\t]+/g, '').trim();
  if (!cleaned) return;
  const androidSafe = `'${cleaned.replace(/'/g, "'\\''").replace(/ /g, '%s')}'`;
  const args = deviceId
    ? ['-s', deviceId, 'shell', 'input', 'text', androidSafe]
    : ['shell', 'input', 'text', androidSafe];
  execFileSync(adbPath, args, { timeout: 5000, stdio: 'ignore' });
}

export function isImeVisibleMuMu(adbPath, deviceId) {
  try {
    const args = deviceId
      ? ['-s', deviceId, 'shell', 'dumpsys', 'input_method']
      : ['shell', 'dumpsys', 'input_method'];
    const out = runAdb(adbPath, args, 4000);
    return /mInputShown=true/i.test(out);
  } catch {
    return false;
  }
}

export class AdbVideoRecorder {
  constructor({ adbPath, deviceId, rawVideoDir, ffmpegPath }) {
    this.adbPath = adbPath;
    this.deviceId = deviceId;
    this.rawVideoDir = rawVideoDir;
    this.ffmpegPath = ffmpegPath;
    this.mode = 'none'; // scrcpy | screenrecord | fallback_frames
    this.scrcpyProc = null;
    this.scrcpyOut = path.join(rawVideoDir, 'scrcpy_rec.mp4');
    this.segmentIndex = 0;
    this.segments = [];
    this.segProc = null;
    this.rotateTimer = null;
    this.stopped = false;
    this.fallbackFramesDir = path.join(rawVideoDir, 'frames');
    this.fallbackFrameCount = 0;
  }

  start() {
    this.stopped = false;
    const scrcpy = findScrcpyExecutable();
    if (scrcpy) {
      try {
        const args = ['--no-window', '--no-audio', `--record=${this.scrcpyOut}`];
        if (this.deviceId) args.unshift('--serial', this.deviceId);
        this.scrcpyProc = spawn(scrcpy, args, { stdio: 'ignore' });
        this.mode = 'scrcpy';
        return this.mode;
      } catch {}
    }

    // Dung adb shell screenrecord xoay vong moi 170 giay (do Android gioi han 180s/file)
    this.mode = 'screenrecord';
    this.startNextSegment();
    return this.mode;
  }

  startNextSegment() {
    if (this.stopped) return;
    const remoteFile = `/sdcard/kkl_rec_${String(this.segmentIndex).padStart(2, '0')}.mp4`;
    this.segmentIndex += 1;
    this.segments.push(remoteFile);

    const args = this.deviceId
      ? ['-s', this.deviceId, 'shell', 'screenrecord', '--time-limit', '170', remoteFile]
      : ['shell', 'screenrecord', '--time-limit', '170', remoteFile];
    this.segProc = spawn(this.adbPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let errTxt = '';
    this.segProc.stderr.on('data', (d) => {
      errTxt += d.toString();
    });
    this.segProc.on('exit', (code) => {
      if (this.stopped) return;
      if (code !== 0 && this.segments.length === 1 && /err|not found|failed|cannot/i.test(errTxt)) {
        this.mode = 'fallback_frames';
        fs.mkdirSync(this.fallbackFramesDir, { recursive: true });
        return;
      }
      if (!this.stopped && this.mode === 'screenrecord') {
        this.startNextSegment();
      }
    });
  }

  recordFallbackFrame(pngOrJpgBuf) {
    if (this.mode !== 'fallback_frames' || !pngOrJpgBuf) return;
    try {
      fs.mkdirSync(this.fallbackFramesDir, { recursive: true });
      const idx = String(this.fallbackFrameCount).padStart(5, '0');
      this.fallbackFrameCount += 1;
      const isPng = pngOrJpgBuf[0] === 0x89 && pngOrJpgBuf[1] === 0x50;
      fs.writeFileSync(path.join(this.fallbackFramesDir, `f_${idx}.${isPng ? 'png' : 'jpg'}`), pngOrJpgBuf);
    } catch {}
  }

  async stopAndFinalize(destMp4) {
    this.stopped = true;
    if (this.mode === 'scrcpy' && this.scrcpyProc) {
      try {
        this.scrcpyProc.kill('SIGINT');
      } catch {}
      await new Promise((r) => setTimeout(r, 1500));
      if (fs.existsSync(this.scrcpyOut) && fs.statSync(this.scrcpyOut).size > 1000) {
        fs.copyFileSync(this.scrcpyOut, destMp4);
        return destMp4;
      }
    }

    if (this.mode === 'screenrecord') {
      try {
        const killArgs = this.deviceId
          ? ['-s', this.deviceId, 'shell', 'pkill', '-2', 'screenrecord']
          : ['shell', 'pkill', '-2', 'screenrecord'];
        execFileSync(this.adbPath, killArgs, { timeout: 3000, stdio: 'ignore' });
      } catch {}
      await new Promise((r) => setTimeout(r, 1500));
      try {
        if (this.segProc && !this.segProc.killed) this.segProc.kill();
      } catch {}

      const localSegs = [];
      for (const remoteFile of this.segments) {
        const localFile = path.join(this.rawVideoDir, path.basename(remoteFile));
        try {
          const pullArgs = this.deviceId ? ['-s', this.deviceId, 'pull', remoteFile, localFile] : ['pull', remoteFile, localFile];
          execFileSync(this.adbPath, pullArgs, { timeout: 25000, stdio: 'ignore' });
          const rmArgs = this.deviceId ? ['-s', this.deviceId, 'shell', 'rm', '-f', remoteFile] : ['shell', 'rm', '-f', remoteFile];
          execFileSync(this.adbPath, rmArgs, { timeout: 4000, stdio: 'ignore' });
          if (fs.existsSync(localFile) && fs.statSync(localFile).size > 1000) {
            localSegs.push(localFile);
          }
        } catch {}
      }

      if (localSegs.length === 1) {
        fs.copyFileSync(localSegs[0], destMp4);
        return destMp4;
      }
      if (localSegs.length > 1) {
        try {
          const listFile = path.join(this.rawVideoDir, 'concat.txt');
          fs.writeFileSync(listFile, localSegs.map((f) => `file '${f.replace(/\\/g, '/')}'`).join('\n'), 'utf8');
          execFileSync(this.ffmpegPath, ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', destMp4], {
            stdio: 'ignore',
          });
          return destMp4;
        } catch {
          return localSegs[0];
        }
      }
    }

    if (this.fallbackFrameCount > 0 && fs.existsSync(this.fallbackFramesDir)) {
      try {
        const firstExt = fs.readdirSync(this.fallbackFramesDir)[0]?.endsWith('.png') ? 'png' : 'jpg';
        execFileSync(
          this.ffmpegPath,
          [
            '-y',
            '-framerate',
            '1',
            '-i',
            path.join(this.fallbackFramesDir, `f_%05d.${firstExt}`),
            '-vf',
            'fps=15,format=yuv420p',
            '-c:v',
            'libx264',
            '-movflags',
            '+faststart',
            destMp4,
          ],
          { stdio: 'ignore' }
        );
        return destMp4;
      } catch {}
    }

    return null;
  }
}
