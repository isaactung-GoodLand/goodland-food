# ⚠️ Postgres 陷阱：`UPDATE ... WHERE id IN (SELECT ... LIMIT n)` 的 LIMIT 會被忽略

> 記錄日期：2026-12-27
> 影響檔案：`src/lib/social/queue.ts` → `claimDue()`
> 狀態：**已修**

---

## 症狀

`dispatchPublishes({ limit: 1 })` 會處理**全部** `approved` 的 job，不是 1 筆。

測試 `tests/social/dispatcher.test.ts` 的「11. limit 參數生效,一次只處理指定的筆數」失敗：

```
AssertionError: expected 3 to be 1
```

- 單跑那一支測試檔：**30/30 全過**
- 全跑 `tests/social/`：**失敗**

→ 這種「單跑過、全跑失敗」的現象是關鍵線索。

---

## 根因

原本 `claimDue()` 的 SQL：

```sql
UPDATE social_publish_jobs
   SET status = 'publishing', attempts = attempts + 1, updated_at = NOW()
 WHERE status = 'approved'
   AND id IN (
     SELECT j.id FROM social_publish_jobs j
      WHERE <conditions>
      ORDER BY j.created_at
      LIMIT $1
      FOR UPDATE SKIP LOCKED
   )
 RETURNING ...
```

Postgres 的查詢規劃器在某些情況下會把 `IN (SELECT ...)` **拍平成 semi-join**。
一旦拍平，**子查詢的 `LIMIT` 就被丟掉了** → 所有符合 `<conditions>` 的列都被更新。

### 為什麼「看規劃器心情」

| 執行方式 | 結果 |
|---|---|
| psql 直接跑（3 筆 approved，條件單純） | 規劃器**沒**拍平 → 只更新 1 筆 ✅ |
| 走應用程式（同樣的 SQL、加上其他條件/索引狀態） | 規劃器**拍平** → 更新 3 筆 ❌ |

→ **同一條 SQL，結果取決於規劃器的成本估計**（資料量、索引、統計資訊…）。
這是 production 上最難重現、最難查的那種 bug。

### 用 Gemini CLI 交叉驗證的結果

Gemini CLI（0.74.0）獨立審查的結論：

- 確認 `IN (SELECT)` 拍平是 PostgreSQL 的**已知經典坑**
- 確認 CTE + `MATERIALIZED` 是標準修法
- 確認外層 `WHERE status = 'approved'` 仍應保留（防並發的雙重保險）
- 確認 `MATERIALIZED` 需要 PostgreSQL 12+（Neon 相容）
- 確認 `src/` 底下**只有這一處**用了這種寫法

（Gemini 實測時剛好沒被拍平 → 它也指出「這取決於規劃器」→ 更加確定要修。）

---

## 修法

```sql
WITH picked AS MATERIALIZED (
  SELECT j.id FROM social_publish_jobs j
   WHERE <conditions>
   ORDER BY j.created_at
   LIMIT $1
   FOR UPDATE SKIP LOCKED
)
UPDATE social_publish_jobs
   SET status = 'publishing', attempts = attempts + 1, updated_at = NOW()
 WHERE status = 'approved'
   AND id IN (SELECT id FROM picked)
RETURNING ...
```

- `MATERIALIZED` **強制** Postgres 先物化 CTE → `LIMIT` 與 `FOR UPDATE SKIP LOCKED`
  都作用在確定的 row set 上 → 行為不再取決於規劃器
- Postgres 對含 `FOR UPDATE` 的 CTE 本來就會自動 MATERIALIZED，
  但**顯式寫出來**讓意圖清楚、不靠版本細節

### 驗證（psql 直接實測，三筆 approved）

| 寫法 | 更新筆數 |
|---|---|
| `UPDATE + id IN (SELECT ... LIMIT 1 FOR UPDATE SKIP LOCKED)` | ❌ 3 筆 |
| `WITH picked AS MATERIALIZED (...) UPDATE + id IN (SELECT id FROM picked)` | ✅ 1 筆 |

---

## 之後寫 SQL 的檢查清單

寫任何 `UPDATE/DELETE ... WHERE id IN (SELECT ... LIMIT n ...)` 之前，先問：

1. **子查詢的 `LIMIT` 會不會被拍平掉？** → 用 CTE + `MATERIALIZED`
2. **`FOR UPDATE SKIP LOCKED` 在 CTE 裡語意有沒有變？** → 沒有（鎖的是同一批 row）
3. **外層還需要自己的 `WHERE status = ...` 嗎？** → 需要（並發時的雙重保險）
4. **`AND` / `OR` 有沒有漏括號？** → SQL 的 `AND` 優先度比 `OR` 高
   → `A AND B OR C` 會被解析成 `(A AND B) OR C`

---

## 相關

- 測試隔離相關的坑（全域取件、advisory lock 的極限）→ 見 skill `goodland-test-db-isolation`
- 社群佇列的整體設計 → 見 skill `goodland-social-publishing-ops`
