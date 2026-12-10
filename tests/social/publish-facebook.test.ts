/**
 * publish-facebook 測試
 *
 * 全部用 mock fetch，絕對不會真的呼叫 Meta API。
 * token 從 env 讀（測試環境沒有就產生假值），程式碼裡不寫死任何真實 token。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  publishFacebookReel,
  assertReelSpec,
  truncateCaption,
  buildUploadUrl,
  MAX_CAPTION_LENGTH,
  type FacebookPublishInput,
} from '@/lib/social/publish-facebook';
import type { VideoProbe } from '@/lib/social/video-spec';

// ─────────────────────────────────────────────────────────────
// 測試用假值
// ─────────────────────────────────────────────────────────────

const PAGE_ID = '104563131486817';
const PAGE_TOKEN =
  process.env.META_PAGE_TOKEN || 'EAA_FAKE_TOKEN_FOR_UNIT_TEST_0123456789abcdef';
const VIDEO_ID = '999888777';
const UPLOAD_URL = `https://rupload.facebook.com/video-upload/${VIDEO_ID}`;

type FetchCall = { url: string; init: RequestInit | undefined };

let calls: FetchCall[] = [];
const originalFetch = global.fetch;

/** 依 URL / body 判斷是哪一段 API，回應可控 */
function makeFetch(
  handler: (url: string, init: RequestInit | undefined, n: number) => {
    status?: number;
    body?: unknown;
  }
) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const n = calls.filter((c) => c.url === url).length;
    const out = handler(url, init, n);
    const status = out.status ?? 200;
    const payload =
      typeof out.body === 'string' ? out.body : JSON.stringify(out.body ?? {});
    return new Response(payload, {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

function isStart(url: string, init: RequestInit | undefined): boolean {
  if (!url.includes('/video_reels')) return false;
  try {
    const b = JSON.parse(String(init?.body ?? '{}'));
    return b.upload_phase === 'start';
  } catch {
    return false;
  }
}

function isFinish(url: string, init: RequestInit | undefined): boolean {
  if (!url.includes('/video_reels')) return false;
  try {
    const b = JSON.parse(String(init?.body ?? '{}'));
    return b.upload_phase === 'finish';
  } catch {
    return false;
  }
}

function isUpload(url: string): boolean {
  return url.includes('rupload.facebook.com');
}

/** 成功三段式的預設 handler */
const happyHandler = (url: string, init: RequestInit | undefined) => {
  if (isStart(url, init)) {
    return { body: { video_id: VIDEO_ID, upload_url: UPLOAD_URL } };
  }
  if (isUpload(url)) return { body: { success: true } };
  if (isFinish(url, init)) {
    return { body: { video_id: VIDEO_ID, id: VIDEO_ID, permalink_url: 'https://fb.com/reel/999' } };
  }
  return { body: {} };
};

function baseInput(over: Partial<FacebookPublishInput> = {}): FacebookPublishInput {
  return {
    pageId: PAGE_ID,
    pageToken: PAGE_TOKEN,
    caption: '甘田港式奶茶新配方，一次煮三杯量，歡迎試用。',
    ...over,
  };
}

// ─────────────────────────────────────────────────────────────
// 測試
// ─────────────────────────────────────────────────────────────

describe('publishFacebookReel', () => {
  let tmpDir: string;
  let videoPath: string;

  beforeEach(async () => {
    calls = [];
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gf-reel-'));
    videoPath = path.join(tmpDir, 'reel.mp4');
    await fs.writeFile(videoPath, Buffer.from('fake-mp4-bytes-0123456789'));
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // 1. 正常三段式成功
  it('三段式成功：ok=true、contentId 有值、stages 三段', async () => {
    global.fetch = makeFetch(happyHandler);
    const res = await publishFacebookReel(baseInput({ filePath: videoPath }));

    expect(res.ok).toBe(true);
    expect(res.error).toBeNull();
    expect(res.contentId).toBe(VIDEO_ID);
    expect(res.permalink).toBe('https://fb.com/reel/999');
    expect(res.retryable).toBe(false);
    expect(res.stages.map((s) => s.step)).toEqual(['start', 'upload', 'finish']);
    expect(res.stages.every((s) => s.ok)).toBe(true);
  });

  // 2. start 回 code=10（無權限）
  it('start 權限不足（code=10）：ok=false、retryable=false、訊息含 permission', async () => {
    global.fetch = makeFetch((url, init) => {
      if (isStart(url, init)) {
        return {
          status: 400,
          body: {
            error: {
              message: 'Application does not have permission for this action',
              code: 10,
              type: 'OAuthException',
            },
          },
        };
      }
      return happyHandler(url, init);
    });

    const res = await publishFacebookReel(baseInput({ filePath: videoPath }));
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(false);
    expect(res.kind).toBe('permission');
    expect(res.error?.toLowerCase()).toContain('permission');
    expect(res.stages[0].step).toBe('start');
    expect(res.stages[0].ok).toBe(false);
  });

  // 3. start 回 code=190（token 失效）
  it('start token 失效（code=190）：retryable=false、kind=auth', async () => {
    global.fetch = makeFetch((url, init) => {
      if (isStart(url, init)) {
        return {
          status: 401,
          body: {
            error: {
              message: 'Invalid OAuth access token.',
              code: 190,
              type: 'OAuthException',
            },
          },
        };
      }
      return happyHandler(url, init);
    });

    const res = await publishFacebookReel(baseInput({ filePath: videoPath }));
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(false);
    expect(res.kind).toBe('auth');
    expect(res.error).toContain('code=190');
  });

  // 4. start 回 code=4（限流）
  it('start 限流（code=4）：retryable=true', async () => {
    global.fetch = makeFetch((url, init) => {
      if (isStart(url, init)) {
        return {
          status: 400,
          body: {
            error: {
              message: 'Application request limit reached',
              code: 4,
              type: 'OAuthException',
            },
          },
        };
      }
      return happyHandler(url, init);
    });

    const res = await publishFacebookReel(baseInput({ filePath: videoPath }));
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(true);
    expect(res.kind).toBe('rate_limit');
  });

  // 5. upload 階段失敗
  it('upload 失敗：stages 顯示 upload 失敗、後續階段不執行', async () => {
    global.fetch = makeFetch((url, init) => {
      if (isUpload(url)) {
        return {
          status: 400,
          body: {
            error: {
              message: 'Invalid video file',
              code: 100,
              type: 'OAuthException',
            },
          },
        };
      }
      return happyHandler(url, init);
    });

    const res = await publishFacebookReel(baseInput({ filePath: videoPath }));
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(false);
    const uploadStage = res.stages.find((s) => s.step === 'upload');
    expect(uploadStage?.ok).toBe(false);
    expect(uploadStage?.detail).toContain('Invalid video file');
    expect(res.stages.some((s) => s.step === 'finish')).toBe(false);
  });

  // 6. finish 階段失敗
  it('finish 失敗：stages 顯示 finish 失敗', async () => {
    global.fetch = makeFetch((url, init) => {
      if (isFinish(url, init)) {
        return {
          status: 400,
          body: {
            error: {
              message: 'Unsupported get request.',
              code: 100,
              type: 'GraphMethodException',
            },
          },
        };
      }
      return happyHandler(url, init);
    });

    const res = await publishFacebookReel(baseInput({ filePath: videoPath }));
    expect(res.ok).toBe(false);
    const finishStage = res.stages.find((s) => s.step === 'finish');
    expect(finishStage?.ok).toBe(false);
    expect(res.stages.filter((s) => s.ok)).toHaveLength(2);
  });

  // 7. 檔案不存在
  it('filePath 不存在：明確錯誤、retryable=false、且完全不呼叫 API', async () => {
    global.fetch = makeFetch(happyHandler);
    const res = await publishFacebookReel(
      baseInput({ filePath: path.join(tmpDir, 'nope.mp4') })
    );
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(false);
    expect(res.error).toContain('找不到影片檔案');
    expect(calls).toHaveLength(0);
  });

  // 8. caption 超過 2200 字元
  it('caption 超過 2200 字元：截斷到上限並補省略號，不報錯', async () => {
    global.fetch = makeFetch(happyHandler);
    const long = '茶'.repeat(3000);
    const res = await publishFacebookReel(baseInput({ filePath: videoPath, caption: long }));
    expect(res.ok).toBe(true);

    const finishCall = calls.find((c) => isFinish(c.url, c.init));
    const body = JSON.parse(String(finishCall?.init?.body ?? '{}'));
    expect(body.description.length).toBe(MAX_CAPTION_LENGTH);
    expect(body.description.endsWith('…')).toBe(true);
  });

  // 9. scheduledPublishTime → SCHEDULED
  it('給 scheduledPublishTime：finish 帶 video_state=SCHEDULED 與 scheduled_publish_time', async () => {
    global.fetch = makeFetch(happyHandler);
    const ts = 1790000000;
    const res = await publishFacebookReel(
      baseInput({ filePath: videoPath, scheduledPublishTime: ts })
    );
    expect(res.ok).toBe(true);

    const finishCall = calls.find((c) => isFinish(c.url, c.init));
    const body = JSON.parse(String(finishCall?.init?.body ?? '{}'));
    expect(body.video_state).toBe('SCHEDULED');
    expect(body.scheduled_publish_time).toBe(ts);
    expect(finishCall?.url).toContain('video_state=SCHEDULED');
  });

  // 10. fileUrl → 用 file_url header，不讀檔
  it('給 fileUrl：upload 用 file_url header 而非讀檔', async () => {
    global.fetch = makeFetch(happyHandler);
    const res = await publishFacebookReel(
      baseInput({ fileUrl: 'https://cdn.example.com/reel.mp4' })
    );
    expect(res.ok).toBe(true);

    const uploadCall = calls.find((c) => isUpload(c.url));
    const headers = (uploadCall?.init?.headers ?? {}) as Record<string, string>;
    expect(headers['file_url']).toBe('https://cdn.example.com/reel.mp4');
    expect(headers['file_size']).toBeUndefined();
    expect(uploadCall?.init?.body).toBeUndefined();
  });

  // 11. token 出現在錯誤訊息時被 scrub
  it('API 回應含 token 時，錯誤訊息會把 token 洗掉', async () => {
    global.fetch = makeFetch((url, init) => {
      if (isStart(url, init)) {
        return {
          status: 400,
          body: {
            error: {
              message: `bad token ${PAGE_TOKEN} rejected`,
              code: 190,
              type: 'OAuthException',
            },
          },
        };
      }
      return happyHandler(url, init);
    });

    const res = await publishFacebookReel(baseInput({ filePath: videoPath }));
    expect(res.ok).toBe(false);
    expect(res.error).not.toContain(PAGE_TOKEN);
    expect(res.error).toContain('[REDACTED]');
  });

  // 12. 只對 retryable 錯誤重試
  it('重試只針對 retryable 錯誤：連續兩次 code=4 後成功', async () => {
    let startAttempts = 0;
    global.fetch = makeFetch((url, init) => {
      if (isStart(url, init)) {
        startAttempts++;
        if (startAttempts <= 2) {
          return {
            status: 400,
            body: {
              error: {
                message: 'Application request limit reached',
                code: 4,
                type: 'OAuthException',
              },
            },
          };
        }
      }
      return happyHandler(url, init);
    });

    const res = await publishFacebookReel(baseInput({ filePath: videoPath }));
    expect(res.ok).toBe(true);
    expect(startAttempts).toBe(3);
    expect(res.contentId).toBe(VIDEO_ID);
  });

  it('非 retryable 錯誤不重試（code=10 只呼叫一次）', async () => {
    let startAttempts = 0;
    global.fetch = makeFetch((url, init) => {
      if (isStart(url, init)) {
        startAttempts++;
        return {
          status: 400,
          body: {
            error: {
              message: 'no permission',
              code: 10,
              type: 'OAuthException',
            },
          },
        };
      }
      return happyHandler(url, init);
    });

    const res = await publishFacebookReel(baseInput({ filePath: videoPath }));
    expect(res.ok).toBe(false);
    expect(startAttempts).toBe(1);
  });

  // 13. 兩者都沒給
  it('未提供 filePath 與 fileUrl：明確錯誤、不呼叫 API', async () => {
    global.fetch = makeFetch(happyHandler);
    const res = await publishFacebookReel(baseInput());
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(false);
    expect(res.error).toContain('未提供影片來源');
    expect(calls).toHaveLength(0);
  });

  // 14. isAiGenerated / title 帶進 finish
  it('title 與 is_ai_generated 會帶進 finish 參數', async () => {
    global.fetch = makeFetch(happyHandler);
    const res = await publishFacebookReel(
      baseInput({ filePath: videoPath, title: '港式奶茶', isAiGenerated: true })
    );
    expect(res.ok).toBe(true);
    const finishCall = calls.find((c) => isFinish(c.url, c.init));
    const body = JSON.parse(String(finishCall?.init?.body ?? '{}'));
    expect(body.title).toBe('港式奶茶');
    expect(body.is_ai_generated).toBe(true);
    expect(body.video_state).toBe('PUBLISHED');
  });

  // 15. 上傳端點網址組法
  it('upload 網址帶版號且不重複 video id', async () => {
    global.fetch = makeFetch(happyHandler);
    await publishFacebookReel(baseInput({ filePath: videoPath }));
    const uploadCall = calls.find((c) => isUpload(c.url));
    expect(uploadCall?.url).toBe(
      `https://rupload.facebook.com/video-upload/v27.0/${VIDEO_ID}`
    );
  });
});

// ─────────────────────────────────────────────────────────────
// helper 測試
// ─────────────────────────────────────────────────────────────

describe('truncateCaption', () => {
  it('不超過上限時原樣返回', () => {
    expect(truncateCaption('短文')).toBe('短文');
  });
  it('超過上限時截斷到 2200 並加省略號', () => {
    const out = truncateCaption('a'.repeat(5000));
    expect(out.length).toBe(MAX_CAPTION_LENGTH);
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('buildUploadUrl', () => {
  it('upload_url 已含 video id 時不會重複', () => {
    expect(buildUploadUrl(UPLOAD_URL, VIDEO_ID)).toBe(
      `https://rupload.facebook.com/video-upload/v27.0/${VIDEO_ID}`
    );
  });
  it('upload_url 不含 video id 時直接補版號', () => {
    expect(buildUploadUrl('https://rupload.facebook.com/video-upload', VIDEO_ID)).toBe(
      `https://rupload.facebook.com/video-upload/v27.0/${VIDEO_ID}`
    );
  });
});

describe('assertReelSpec', () => {
  const probe = (over: Partial<VideoProbe>): VideoProbe => ({
    ok: true,
    path: 'a.mp4',
    bytes: 1000,
    durationSeconds: 10,
    width: 1080,
    height: 1920,
    fps: 30,
    videoCodec: 'h264',
    audioCodec: 'aac',
    audioSampleRate: 48000,
    container: 'mp4',
    issues: [],
    fatal: [],
    ...over,
  });

  it('無問題時 ok=true、issues 空', () => {
    const r = assertReelSpec(probe({}));
    expect(r.ok).toBe(true);
    expect(r.issues).toHaveLength(0);
  });

  it('fatal 問題轉成使用者看得懂的訊息', () => {
    const r = assertReelSpec(
      probe({ fatal: ['影片過長'], issues: ['長度 120 秒，超過 90 秒上限（FB Reel 限制）'] })
    );
    expect(r.ok).toBe(false);
    expect(r.issues[0]).toContain('90 秒');
    expect(r.issues.join(' ')).not.toContain('影片過長');
  });

  it('檔案不存在 → 友善訊息', () => {
    const r = assertReelSpec(
      probe({
        ok: false,
        fatal: ['檔案不存在或無法讀取'],
        issues: ['檔案不存在或無法讀取'],
      })
    );
    expect(r.ok).toBe(false);
    expect(r.issues[0]).toContain('找不到影片檔案');
  });

  it('未知 fatal 碼原樣輸出', () => {
    const r = assertReelSpec(probe({ fatal: ['某個未知問題'] }));
    expect(r.ok).toBe(false);
    expect(r.issues[0]).toBe('某個未知問題');
  });
});
