import type { ReactNode } from "react";

/**
 * 渲染一組 schema.org JSON-LD。
 *
 * 2026-12-09 建立：/company 與 /geo 各自寫了一份 <script type="application/ld+json">，
 * 重複且容易漏掉 `replace(/</g, "\\u003c")` 的 XSS 防護。
 * 這裡集中處理，之後新增頁面只要 import 這個元件。
 */
export function JsonLd({ data }: { data: object[] }) {
  return (
    <>
      {data.map((obj, i) => (
        <script
          key={i}
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            // 防 XSS：JSON 裡的 "<" 必須跳脫，否則能提前關閉 script 標籤
            __html: JSON.stringify(obj).replace(/</g, "\\u003c"),
          }}
        />
      ))}
    </>
  );
}

/** 把 JSON-LD 放進 <head>（用於 layout / metadata 层） */
export function JsonLdHead({ data }: { data: object[] }): ReactNode {
  return <JsonLd data={data} />;
}
