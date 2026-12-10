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
    });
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

  it('缺少 FB_APP_SECRET', async () => {
    vi.stubEnv('FB_APP_SECRET', '');
    const result = await exchangeOAuthCode('test_code');
    expect(result).toEqual({
      ok: false,
      error: expect.stringContaining('缺少'),
    });
  });
});
