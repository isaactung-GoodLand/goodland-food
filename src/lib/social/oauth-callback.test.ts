import { describe, it, expect, vi, beforeEach } from 'vitest';
import { exchangeOAuthCode } from './oauth-callback';
import { GRAPH_BASE } from './graph';

describe('exchangeOAuthCode', () => {
  beforeEach(() => {
    vi.stubEnv('FB_APP_ID', 'test_app_id');
    vi.stubEnv('FB_APP_SECRET', 'test_app_secret');
    vi.stubGlobal('fetch', vi.fn());
  });

  it('換 token 成功且有 CREATE_CONTENT 的 page', async () => {
    (fetch as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: 'user_token' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            { id: 'page_1', name: 'Page 1', access_token: 'page_token_1', tasks: ['CREATE_CONTENT'] },
          ],
        }),
      });

    const result = await exchangeOAuthCode('test_code');
    expect(result).toEqual({
      ok: true,
      token: 'user_token',
      pageId: 'page_1',
      pageToken: 'page_token_1',
      threadsId: null,
      threadsToken: null,
    });
  });

  it('換 token 成功但沒有 page 有 CREATE_CONTENT', async () => {
    (fetch as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: 'user_token' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            { id: 'page_1', name: 'Page 1', access_token: 'page_token_1', tasks: ['ANALYZE'] },
          ],
        }),
      });

    const result = await exchangeOAuthCode('test_code');
    expect(result).toEqual({
      ok: true,
      token: 'user_token',
      pageId: null,
      pageToken: null,
      threadsId: null,
      threadsToken: null,
    });
  });

  it('抓到 Threads 帳號 id（threads_basic 已授權）', async () => {
    (fetch as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: 'user_token' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            { id: 'page_1', name: 'Page 1', access_token: 'page_token_1', tasks: ['CREATE_CONTENT'] },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: '555000123456789', username: 'goodland.food' }),
      });

    const result = await exchangeOAuthCode('test_code');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.threadsId).toBe('555000123456789');
      expect(result.pageId).toBe('page_1');
    }
  });

  it('Threads 未授權（缺 threads_basic）→ threadsId=null 但不影響 Page 流程', async () => {
    (fetch as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: 'user_token' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            { id: 'page_1', name: 'Page 1', access_token: 'page_token_1', tasks: ['CREATE_CONTENT'] },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: { message: 'Invalid OAuth access token' } }),
      });

    const result = await exchangeOAuthCode('test_code');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.threadsId).toBeNull();
      expect(result.pageId).toBe('page_1');
    }
  });

  it('Graph API 回 error', async () => {
    (fetch as any).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: { message: 'Invalid code' } }),
    });

    const result = await exchangeOAuthCode('test_code');
    expect(result).toEqual({
      ok: false,
      error: 'Invalid code',
    });
  });

  it('拿到 threadsId → 會再換一次 Threads 長效 token', async () => {
    (fetch as any)
      // 1. 換 user token
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: 'user_token' }),
      })
      // 2. /me/accounts
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              id: 'page_1',
              name: 'Page 1',
              access_token: 'page_token_1',
              tasks: ['CREATE_CONTENT'],
            },
          ],
        }),
      })
      // 3. Threads /me → threadsId
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: '555000123456789', username: 'goodland.food' }),
      })
      // 4. th_exchange_token → 長效 token
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: 'long_lived_threads_token' }),
      });

    const result = await exchangeOAuthCode('test_code');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.threadsToken).toBe('long_lived_threads_token');
    }
  });

  it('Threads token 交換失敗 → threadsToken=null 但不影響其他結果', async () => {
    (fetch as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: 'user_token' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              id: 'page_1',
              name: 'Page 1',
              access_token: 'page_token_1',
              tasks: ['CREATE_CONTENT'],
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: '555000123456789' }),
      })
      // 交換失敗
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: { message: 'invalid client secret' } }),
      });

    const result = await exchangeOAuthCode('test_code');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.threadsToken).toBeNull();
      expect(result.threadsId).toBe('555000123456789');
      expect(result.pageId).toBe('page_1');
    }
  });

  it('缺少 FB_APP_SECRET', async () => {
    vi.stubEnv('FB_APP_SECRET', '');
    const result = await exchangeOAuthCode('test_code');
    expect(result).toEqual({
      ok: false,
      error: expect.stringContaining('缺少'),
    });
  });
});
