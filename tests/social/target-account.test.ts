/**
 * 目標帳號解析（target-account.ts）的測試
 *
 * ⭐ 2026-12-26 新增。這是「FB / IG / Threads 的貼文會發到哪裡」的
 *    單一事實來源 —— 規則只有這一份，dispatcher 與驗證腳本都呼叫它。
 *
 * ⚠️ 純邏輯測試，不碰 DB、不打 Meta API。
 */

import { describe, expect, it } from 'vitest';
import type { EnvLike } from '@/lib/social/target-account';
import {
  describeTargetAccount,
  isPlaceholderTarget,
  PLATFORM_TARGET_SPEC,
  resolveTargetAccount,
} from '@/lib/social/target-account';

const EMPTY = {};

describe('目標帳號單一事實來源', () => {
  describe('isPlaceholderTarget', () => {
    it('認得所有佔位前綴', () => {
      expect(isPlaceholderTarget('PENDING_OAUTH')).toBe(true);
      expect(isPlaceholderTarget('PLACEHOLDER_X')).toBe(true);
      expect(isPlaceholderTarget('TODO_1')).toBe(true);
      expect(isPlaceholderTarget('TBD_X')).toBe(true);
    });

    it('沒有底線的裸字不算佔位（與 dispatcher 原本的正則一致）', () => {
      // ⚠️ dispatcher 原本用 /^(PENDING_|PLACEHOLDER_|TODO_|TBD_)/i
      //    → 一定要有底線才算。這裡保持一致，不要放寬。
      expect(isPlaceholderTarget('TBD')).toBe(false);
      expect(isPlaceholderTarget('TODO')).toBe(false);
      expect(isPlaceholderTarget('PENDING')).toBe(false);
    });

    it('大小寫不敏感', () => {
      expect(isPlaceholderTarget('pending_oauth')).toBe(true);
      expect(isPlaceholderTarget('Pending_OAuth')).toBe(true);
    });

    it('真實 id 不會被誤判', () => {
      expect(isPlaceholderTarget('104563131486817')).toBe(false);
      expect(isPlaceholderTarget('42179650708300994')).toBe(false);
      expect(isPlaceholderTarget('17841405822304914')).toBe(false);
    });

    it('空值不算佔位（那是「沒設定」，由別的分支處理）', () => {
      expect(isPlaceholderTarget('')).toBe(false);
      expect(isPlaceholderTarget('   ')).toBe(false);
      expect(isPlaceholderTarget(null)).toBe(false);
      expect(isPlaceholderTarget(undefined)).toBe(false);
    });
  });

  describe('resolveTargetAccount', () => {
    it('job 自帶的 id 優先於環境變數', () => {
      const env: EnvLike = { FB_PAGE_ID: 'ENV_PAGE' };
      const r = resolveTargetAccount('facebook', 'JOB_PAGE', env);
      expect(r.targetId).toBe('JOB_PAGE');
      expect(r.source).toBe('job');
      expect(r.usable).toBe(true);
    });

    it('job 沒有 id → 用環境變數 fallback 鏈', () => {
      const env: EnvLike = { FB_PAGE_ID: 'ENV_PAGE' };
      const r = resolveTargetAccount('facebook', null, env);
      expect(r.targetId).toBe('ENV_PAGE');
      expect(r.source).toBe('env');
      expect(r.envVar).toBe('FB_PAGE_ID');
      expect(r.usable).toBe(true);
    });

    it('環境變數 fallback 鏈依序（第一個有值的勝出）', () => {
      const env: EnvLike = {
        META_PAGE_ID: 'FIRST',
        FB_PAGE_ID: 'SECOND',
      };
      const r = resolveTargetAccount('facebook', null, env);
      expect(r.targetId).toBe('FIRST');
      expect(r.envVar).toBe('META_PAGE_ID');
    });

    it('空的環境變數值不算（要跳過找下一個）', () => {
      const env: EnvLike = {
        META_PAGE_ID: '   ',
        FB_PAGE_ID: 'SECOND',
      };
      const r = resolveTargetAccount('facebook', null, env);
      expect(r.targetId).toBe('SECOND');
    });

    it('job 是佔位字串 → 不可用（即使環境變數有真實值）', () => {
      // ⚠️ 這是重點：job 自帶的值優先 → 佔位字串優先於 fallback
      const env: EnvLike = { THREADS_USER_ID: 'REAL_THREADS_ID' };
      const r = resolveTargetAccount('threads', 'PENDING_OAUTH', env);
      expect(r.targetId).toBe('PENDING_OAUTH');
      expect(r.source).toBe('job');
      expect(r.isPlaceholder).toBe(true);
      expect(r.usable).toBe(false);
      expect(r.reason).toContain('尚未就緒');
    });

    it('job 與環境變數都沒有 → 不可用，訊息說明缺什麼', () => {
      const r = resolveTargetAccount('instagram', null, EMPTY);
      expect(r.targetId).toBeNull();
      expect(r.source).toBeNull();
      expect(r.usable).toBe(false);
      expect(r.reason).toContain('IG User');
      expect(r.reason).toContain('IG_ACCOUNT_ID');
    });

    it('環境變數是佔位字串 → 不可用', () => {
      const env: EnvLike = { IG_ACCOUNT_ID: 'PENDING_IG' };
      const r = resolveTargetAccount('instagram', null, env);
      expect(r.isPlaceholder).toBe(true);
      expect(r.usable).toBe(false);
    });

    it('三個平台的目標種類不同（不會誤用）', () => {
      const env: EnvLike = {
        FB_PAGE_ID: 'PAGE_1',
        IG_ACCOUNT_ID: 'IG_1',
        THREADS_USER_ID: 'TH_1',
      };
      expect(resolveTargetAccount('facebook', null, env).targetId).toBe('PAGE_1');
      expect(resolveTargetAccount('instagram', null, env).targetId).toBe('IG_1');
      expect(resolveTargetAccount('threads', null, env).targetId).toBe('TH_1');
    });
  });

  describe('PLATFORM_TARGET_SPEC', () => {
    it('三個平台的 id 環境變數鏈互不重疊', () => {
      const fb = PLATFORM_TARGET_SPEC.facebook.idEnvChain;
      const ig = PLATFORM_TARGET_SPEC.instagram.idEnvChain;
      const th = PLATFORM_TARGET_SPEC.threads.idEnvChain;
      expect([...fb, ...ig, ...th].sort()).toEqual([
        'FB_PAGE_ID',
        'IG_ACCOUNT_ID',
        'META_IG_ID',
        'META_PAGE_ID',
        'META_THREADS_ID',
        'THREADS_USER_ID',
      ]);
    });

    it('token 環境變數鏈正確（Threads 要有 THREADS_ACCESS_TOKEN）', () => {
      expect(PLATFORM_TARGET_SPEC.threads.tokenEnvChain).toContain(
        'THREADS_ACCESS_TOKEN'
      );
      expect(PLATFORM_TARGET_SPEC.facebook.tokenEnvChain).toContain(
        'FB_PAGE_ACCESS_TOKEN'
      );
      // ⚠️ 2026-12-26 修正過時斷言：
      //   IG 的 token 是 SYSTEM_USER 型（scope 只有 instagram_*），
      //   拿 FB_PAGE_ACCESS_TOKEN 當 IG token 會讓 pages_manage_posts 失效
      //   —— 而且會悄悄覆蓋掉 FB 的 token。
      //   → IG 的 token 鏈**只有** META_IG_TOKEN（刻意的安全設計，不是回歸）。
      expect(PLATFORM_TARGET_SPEC.instagram.tokenEnvChain).toEqual([
        'META_IG_TOKEN',
      ]);
      expect(PLATFORM_TARGET_SPEC.instagram.tokenEnvChain).not.toContain(
        'FB_PAGE_ACCESS_TOKEN'
      );
    });
  });

  describe('describeTargetAccount', () => {
    it('可用時說明來源', () => {
      const env: EnvLike = { FB_PAGE_ID: 'PAGE_1' };
      const s = describeTargetAccount('facebook', null, env);
      expect(s).toContain('Page');
      expect(s).toContain('FB_PAGE_ID');
    });

    it('不可用時說明缺什麼', () => {
      const s = describeTargetAccount('instagram', null, EMPTY);
      expect(s).toContain('缺少');
    });
  });
});
