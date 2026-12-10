/**
 * 影片規格檢查 — 三平台（FB / IG / Threads）取交集
 *
 * 官方規格（2026-12-10 查證 developers.facebook.com）
 * ------------------------------------------------------------
 *              FB Reel        IG Reel         Threads VIDEO
 *  長度        3–90 秒        3 秒–15 分鐘     最長 300 秒
 *  大小        官方未列        ≤300 MB          ≤1 GB
 *  解析度      建議 1080x1920  寬 ≤1920         寬 ≤1920
 *  長寬比      9:16           0.01:1–10:1      0.01:1–10:1
 *  影格率      24–60 fps      23–60 fps        23–60 fps
 *  編碼        H.264/H.265    H.264/HEVC       H.264/HEVC
 *  音訊        AAC LC 48kHz   AAC 48kHz        AAC 48kHz
 *  容器        .mp4           MOV/MP4          MOV/MP4
 *
 * 取交集後的安全發布規格（用這個就三平台都能發）：
 *   1080x1920、9:16、24–60fps、H.264+AAC 48kHz、≤300MB、3–90 秒
 *
 * 為什麼要用 ffprobe
 * -----------------
 * 只看副檔名與檔案大小會漏掉：編碼不符（VP9/AV1 某些平台不吃）、
 * 音軌取樣率不符、VFR 可變影格率、非 progressive scan。
 * 這些 Meta 端會直接拒收或轉碼失敗。
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';

const execFileAsync = promisify(execFile);

// ─────────────────────────────────────────────────────────────
// 規格常數
// ─────────────────────────────────────────────────────────────

export const SAFE_VIDEO = {
  width: 1080,
  height: 1920,
  aspectRatio: 9 / 16,
  minFps: 24,
  maxFps: 60,
  maxBytes: 300 * 1024 * 1024, // 300 MB（IG Reel 最嚴）
  minSeconds: 3,
  maxSeconds: 90, // FB Reel 上限
  videoCodecs: ['h264', 'hevc'] as const,
  audioCodecs: ['aac'] as const,
  container: 'mp4',
} as const;

/** 各平台自己的硬上限（供錯誤訊息顯示，不影響交集判定） */
export const PLATFORM_LIMITS = {
  facebook: { maxSeconds: 90, maxBytes: null as number | null },
  instagram: { maxSeconds: 15 * 60, maxBytes: 300 * 1024 * 1024 },
  threads: { maxSeconds: 300, maxBytes: 1024 * 1024 * 1024 },
} as const;

export type PublishPlatform = keyof typeof PLATFORM_LIMITS;

// ─────────────────────────────────────────────────────────────
// ffprobe
// ─────────────────────────────────────────────────────────────

export interface VideoProbe {
  ok: boolean;
  path: string;
  bytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  audioSampleRate: number | null;
  container: string | null;
  /** 所有違規項目（空陣列 = 全部通過） */
  issues: string[];
  /** 致命問題（無法發布）vs 警告（Meta 可能自動轉碼） */
  fatal: string[];
}

/** 從 ffprobe 的 r_frame_rate "30000/1001" 算出 fps。 */
export function parseFrameRate(rate: string | undefined): number | null {
  if (!rate) return null;
  const [num, den] = rate.split('/').map(Number);
  if (!den) return num || null;
  if (!num) return null;
  const fps = num / den;
  return Number.isFinite(fps) ? Math.round(fps * 1000) / 1000 : null;
}

/**
 * 解析 ffprobe -show_streams -show_format 的 JSON。
 * 拆成純函式是為了測試可以餵假資料，不必真的跑 ffprobe。
 */
