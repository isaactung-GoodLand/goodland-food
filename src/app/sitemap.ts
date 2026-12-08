import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/company-facts";

/**
 * sitemap.xml
 *
 * 只列公開頁面。/admin 是後台，不該出現在 sitemap。
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();

  const pages: { path: string; priority: number; freq: "daily" | "weekly" | "monthly" | "yearly" }[] = [
   { path: "", priority: 1.0, freq: "weekly" },
   { path: "/company", priority: 0.9, freq: "monthly" },
   { path: "/about", priority: 0.8, freq: "monthly" },
   { path: "/products", priority: 0.8, freq: "monthly" },
   { path: "/three-thirty", priority: 0.8, freq: "monthly" },
   { path: "/machine", priority: 0.8, freq: "monthly" },
   { path: "/contact", priority: 0.7, freq: "yearly" },
   { path: "/press", priority: 0.6, freq: "monthly" },
   { path: "/privacy", priority: 0.2, freq: "yearly" },
   // 注意：/geo 是 noindex 的可攜內容稿，刻意不列入 sitemap。
   // 上線公開時再把它加進來。
 ];

  return pages.map((p) => ({
    url: `${SITE_URL}${p.path}`,
    lastModified: now,
    changeFrequency: p.freq,
    priority: p.priority,
  }));
}
