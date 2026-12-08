import { llmsTxt } from "@/lib/company-facts";

export const dynamic = "force-static";

/**
 * /llms.txt — 給 AI 助手的純文字公司說明。
 *
 * 這是一個新興的公開慣例（llmstxt.org）：把「這家公司是什麼、做什麼、
 * 賣什麼、在哪、怎麼聯絡」用最簡潔的純文字放在網站根目錄，
 * 讓 AI 一次讀懂，不用從頁面散文裡猜。
 *
 * 內容取自 /src/lib/company-facts.ts，與 /company 頁與 /api/company.json
 * 同源，改事實只改一個檔案。
 */
export function GET() {
  return new Response(llmsTxt(), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=86400",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
