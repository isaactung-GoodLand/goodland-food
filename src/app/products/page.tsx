import type { Metadata } from "next";
import { getProductRepo } from "@/lib/db/products";
import { SITE_URL, webPageJsonLd } from "@/lib/company-facts";
import { JsonLd } from "@/components/json-ld";
import { Reveal } from "@/components/reveal";
import { PageShell } from "@/components/page-shell";
import { ArrowUpRight, Sparkles, Package, ShoppingBag } from "lucide-react";
import type { Product } from "@/lib/adapters/types";
import { deriveSpecs } from "@/lib/product-specs";

export const metadata: Metadata = {
  title: "商品總覽 — 甘田 Goodland-food",
  description:
    "三點三拼配茶、立陶宛港式淡奶、商用快速煮茶機 — 道地港式奶茶材料一次購足。",
  alternates: { canonical: `${SITE_URL}/products` },
  openGraph: {
    title: "商品總覽 — 甘田 Goodland-food",
    description: "三點三拼配茶、立陶宛港式淡奶、商用快速煮茶機 — 道地港式奶茶材料一次購足。",
    url: `${SITE_URL}/products`,
  },
};

// 每 60 秒重驗證,讓 cron 同步的商品能快速出現
export const revalidate = 60;

const PLATFORM_LABEL: Record<Product["platform"], string> = {
  shopee: "蝦皮",
  momo: "momo",
  pchome: "PChome",
  yahoo: "Yahoo",
  coupang: "酷澎",
  line: "LINE",
  iopenmall: "iOpen",
  maiship: "賣貨便",
  native: "甘田直營",
};

const PLATFORM_ACCENT: Record<Product["platform"], string> = {
  shopee: "text-category-1",
  momo: "text-category-3",
  pchome: "text-category-5",
  yahoo: "text-category-7",
  coupang: "text-category-2",
  line: "text-category-6",
  iopenmall: "text-category-4",
  maiship: "text-category-8",
  native: "text-primary",
};

/**
 * 從商品名推導「規格要點」— 實作在 @/lib/product-specs(獨立模組,便于回歸測試)
 */

// 多平台連結:每個商品都附上 蝦皮 / 酷澎 / LINE 三家連結
// LINE 商城 URL:之後拿到正式的商店 ID 改 GOODLAND_LINE_SHOP 即可
const GOODLAND_LINE_SHOP = "https://shop.line.me/" // TODO: 改成實際的 @goodlandfood URL

function getAlternatePlatforms(name: string) {
  // 從商品名產生 Coupang 賣場搜尋(因為 Coupang 商品 URL 是 hash,沒法精準生成)
  // 從商品名搜 LINE 商城 + 甘田關鍵字
  const searchTerm = encodeURIComponent(name.replace(/\s+/g, " ").trim())
  return [
    {
      name: "蝦皮" as const,
      url: `https://shopee.tw/search?keyword=${searchTerm}`,
      // 注意:這是 search 結果頁 — 真正的商品 URL 在 p.url(主連結)
    },
    {
      name: "酷澎" as const,
      url: `https://shop.tw.coupang.com/goodlandfood?search=${searchTerm}`,
    },
    {
      name: "LINE" as const,
      url: `${GOODLAND_LINE_SHOP}search?q=${searchTerm}`,
    },
  ]
}

