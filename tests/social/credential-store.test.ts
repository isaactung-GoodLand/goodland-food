/**
 * 憑證持久化的測試
 *
 * ⚠️ 所有測試都在 temporary directory 進行 —— 絕不碰真的 secrets 檔案。
 *    測試用的 token 是假字串。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  saveThreadsCredential,
  readEnvValue,
  THREADS_ID_KEY,
  THREADS_TOKEN_KEY,
} from '@/lib/social/credential-store';

const FAKE_TOKEN = 'FAKE_THREADS_TOKEN_VALUE_1234567890';
const FAKE_ID = '778899001122';

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cred-test-'));
  file = path.join(dir, 'social.env');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('saveThreadsCredential', () => {
  it('檔案不存在 → 建立並寫入兩個變數', () => {
    const r = saveThreadsCredential({
      threadsUserId: FAKE_ID,
      threadsAccessToken: FAKE_TOKEN,
      targetFile: file,
    });

    expect(r.ok).toBe(true);
    expect(r.written).toEqual([THREADS_ID_KEY, THREADS_TOKEN_KEY]);
    expect(fs.existsSync(file)).toBe(true);
    expect(readEnvValue(file, THREADS_ID_KEY)).toBe(FAKE_ID);
    expect(readEnvValue(file, THREADS_TOKEN_KEY)).toBe(FAKE_TOKEN);
  });

  it('既有 env 檔的其他變數與註解都保留', () => {
    fs.writeFileSync(
      file,
      [
        '# 這是註解要保留',
        'FB_APP_ID=123456789',
        'FB_PAGE_ID=987654321',
        '',
      ].join('\n')
    );

    const r = saveThreadsCredential({
      threadsUserId: FAKE_ID,
      threadsAccessToken: FAKE_TOKEN,
      targetFile: file,
    });

    expect(r.ok).toBe(true);
    const content = fs.readFileSync(file, 'utf-8');
    expect(content).toContain('# 這是註解要保留');
    expect(content).toContain('FB_APP_ID=123456789');
    expect(content).toContain('FB_PAGE_ID=987654321');
    expect(readEnvValue(file, 'FB_APP_ID')).toBe('123456789');
  });

  it('重複寫入 → 就地取代，不會產生重複行', () => {
    saveThreadsCredential({
      threadsUserId: FAKE_ID,
      threadsAccessToken: FAKE_TOKEN,
      targetFile: file,
    });
    saveThreadsCredential({
      threadsUserId: FAKE_ID,
      threadsAccessToken: 'SECOND_TOKEN_VALUE',
      targetFile: file,
    });

    const content = fs.readFileSync(file, 'utf-8');
    const count = content.split('\n').filter((l) => l.startsWith(`${THREADS_TOKEN_KEY}=`)).length;
    expect(count).toBe(1);
    expect(readEnvValue(file, THREADS_TOKEN_KEY)).toBe('SECOND_TOKEN_VALUE');
  });

  it('寫入後檔案權限是 600', () => {
    saveThreadsCredential({
      threadsUserId: FAKE_ID,
      threadsAccessToken: FAKE_TOKEN,
      targetFile: file,
    });

    const mode = fs.statSync(file).mode & 0o777;
    expect(mode.toString(8)).toBe('600');
  });

  it('缺少 threadsUserId → 明確報錯、不寫檔', () => {
    const r = saveThreadsCredential({
      threadsUserId: '',
      threadsAccessToken: FAKE_TOKEN,
      targetFile: file,
    });

    expect(r.ok).toBe(false);
    expect(r.error).toContain(THREADS_ID_KEY);
    // 錯誤訊息不可含 token 值
    expect(r.error).not.toContain(FAKE_TOKEN);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('缺少 token → 明確報錯、不寫檔', () => {
    const r = saveThreadsCredential({
      threadsUserId: FAKE_ID,
      threadsAccessToken: '',
      targetFile: file,
    });

    expect(r.ok).toBe(false);
    expect(r.error).toContain(THREADS_TOKEN_KEY);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('回報與錯誤訊息都不含 token 值', () => {
    const r = saveThreadsCredential({
      threadsUserId: FAKE_ID,
      threadsAccessToken: FAKE_TOKEN,
      targetFile: file,
    });

    expect(JSON.stringify(r)).not.toContain(FAKE_TOKEN);
  });
});

describe('readEnvValue', () => {
  it('檔案不存在 → 回 null', () => {
    expect(readEnvValue(path.join(dir, 'nope.env'), 'ANY')).toBeNull();
  });

  it('變數不存在 → 回 null', () => {
    fs.writeFileSync(file, 'A=1\n');
    expect(readEnvValue(file, 'B')).toBeNull();
  });

  it('支援 export 前綴、引號、行尾註解', () => {
    fs.writeFileSync(
      file,
      [
        'export QUOTED="hello"',
        "SINGLE='world'",
        'INLINE=value # 這是註解',
        'EMPTY=',
      ].join('\n')
    );

    expect(readEnvValue(file, 'QUOTED')).toBe('hello');
    expect(readEnvValue(file, 'SINGLE')).toBe('world');
    expect(readEnvValue(file, 'INLINE')).toBe('value');
    expect(readEnvValue(file, 'EMPTY')).toBeNull();
  });
});
