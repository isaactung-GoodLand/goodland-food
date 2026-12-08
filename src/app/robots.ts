import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/company-facts";

/**
 * robots.txt
 *
 * 重點：明確允許 AI crawler 進來。
 * 很多網站的 robots.txt 或安全外掛會用一條 blanket rule 把 GPTBot /
 * ClaudeBot / PerplexityBot 擋掉，結果 AI 完全讀不到公司資料。
 * 這是 GEO 最常見、也最容易修的單一故障。
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // 後台與 API 內部路徑沒有被索引的價值
        disallow: ["/admin", "/admin/", "/api/webhook/"],
      },
      // AI 助手 / 搜尋引擎爬蟲 — 明確允許
      { userAgent: "GPTBot", allow: "/" },
      { userAgent: "OAI-SearchBot", allow: "/" },
      { userAgent: "ChatGPT-User", allow: "/" },
      { userAgent: "ClaudeBot", allow: "/" },
      { userAgent: "Claude-User", allow: "/" },
      { userAgent: "anthropic-ai", allow: "/" },
      { userAgent: "PerplexityBot", allow: "/" },
      { userAgent: "Perplexity-User", allow: "/" },
      { userAgent: "Google-Extended", allow: "/" },
      { userAgent: "Applebot-Extended", allow: "/" },
      { userAgent: "CCBot", allow: "/" },
      { userAgent: "Bingbot", allow: "/" },
      { userAgent: "DuckDuckBot", allow: "/" },
      { userAgent: "Bytespider", allow: "/" },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
