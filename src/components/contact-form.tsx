"use client";

import { useState } from "react";
import { Check } from "lucide-react";

/**
 * 聯絡表單（client component）
 *
 * 2026-12-09：原本整個 /contact/page.tsx 是 "use client"，
 * 但 "use client" 的檔案不能 export metadata → 那頁沒有 title/description，
 * canonical 也會繼承首頁。拆成這個表單元件後，page.tsx 就能是 server component，
 * metadata 與 JSON-LD 都能正常輸出。
 */
export function ContactForm() {
  const [sent, setSent] = useState(false);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setSent(true);
      }}
      className="space-y-5 bg-cream-100 p-8 md:p-10 rounded-[2rem]"
    >
      {sent ? (
        <div className="py-12 text-center">
          <div className="w-14 h-14 rounded-full bg-forest-700 text-cream-50 flex items-center justify-center mx-auto">
            <Check size={28} />
          </div>
          <h3 className="mt-6 font-serif text-3xl">訊息已送出</h3>
          <p className="mt-3 text-ink-700">我們會在 1–2 個工作天內回覆你。</p>
        </div>
      ) : (
        <>
          <div className="grid md:grid-cols-2 gap-5">
            <FormField label="姓名 / Name" name="name" />
            <FormField label="公司 / Company" name="company" />
          </div>
          <FormField label="Email" name="email" type="email" />
          <div>
            <label className="text-xs uppercase tracking-[0.2em] text-ink-500">合作類型</label>
            <select className="mt-2 w-full bg-cream-50 border border-ink-900/15 rounded-xl px-4 py-3 focus:outline-none focus:border-forest-500">
              <option>B2B 經銷</option>
              <option>團購 / 客製</option>
              <option>媒體邀訪</option>
              <option>其他</option>
            </select>
          </div>
          <div>
            <label className="text-xs uppercase tracking-[0.2em] text-ink-500">訊息</label>
            <textarea
              name="message"
              rows={5}
              className="mt-2 w-full bg-cream-50 border border-ink-900/15 rounded-xl px-4 py-3 focus:outline-none focus:border-forest-500"
            />
          </div>
          <button
            type="submit"
            className="w-full px-6 py-3.5 bg-ink-900 text-cream-50 rounded-full font-medium hover:bg-forest-700 transition-colors"
          >
            送出訊息 →
          </button>
        </>
      )}
    </form>
  );
}

function FormField({
  label,
  name,
  type = "text",
}: {
  label: string;
  name: string;
  type?: string;
}) {
  return (
    <div>
      <label className="text-xs uppercase tracking-[0.2em] text-ink-500">{label}</label>
      <input
        name={name}
        type={type}
        className="mt-2 w-full bg-cream-50 border border-ink-900/15 rounded-xl px-4 py-3 focus:outline-none focus:border-forest-500"
      />
    </div>
  );
}