export function analyzeProbe(
  probe: { streams?: any[]; format?: any },
  fileBytes: number,
  path = ''
): Omit<VideoProbe, 'ok' | 'path' | 'bytes'> {
  const streams = probe.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');

  const duration = Number(probe.format?.duration ?? v?.duration ?? 0) || null;
  const width = v?.width ?? null;
  const height = v?.height ?? null;
  const fps = parseFrameRate(v?.avg_frame_rate ?? v?.r_frame_rate);
  const videoCodec = v?.codec_name ? String(v.codec_name).toLowerCase() : null;
  const audioCodec = a?.codec_name ? String(a.codec_name).toLowerCase() : null;
  const audioSampleRate = a?.sample_rate ? Number(a.sample_rate) : null;
  const container = probe.format?.format_name
    ? String(probe.format.format_name).split(',')[0].toLowerCase()
    : null;

  const issues: string[] = [];
  const fatal: string[] = [];

  // ── 檔案大小（IG 最嚴 300MB）──
  if (fileBytes > SAFE_VIDEO.maxBytes) {
    const mb = (fileBytes / 1024 / 1024).toFixed(1);
    issues.push(`檔案 ${mb}MB 超過 300MB 上限（IG Reel 限制）`);
    fatal.push('檔案過大');
  }

  // ── 長度 ──
  if (duration != null) {
    if (duration < SAFE_VIDEO.minSeconds) {
      issues.push(`長度 ${duration.toFixed(1)} 秒，短於 3 秒下限`);
      fatal.push('影片過短');
    }
    if (duration > SAFE_VIDEO.maxSeconds) {
      issues.push(`長度 ${duration.toFixed(1)} 秒，超過 90 秒上限（FB Reel 限制）`);
      fatal.push('影片過長');
    }
  }

  // ── 解析度 ──
  if (width && height) {
    if (width > 1920) {
      issues.push(`寬度 ${width} 超過 1920 上限`);
      fatal.push('解析度過寬');
    }
    if (width < 540 || height < 960) {
      issues.push(`解析度 ${width}x${height} 低於最低 540x960`);
      fatal.push('解析度過低');
    }
  }

  // ── 長寬比（容許 16:9 ~ 9:16，理想 9:16）──
  if (width && height) {
    const ratio = width / height;
    const target = SAFE_VIDEO.aspectRatio;
    const tol = 0.06; // 9:16 = 0.5625，容許 ±0.06 ≈ 10.5%
    if (Math.abs(ratio - target) > tol) {
      const ideal = target.toFixed(4);
      issues.push(
        `長寬比 ${ratio.toFixed(4)} 非 9:16（${ideal}），偏離 ${(
          (Math.abs(ratio - target) / target) *
          100
        ).toFixed(1)}%`
      );
      // 比例偏離通常不致命，Meta 會裁切
    }
  }

  // ── 影格率 ──
  if (fps != null) {
    if (fps < SAFE_VIDEO.minFps || fps > SAFE_VIDEO.maxFps) {
      issues.push(`影格率 ${fps} fps 超出 ${SAFE_VIDEO.minFps}-${SAFE_VIDEO.maxFps} 範圍`);
      fatal.push('影格率不符');
    }
  }

  // ── 編碼 ──
  if (videoCodec && !SAFE_VIDEO.videoCodecs.includes(videoCodec as any)) {
    issues.push(`視訊編碼 ${videoCodec} 不支援（需 h264 或 hevc）`);
    fatal.push('視訊編碼不符');
  }
  if (!videoCodec) {
    issues.push('找不到視訊軌道');
    fatal.push('沒有視訊軌道');
  }

  // ── 音訊 ──
  if (!audioCodec) {
    issues.push('找不到音訊軌道（Reel 建議有音訊）');
    // 不致命
  } else if (!SAFE_VIDEO.audioCodecs.includes(audioCodec as any)) {
    issues.push(`音訊編碼 ${audioCodec} 不支援（需 aac）`);
    fatal.push('音訊編碼不符');
  } else if (audioSampleRate && audioSampleRate !== 48000) {
    issues.push(`音訊取樣率 ${audioSampleRate}Hz，需 48000Hz`);
    // 不致命，Meta 會轉碼
  }

  // ── 容器 ──
  if (container && !['mp4', 'mov', 'm4v'].includes(container)) {
    issues.push(`容器格式 ${container} 建議改用 mp4`);
    // 不致命
  }

  return {
    durationSeconds: duration,
    width,
    height,
    fps,
    videoCodec,
    audioCodec,
    audioSampleRate,
    container,
    issues,
    fatal,
  };
}

/** 對實際檔案跑 ffprobe。ffprobe 不存在或檔案不可讀時回 fatal。 */
export async function probeVideo(path: string): Promise<VideoProbe> {
  let bytes = 0;
  try {
    const st = await fs.stat(path);
    bytes = st.size;
  } catch {
    return {
      ok: false,
      path,
      bytes: 0,
      durationSeconds: null,
      width: null,
      height: null,
      fps: null,
      videoCodec: null,
      audioCodec: null,
      audioSampleRate: null,
      container: null,
      issues: ['檔案不存在或無法讀取'],
      fatal: ['檔案不存在或無法讀取'],
    };
  }

  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-print_format', 'json',
        '-show_streams',
        '-show_format',
        path,
      ],
      { maxBuffer: 10 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout);
    const result = analyzeProbe(parsed, bytes, path);
    return { ok: result.fatal.length === 0, path, bytes, ...result };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      path,
      bytes,
      durationSeconds: null,
      width: null,
      height: null,
      fps: null,
      videoCodec: null,
      audioCodec: null,
      audioSampleRate: null,
      container: null,
      issues: [`ffprobe 執行失敗：${msg.slice(0, 200)}`],
      fatal: ['無法解析影片規格'],
    };
  }
}

/**
 * 檢查影片是否符合「指定平台」的規格。
 *
 * publishAll 用 SAFE_VIDEO 交集；單平台用該平台自己的上限。
 */
export function checkForPlatform(
  probe: VideoProbe,
  platform: PublishPlatform
): { ok: boolean; issues: string[]; fatal: string[] } {
  const lim = PLATFORM_LIMITS[platform];
  const issues: string[] = [];
  const fatal: string[] = [];

  if (probe.fatal.length) {
    // 已經有跨平台的致命問題 → 直接繼承
    issues.push(...probe.issues);
    fatal.push(...probe.fatal);
  }
  if (lim.maxSeconds != null && probe.durationSeconds != null && probe.durationSeconds > lim.maxSeconds) {
    issues.push(`長度超過 ${platform} 上限 ${lim.maxSeconds} 秒`);
    fatal.push('影片過長');
  }
  if (lim.maxBytes != null && probe.bytes > lim.maxBytes) {
    issues.push(`檔案超過 ${platform} 上限 ${Math.round(lim.maxBytes / 1024 / 1024)}MB`);
    fatal.push('檔案過大');
  }
  return { ok: fatal.length === 0, issues, fatal };
}
