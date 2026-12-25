'use client';

/**
 * 社群發布草稿審核台
 *
 * 路由：/admin/social
 *
 * 這是「人工核准閘門」的前端。核心安全規則：
 *   - 只有 draft / rejected 的草稿會出現在這裡
 *   - 點「核准」才會把狀態改成 approved，dispatcher 才可能送出去
 *   - 排定時間不得早於當下（後端會擋，前端也擋）
 */

import { useCallback, useEffect, useState } from 'react';

interface DraftJob {
  id: number;
  platform: 'facebook' | 'instagram' | 'threads';
  target_account_id: string;
  caption: string;
  media_url: string | null;
  media_path: string | null;
  status: string;
  scheduled_for: string | null;
  created_at: string;
  last_error: string | null;
}

const PLATFORM_LABEL: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  threads: 'Threads',
};

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-TW', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 把 ISO 字串轉成 datetime-local 輸入框要的值（本地時區） */
function toLocalInput(iso: string | null): string {
  const base = iso ? new Date(iso) : new Date();
  const d = Number.isNaN(base.getTime()) ? new Date() : base;
  const offset = d.getTimezoneOffset() * 60_000;
  return new Date(d.getTime() - offset).toISOString().slice(0, 16);
}

export default function SocialDraftsPage() {
  const [jobs, setJobs] = useState<DraftJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [schedules, setSchedules] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch('/admin/api/social/drafts');
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '載入失敗');
      setJobs(data.jobs || []);
      // 預設排定時間 = 現在 + 10 分鐘（留一點反應時間，也一定不會早於當下）
      const now = new Date(Date.now() + 10 * 60_000);
      const def = toLocalInput(now.toISOString());
      const next: Record<number, string> = {};
      for (const j of data.jobs || []) {
        next[j.id] = j.scheduled_for ? toLocalInput(j.scheduled_for) : def;
      }
      setSchedules(next);
    } catch (e: any) {
      setError(e.message || '載入失敗');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const approve = async (job: DraftJob) => {
    const raw = schedules[job.id];
    if (!raw) {
      setError('請設定排定時間');
      return;
    }
    const when = new Date(raw);
    if (Number.isNaN(when.getTime())) {
      setError('排定時間格式無效');
      return;
    }
    if (when.getTime() < Date.now()) {
      setError('排定時間不得早於當下');
      return;
    }

    setBusyId(job.id);
    setError(null);
    try {
      const r = await fetch(`/api/social/publish/${job.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scheduled_for: when.toISOString() }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '核准失敗');
      alert(`✓ 已核准 #${job.id}，將於 ${formatTime(when.toISOString())} 發布`);
      await load();
    } catch (e: any) {
      setError(e.message || '核准失敗');
    } finally {
      setBusyId(null);
    }
  };

  const reject = async (job: DraftJob) => {
    if (!confirm(`退回草稿 #${job.id}？\n\n${(job.caption || '').slice(0, 60)}`)) {
      return;
    }
    setBusyId(job.id);
    setError(null);
    try {
      const r = await fetch(`/api/social/publish/${job.id}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: '後台人工退回' }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '退回失敗');
      alert(`已退回 #${job.id}`);
      await load();
    } catch (e: any) {
      setError(e.message || '退回失敗');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <main className="min-h-screen bg-gray-50 p-6">
      <div className="mx-auto max-w-5xl">
        <header className="mb-6 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">社群發布草稿</h1>
            <p className="mt-1 text-sm text-gray-600">
              等待人工裁決的貼文。未按「核准」不會有任何內容被送出去。
            </p>
          </div>
          <button
            onClick={load}
            className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            重新載入
          </button>
        </header>

        {error && (
          <div className="mb-4 rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}

        {loading ? (
          <p className="text-sm text-gray-500">載入中…</p>
        ) : jobs.length === 0 ? (
          <div className="rounded-md border border-gray-200 bg-white p-8 text-center text-sm text-gray-500">
            沒有待處理的草稿。
          </div>
        ) : (
          <ul className="space-y-4">
            {jobs.map((job) => {
              const busy = busyId === job.id;
              return (
                <li
                  key={job.id}
                  className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm"
                >
                  <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded bg-gray-900 px-2 py-1 font-medium text-white">
                      #{job.id}
                    </span>
                    <span className="rounded bg-blue-100 px-2 py-1 font-medium text-blue-800">
                      {PLATFORM_LABEL[job.platform] ?? job.platform}
                    </span>
                    <span className="rounded bg-gray-100 px-2 py-1 text-gray-700">
                      {job.status}
                    </span>
                    <span className="text-gray-500">
                      建立於 {formatTime(job.created_at)}
                    </span>
                    {job.scheduled_for && (
                      <span className="text-gray-500">
                        · 原排定 {formatTime(job.scheduled_for)}
                      </span>
                    )}
                  </div>

                  {job.caption && (
                    <p className="mb-3 whitespace-pre-wrap break-words text-sm text-gray-800">
                      {job.caption}
                    </p>
                  )}

                  {job.media_url && (
                    <a
                      href={job.media_url}
                      target="_blank"
                      rel="noreferrer"
                      className="mb-3 block truncate text-xs text-blue-600 underline"
                    >
                      媒體：{job.media_url}
                    </a>
                  )}

                  {job.last_error && (
                    <p className="mb-3 rounded bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      上次錯誤：{job.last_error}
                    </p>
                  )}

                  <div className="flex flex-wrap items-end gap-3 border-t border-gray-100 pt-4">
                    <label className="flex flex-col text-xs text-gray-600">
                      排定發布時間
                      <input
                        type="datetime-local"
                        value={schedules[job.id] ?? ''}
                        onChange={(e) =>
                          setSchedules((s) => ({ ...s, [job.id]: e.target.value }))
                        }
                        className="mt-1 rounded border border-gray-300 px-2 py-1.5 text-sm text-gray-900"
                      />
                    </label>

                    <button
                      onClick={() => approve(job)}
                      disabled={busy}
                      className="rounded-md bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
                    >
                      {busy ? '處理中…' : '核准'}
                    </button>

                    <button
                      onClick={() => reject(job)}
                      disabled={busy}
                      className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      退回
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </main>
  );
}
