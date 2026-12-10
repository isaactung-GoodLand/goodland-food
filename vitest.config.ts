import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    /**
     * 測試檔必須序列執行。
     *
     * 原因：tests/social/ 底下多個檔案會對「真實 Neon dev DB」跑佇列狀態機
     * （claimDue 是全域取件，FOR UPDATE SKIP LOCKED）。即使測試檔自己用
     * pg_advisory_lock 互斥，鎖只作用在取得鎖的那條 session 上，
     * 而 claimDue 走 pool.query 是另一條連線 → 兩個檔案並行時會互相搶走
     * 對方的 job，導致「無法核准:job X 不存在或狀態不為 draft/rejected」。
     *
     * 這是測試之間的干擾，不是被測程式碼的問題。
     */
    fileParallelism: false,
    /**
     * Neon dev branch 每次 round-trip 約 1 秒,beforeAll/afterAll 裡的
     * 建表、取 advisory lock、清理會超過預設 10 秒 → 拉長到 60 秒。
     */
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
})