// 不顯示價格
export default async function ProductsPage() {
  const repo = getProductRepo();
  const products = await repo.listAll();
  // 只顯示有庫存的（inStock !== false）
  const inStock = products.filter((p) => p.inStock !== false);

  return (
    <>
      <JsonLd
        data={[
          webPageJsonLd({
            name: "商品總覽 — 甘田 Goodland-food",
            description:
              "三點三拼配茶、立陶宛港式淡奶、商用快速煮茶機 — 道地港式奶茶材料一次購足。",
            path: "/products",
            type: "CollectionPage",
            breadcrumb: [
              { name: "首頁", path: "/" },
              { name: "商品總覽", path: "/products" },
            ],
          }),
        ]}
      />
      <PageShell
        eyebrow="商品總覽 · Catalog"
        title={
          <>
            道地港式奶茶的<br />
            <span className="italic text-primary">完整材料庫。</span>
          </>
        }
        subtitle="從三點三拼配茶、立陶宛淡奶、商用煮茶機,到煉奶杯杯。每一個都為了好喝的那杯。"
      />

      {/* Stats strip */}
      <section className="container-x -mt-10 mb-12 relative z-10">
        <Reveal>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              { v: inStock.length, l: "現貨供應" },
              { v: products.length - inStock.length, l: "補貨中" },
              { v: "蝦皮直送", l: "點擊看價" },
              { v: "100%", l: "台灣配送" },
            ].map((s) => (
              <div
                key={s.l}
                className="rounded-2xl border border-border bg-surface p-5 text-center"
              >
                <p className="font-serif text-3xl text-primary">{s.v}</p>
                <p className="mt-1 text-xs uppercase tracking-wider text-foreground-muted">
                  {s.l}
                </p>
              </div>
            ))}
          </div>
        </Reveal>
      </section>

      {/* Product grid — 只列現貨,點擊跳蝦皮看價/規格 */}
      <section className="container-x pb-24">
        {inStock.length === 0 ? (
          <Reveal>
            <div className="rounded-2xl border border-dashed border-border-strong py-20 text-center">
              <Package className="mx-auto mb-4 h-12 w-12 text-foreground-subtle" />
              <p className="text-foreground-muted">商品資料準備中,請稍後再來。</p>
            </div>
          </Reveal>
        ) : (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {inStock.map((p, i) => {
              const alternates = getAlternatePlatforms(p.name)
              const specs = deriveSpecs(p.name)
              return (
              <Reveal key={p.id} delay={i * 0.05}>
                <div
                  className="group relative flex h-full flex-col rounded-2xl border border-border bg-surface p-5 transition-all duration-300 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-lift focus-within:border-primary/40 focus-within:shadow-lift"
                  data-testid="product-card"
                  data-product-id={p.id}
                >
                  <div className="relative aspect-square overflow-hidden rounded-xl bg-surface-muted">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={p.image}
                      alt={p.name}
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                      loading="lazy"
                    />
                    {/* 圖片層本身做成連結 — 點下去到主平台 */}
                    <a
                      href={p.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="absolute inset-0 cursor-pointer"
                      aria-label={`在 ${PLATFORM_LABEL[p.platform]} 查看 ${p.name}`}
                    />
                    <div className="pointer-events-none absolute right-3 top-3 z-10 flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-xs text-primary-foreground">
                      <Sparkles className="h-3 w-3" />
                      現貨
                    </div>
                  </div>

                  <div className="mt-5 flex flex-1 flex-col">
                    <p
                      className={`text-[10px] uppercase tracking-[0.2em] font-medium ${PLATFORM_ACCENT[p.platform]}`}
                    >
                      {PLATFORM_LABEL[p.platform]} · 點擊看價
                    </p>
                    <h3 className="mt-2 font-serif text-xl leading-snug text-foreground">
                      {p.name}
                    </h3>

                    {/* 規格要點 */}
                    {specs.length > 0 && (
                      <ul className="mt-4 flex flex-wrap gap-1.5">
                        {specs.map((s) => (
                          <li
                            key={s}
                            className="rounded-full border border-border bg-surface-muted px-2.5 py-0.5 text-[11px] text-foreground-muted"
                          >
                            {s}
                          </li>
                        ))}
                      </ul>
                    )}

                    <div className="mt-auto pt-5">
                      <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
                        {/* 平台選擇器 — 桌面 hover/focus 浮出;觸控裝置永遠可見(無 hover) */}
                        <div className="translate-y-0 opacity-100 transition-all duration-200 lg:translate-y-1 lg:opacity-0 lg:group-hover:translate-y-0 lg:group-hover:opacity-100 lg:group-focus-within:translate-y-0 lg:group-focus-within:opacity-100">
                          <div className="flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-1 shadow-soft">
                            <span className="pl-1 text-[10px] uppercase tracking-wider text-foreground-muted">
                              <ShoppingBag className="mr-0.5 -mt-0.5 inline h-3 w-3" />
                              也可在
                            </span>
                            {alternates.map((alt) => (
                              <a
                                key={alt.name}
                                href={alt.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="cursor-pointer rounded-full px-1.5 py-0.5 text-[11px] font-medium text-foreground-muted transition-colors duration-200 hover:bg-surface-muted hover:text-primary"
                              >
                                {alt.name}
                              </a>
                            ))}
                          </div>
                        </div>
                        <a
                          href={p.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border-strong px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors duration-200 hover:border-primary hover:bg-primary hover:text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                          aria-label={`在 ${PLATFORM_LABEL[p.platform]} 購買 ${p.name}`}
                        >
                          購買
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </div>
                  </div>
                </div>
              </Reveal>
              )
            })}
          </div>
        )}
      </section>

      {/* Bottom CTA */}
      <section className="container-x pb-24">
        <Reveal>
          <div className="rounded-3xl bg-primary p-8 text-center text-primary-foreground md:p-12">
            <h2 className="font-serif text-2xl text-balance md:text-3xl">
              想要 <span className="italic">B2B 批價</span> 或客製化方案?
            </h2>
            <p className="mx-auto mt-3 max-w-xl text-primary-foreground/85">
              餐廳、連鎖茶飲、品牌聯名 — 我們有專人為您評估。
            </p>
            <a
              href="/contact"
              className="mt-6 inline-flex cursor-pointer items-center gap-2 rounded-full bg-primary-foreground px-6 py-3 font-medium text-primary transition-colors duration-200 hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-primary"
            >
              聯絡業務團隊 →
            </a>
          </div>
        </Reveal>
      </section>
    </>
  )
}
