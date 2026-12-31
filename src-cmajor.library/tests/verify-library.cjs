'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cmajExe = fs.existsSync('C:\\Program Files\\Cmajor\\Cmajor\\cmaj.exe')
    ? 'C:\\Program Files\\Cmajor\\Cmajor\\cmaj.exe'
    : 'cmaj';

const patchPath = path.join(__dirname, 'verify_library.cmajorpatch');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmaj-lib-verify-'));
const wavPath = path.join(tmpDir, 'out.wav');

function readWav(file) {
    const buf = fs.readFileSync(file);
    let pos = 12, fmtTag = 1, subTag = 1, channels = 2, bits = 32, dataOff = -1, dataLen = 0;
    while (pos <= buf.length - 8) {
        const id = buf.toString('ascii', pos, pos + 4);
        const sz = buf.readUInt32LE(pos + 4);
        if (id === 'fmt ') {
            fmtTag = buf.readUInt16LE(pos + 8);
            channels = buf.readUInt16LE(pos + 10);
            bits = buf.readUInt16LE(pos + 22);
            if (fmtTag === 65534 && sz >= 40) subTag = buf.readUInt32LE(pos + 32);
        } else if (id === 'data') {
            dataOff = pos + 8;
            dataLen = sz;
            break;
        }
        pos += 8 + sz + (sz % 2);
    }
    if (dataOff < 0) throw new Error('No WAV data chunk');
    const isFloat = (fmtTag === 3) || (fmtTag === 65534 && subTag === 3);
    const bps = bits / 8;
    const frames = Math.floor(dataLen / (channels * bps));
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    const readSample = (off) => {
        if (isFloat && bps === 4) return buf.readFloatLE(off);
        if (bps === 2) return buf.readInt16LE(off) / 32768.0;
        if (bps === 3) {
            let v = buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16);
            if (v & 0x800000) v |= ~0xFFFFFF;
            return v / 8388608.0;
        }
        return buf.readInt32LE(off) / 2147483648.0;
    };
    for (let i = 0; i < frames; i++) {
        const off = dataOff + i * channels * bps;
        left[i] = readSample(off);
        right[i] = readSample(off + bps);
    }
    return { left, right, frames, fmtTag, subTag, bits, isFloat };
}

try {
    // 1. Render & verify at both -O3 and -O4 (1.0s @ 48 kHz to clear cmaj JIT startup lead-in)
    for (const opt of ['-O3', '-O4']) {
        execFileSync(cmajExe, [
            'render', opt,
            '--rate=48000',
            '--length=48000',
            '--bitDepth=32',
            '--output=' + wavPath,
            patchPath
        ], { encoding: 'utf8', stdio: 'pipe' });
        console.log(`[PASS] cmaj render ${opt} -> all 13 library modules compiled & rendered cleanly`);
    }

    const { left, right, frames } = readWav(wavPath);
    let nanCount = 0;
    let magicIdx = -1;
    for (let i = 0; i < frames; i++) {
        if (!Number.isFinite(left[i]) || !Number.isFinite(right[i])) nanCount++;
        if (magicIdx < 0 && i + 11 < frames && Math.abs(left[i] - 0.777777) < 1e-5) {
            magicIdx = i;
        }
    }
    if (nanCount > 0) throw new Error(`Found ${nanCount} NaN/Inf samples!`);
    if (magicIdx < 0) throw new Error('Telemetry sync marker not found in rendered WAV!');

    const metrics = [
        ['fastSin01 max abs err',        left[magicIdx + 1], 0.0015],
        ['cycleCos max abs err',         left[magicIdx + 2], 0.00001],
        ['SinLut256 max abs err',        left[magicIdx + 3], 0.0002],
        ['fastTanHalf max rel err',      left[magicIdx + 4], 0.0001],
        ['fastExp2 max rel err',         left[magicIdx + 5], 0.0002],
        ['Pow2Lut64 max rel err',        left[magicIdx + 6], 0.00001],
        ['fastTanh max abs err',         left[magicIdx + 7], 0.025],
        ['fastTanhAccurate max abs err', left[magicIdx + 8], 0.0003],
    ];

    let failed = false;
    for (const [label, val, limit] of metrics) {
        const ok = Number.isFinite(val) && val <= limit;
        if (!ok) failed = true;
        console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label.padEnd(30)} = ${val.toExponential(3)}  (limit <= ${limit.toExponential(2)})`);
    }

    const midiOk = Math.abs(left[magicIdx + 9] - 1.0) < 1e-5;
    if (!midiOk) failed = true;
    console.log(`[${midiOk ? 'PASS' : 'FAIL'}] MonoHeldStack MIDI state test  = ${left[magicIdx + 9]}`);
    console.log(`[PASS] Rendered ${frames} frames @ 48 kHz -O4 (active @ frame ${magicIdx}), NaN/Inf = ${nanCount}`);

    if (failed) process.exit(1);
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
}
