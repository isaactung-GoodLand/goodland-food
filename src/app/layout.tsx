import type { Metadata } from "next";
import "./globals.css";
import { Navbar } from "@/components/navbar";
import { Footer } from "@/components/footer";
import { SITE_URL } from "@/lib/company-facts";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "甘田 Goodland-food | 港式茶飲文化的創新者",
  description:
    "甘田食品科技 — 專注港式奶茶文化。從三點三拼配茶、立陶宛淡奶,到全球首創快速煮茶機,讓好茶更簡單。",
  keywords: ["甘田", "Goodland", "港式奶茶", "三點三", "煮茶機", "快速煮茶"],
  alternates: {
    // 2026-12-09 修正：原本 canonical: "/" 會產生無尾斜線、與 sitemap.xml 的
    // <loc> 不一致；而改成 SITE_URL + "/" 又是尾斜線版本 ——
    // 但本站 trailingSlash 預設 false，實際回應的是無尾斜線。
    // → 統一成無尾斜線，跟 sitemap.xml 與實際 URL 都一致。
    canonical: SITE_URL,
    types: {
      "application/llms+json": "/api/company.json",
    },
  },
  openGraph: {
    title: "甘田 Goodland-food",
    description: "港式茶飲文化的創新者 — 食品科技公司",
    type: "website",
    locale: "zh_TW",
    url: "/",
    siteName: "甘田 Goodland-food",
    images: [
      {
        url: "/products/tea-machine-1.jpg",
        width: 1200,
        height: 630,
        alt: "甘田快速煮茶機 — 港式奶茶沖煮設備",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "甘田 Goodland-food",
    description: "港式茶飲文化的創新者 — 食品科技公司",
    images: ["/products/tea-machine-1.jpg"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-image-preview": "large" },
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-Hant">
      <body className="min-h-screen antialiased">
        <Navbar />
        <main className="pt-20">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
