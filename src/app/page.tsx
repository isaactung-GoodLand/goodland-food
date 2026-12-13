import Link from "next/link";
import {
  ArrowUpRight,
  Sparkles,
  Leaf,
  Coffee,
  Newspaper,
  Quote,
  Sprout,
  Milk,
  Timer,
  Factory,
} from "lucide-react";
import { Reveal } from "@/components/reveal";
import { KettleCarousel } from "@/components/hero/kettle-carousel";
import { BannerVideo } from "@/components/hero/banner-video";
import { JsonLd } from "@/components/json-ld";
import { getProductRepo } from "@/lib/db/products";
import {
  COMPANY,
  SITE_URL,
  SITE_URL_SITES,
  organizationJsonLd,
  webSiteJsonLd,
  faqPageJsonLd,
} from "@/lib/company-facts";
import type { Product } from "@/lib/adapters/types";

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

// 平台標籤配色 — 用 categorical token 區辨通路,保留原本各平台可辨識度
// (原本是 Tailwind 預設色 orange/pink/blue/red/green…;改用品牌色階分類色)
// 甘田直營 = primary(品牌主色),其餘依通路指派 category-N
const PLATFORM_ACCENT: Record<Product["platform"], string> = {
  shopee: "border-category-1/40 bg-category-1/10 text-category-1",
  momo: "border-category-3/40 bg-category-3/10 text-category-3",
  pchome: "border-category-5/40 bg-category-5/10 text-category-5",
  yahoo: "border-category-7/40 bg-category-7/10 text-category-7",
  coupang: "border-category-2/40 bg-category-2/10 text-category-2",
  line: "border-category-6/40 bg-category-6/10 text-category-6",
  iopenmall: "border-category-4/40 bg-category-4/10 text-category-4",
  maiship: "border-category-8/40 bg-category-8/10 text-category-8",
  native: "border-primary/30 bg-primary/10 text-primary",
};

export default async function Home() {
  const repo = getProductRepo();
  const allProducts = await repo.listAll();
  const featuredProducts = allProducts.slice(0, 3);

  // 首頁 JSON-LD：Organization + WebSite + FAQPage
  // 2026-12-09 補 — 首頁是 AI crawler 最常抓的頁面，之前完全沒有 schema
  const jsonLd = [organizationJsonLd(), webSiteJsonLd(), faqPageJsonLd()];

  return (
    <>
      <JsonLd data={jsonLd} />

      {/* ───────────────────────── HERO ───────────────────────── */}
      <section className="relative bg-background pt-10 pb-24 grain overflow-hidden">
        {/* Banner Video — 在輪播圖上方 */}
        <BannerVideo />
        <div className="container-x relative z-10">
          {/* eyebrow */}
          <Reveal>
            <div className="inline-flex items-center gap-2.5 rounded-full border border-primary/25 bg-primary/10 px-4 py-1.5 text-xs uppercase tracking-[0.2em] text-primary">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              食品科技 · Food Innovation Co.
            </div>
          </Reveal>

          <div className="mt-10 grid gap-12 lg:grid-cols-12 lg:items-end">
            <div className="lg:col-span-7">
              {/* headline */}
              <Reveal delay={0.1}>
                <h1 className="font-serif font-light text-[clamp(2.5rem,6vw,5rem)] leading-[1.02] tracking-tight text-balance text-foreground">
                  港式茶飲的<br />
                  <span className="italic text-primary">下一個時代。</span>
                </h1>
              </Reveal>

              {/* subcopy */}
              <Reveal delay={0.2}>
                <p className="mt-7 max-w-xl text-base leading-relaxed text-foreground-muted md:text-lg">
                  甘田食品科技 — 從三點三的拼配茶、立陶宛的港式淡奶,
                  到全球首創快速煮茶機,讓道地的港式奶茶變得簡單、規模化、可複製。
                </p>
              </Reveal>

              {/* CTA */}
              <Reveal delay={0.3}>
                <div className="mt-8 flex flex-wrap items-center gap-3">
                  <Link
                    href="/machine"
                    className="group inline-flex cursor-pointer items-center gap-2 rounded-full bg-primary px-6 py-3.5 font-medium text-primary-foreground transition-colors duration-200 hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    探索煮茶機
                    <ArrowUpRight size={18} className="transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                  </Link>
                  <Link
                    href="/three-thirty"
                    className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border-strong px-6 py-3.5 font-medium text-foreground transition-colors duration-200 hover:border-foreground hover:bg-foreground hover:text-foreground-inverted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    三點三食材系列
                  </Link>
                </div>
              </Reveal>

              {/* trust evidence — 供應鏈事實 */}
              <Reveal delay={0.35}>
                <ul className="mt-9 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm text-foreground-muted">
                  {[
                    { icon: Sprout, label: "斯里蘭卡拼配茶" },
                    { icon: Milk, label: "立陶宛小農淡奶" },
                    { icon: Timer, label: "全球首創煮茶機" },
                    { icon: Factory, label: "2017 創立至今" },
                  ].map((t) => (
                    <li key={t.label} className="inline-flex items-center gap-2">
                      <t.icon size={16} className="shrink-0 text-accent" aria-hidden="true" />
                      <span>{t.label}</span>
                    </li>
                  ))}
                </ul>
              </Reveal>
            </div>

            <div className="lg:col-span-5">
              <Reveal delay={0.2}>
                <KettleCarousel />
              </Reveal>
            </div>
          </div>

          {/* stats strip */}
          <Reveal delay={0.4}>
            <dl className="mt-20 grid grid-cols-2 gap-8 border-t border-border pt-10 md:grid-cols-4">
              {[
                { k: "2017", v: "創立年份" },
                { k: "8 min", v: "煮茶時間" },
                { k: "3+", v: "產品線" },
                { k: "10+", v: "媒體報導" },
              ].map((s) => (
                <div key={s.k}>
                  <dt className="sr-only">{s.v}</dt>
                  <dd className="font-serif text-4xl text-primary md:text-5xl">{s.k}</dd>
                  <dd className="mt-2 text-xs uppercase tracking-[0.2em] text-foreground-muted">{s.v}</dd>
                </div>
              ))}
            </dl>
          </Reveal>

          {/* media trust badges */}
          <Reveal delay={0.45}>
            <div className="mt-12 flex flex-wrap items-center gap-3 border-t border-border pt-10">
              <span className="text-xs uppercase tracking-[0.2em] text-foreground-subtle">
                Media
              </span>
              {["香港經濟日報 HKET", "自由時報 LTN", "TVBS", "Focus Taiwan", "SFF 食品展"].map(
                (m) => (
                  <span
                    key={m}
                    className="rounded-full border border-border bg-surface px-3.5 py-1.5 text-xs text-foreground-muted transition-colors duration-200 hover:border-primary/40 hover:text-primary"
                  >
                    {m}
                  </span>
                ),
              )}
            </div>
          </Reveal>
        </div>
      </section>

      {/* ───────────────── PHILOSOPHY ───────────────── */}
      <section className="py-24 bg-cream-100">
        <div className="container-x">
          <Reveal>
            <div className="grid lg:grid-cols-12 gap-12">
              <div className="lg:col-span-4">
                <div className="text-xs uppercase tracking-[0.25em] text-forest-700 font-medium">
                  Our Belief
                </div>
                <h2 className="mt-4 font-serif text-3xl md:text-4xl font-light leading-[1.1] text-balance">
                  三點三,<br />不只是時間,<br />是一種
                  <span className="italic text-forest-700">文化。</span>
                </h2>
              </div>
              <div className="lg:col-span-7 lg:col-start-6 space-y-5 text-base md:text-lg text-ink-700 leading-relaxed">
                <p>
                  午後三點三十分,香港的上班族放下工作、茶餐廳沖出一壼絲襪奶茶 — 這套街景已延續八十多年。
                </p>
                <p>
                  甘田相信港式茶飲的靈魂,在「茶膽 × 淡奶 × 撞茶」三者。
                  我們從源頭把關:斯里蘭卡拼配茶、立陶宛小農產的港式淡奶、自家研發的快速煮茶機。
                </p>
                <p className="text-ink-900 font-medium">
                  把這份味道,帶到台北、台中、東京、新加坡 — 讓世界每一個角落的三點三,都是港式。
                </p>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ───────────────── PRODUCTS ───────────────── */}
      <section className="py-24">
        <div className="container-x">
          <Reveal>
            <div className="mb-16 flex flex-wrap items-end justify-between gap-8">
              <div>
                <div className="text-xs uppercase tracking-[0.25em] text-primary font-medium">
                  Product Lines
                </div>
                <h2 className="mt-4 font-serif text-4xl font-light leading-tight text-foreground md:text-5xl">
                  兩條產品線,<br />
                  <span className="italic text-primary">一份初心。</span>
                </h2>
              </div>
              <p className="max-w-sm text-foreground-muted">
                從硬體設備到配方食材,我們把港式奶茶標準化。
              </p>
            </div>
          </Reveal>

          <div className="grid gap-6 lg:grid-cols-2">
            <Reveal>
              <Link
                href="/machine"
                className="group relative block aspect-[4/3] cursor-pointer overflow-hidden rounded-[2rem] bg-surface p-10 transition-transform duration-300 hover:-translate-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                {/* 煮茶機產品照 — 背景圖,加暗化遮罩保留文字可讀性 */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/products/tea-machine-1.jpg"
                  alt="快速煮茶機"
                  className="absolute inset-0 h-full w-full object-cover transition-transform duration-700 group-hover:scale-105"
                  loading="lazy"
                />
                {/* 裝飾性遮罩 — 影像疊字可讀性用的深色漸層 */}
                <div className="absolute inset-0 bg-gradient-to-br from-overlay-from/85 via-overlay-via/70 to-overlay-to/85" />
                <div className="absolute inset-0 opacity-20 grain" />
                <div className="relative z-10 flex h-full flex-col justify-between">
                  <div className="flex items-start justify-between">
                    <Coffee size={32} className="text-accent-on-dark" />
                    <ArrowUpRight size={24} className="transition-transform group-hover:-translate-y-1 group-hover:translate-x-1" />
                  </div>
                  <div>
                    <div className="mb-3 text-xs uppercase tracking-[0.25em] text-accent-on-dark">Hardware · 01</div>
                    <h3 className="font-serif text-4xl font-light leading-tight">
                      快速煮茶機<br />
                      <span className="italic">8 分鐘一壼。</span>
                    </h3>
                    <p className="mt-4 max-w-sm text-sm text-foreground-on-dark/70">
                      上煮下保溫 · 一次兩壼 · 高腳出茶 — 全球首創,專為港式奶茶量身設計。
                    </p>
                  </div>
                </div>
              </Link>
            </Reveal>

            <Reveal delay={0.1}>
              <Link
                href="/three-thirty"
                className="group relative block aspect-[4/3] cursor-pointer overflow-hidden rounded-[2rem] border border-border bg-surface p-10 transition-transform duration-300 hover:-translate-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                <div className="absolute inset-0 bg-gradient-to-br from-surface-muted to-surface-sunken" />
                <div className="relative flex h-full flex-col justify-between">
                  <div className="flex items-start justify-between">
                    <Leaf size={32} className="text-primary" />
                    <ArrowUpRight size={24} className="text-foreground-muted transition-transform group-hover:-translate-y-1 group-hover:translate-x-1" />
                  </div>
                  <div>
                    <div className="mb-3 text-xs uppercase tracking-[0.25em] text-primary">Ingredients · 02</div>
                    <h3 className="font-serif text-4xl font-light leading-tight text-foreground">
                      三點三<br />
                      <span className="italic text-primary">食材 × 茶飲。</span>
                    </h3>
                    <p className="mt-4 max-w-sm text-sm text-foreground-muted">
                      斯里蘭卡拼配茶 · 立陶宛烘焙用淡奶 · 即沖即飲茶系列 — 在家、在店,都好喝。
                    </p>
                  </div>
                </div>
              </Link>
            </Reveal>
          </div>
        </div>
      </section>

      {/* ───────────────── FEATURED PRODUCTS ───────────────── */}
      {featuredProducts.length > 0 && (
        <section className="py-32 grain bg-background">
          <div className="container-x">
            <Reveal>
              <div className="mb-12 flex flex-wrap items-end justify-between gap-8">
                <div>
                  <div className="flex items-center gap-2 text-xs uppercase tracking-[0.25em] text-primary font-medium">
                    <Coffee size={14} /> Featured Products
                  </div>
                  <h2 className="mt-4 font-serif text-4xl font-light leading-tight text-foreground md:text-5xl">
                    拿起杯,
                    <span className="italic text-primary">馬上就有。</span>
                  </h2>
                </div>
                <Link
                  href="/products"
                  className="cursor-pointer border-b border-border-strong pb-0.5 text-sm font-medium text-foreground-muted transition-colors duration-200 hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                >
                  看全部商品 →
                </Link>
              </div>
            </Reveal>

            <div className="grid gap-6 md:grid-cols-3">
              {featuredProducts.map((p, i) => (
                <Reveal key={p.id} delay={i * 0.05}>
                  <Link
                    href={p.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group block cursor-pointer overflow-hidden rounded-2xl border border-border bg-surface transition-all duration-300 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    <div className="relative aspect-[4/3] overflow-hidden bg-surface-muted">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={p.image}
                        alt={p.name}
                        className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                        loading="lazy"
                      />
                      {p.inStock === false && (
                        <div className="absolute right-3 top-3 rounded-full border border-border bg-surface/90 px-3 py-1 text-xs text-foreground-muted backdrop-blur">
                          補貨中
                        </div>
                      )}
                    </div>

                    <div className="p-5">
                      <span
                        className={`inline-block rounded-full border px-2.5 py-0.5 text-[10px] uppercase tracking-wider font-medium ${PLATFORM_ACCENT[p.platform]}`}
                      >
                        {PLATFORM_LABEL[p.platform]}
                      </span>
                      <h3 className="mt-3 font-serif text-xl leading-snug text-foreground">
                        {p.name}
                      </h3>
                      <div className="mt-3 flex items-center justify-between">
                        <p className="font-serif text-2xl text-foreground">
                          NT$ {p.price.toLocaleString()}
                        </p>
                        <ArrowUpRight
                          size={18}
                          className="text-foreground-subtle transition-all group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-primary"
                        />
                      </div>
                    </div>
                  </Link>
                </Reveal>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ───────────────── PULL QUOTE ───────────────── */}
      <section className="py-20 bg-forest-900 text-cream-50 relative overflow-hidden">
        <div className="absolute inset-0 opacity-10 grain" />
        <div className="container-x relative z-10">
          <Quote size={36} className="text-forest-500 mb-6" />
          <Reveal>
            <p className="font-serif text-2xl md:text-3xl lg:text-4xl font-light leading-[1.25] text-balance max-w-4xl">
              「做茶這件事,甘田讓傳統茶餐廳的『撞茶』走進了實驗室 — 從溫度、壓力、時間參數化,讓每一杯都是同一個味道。」
            </p>
          </Reveal>
          <Reveal delay={0.2}>
            <div className="mt-8 flex items-center gap-4">
              <div className="w-12 h-12 rounded-full bg-forest-700 flex items-center justify-center text-cream-50 font-serif text-lg">HK</div>
              <div>
                <div className="text-sm font-medium">媒體訪談摘錄</div>
                <div className="text-xs text-cream-100/60 uppercase tracking-[0.2em] mt-1">Hong Kong Economic Times · 2022</div>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ───────────────── PRESS TEASER ───────────────── */}
      <section className="py-32">
        <div className="container-x">
          <Reveal>
            <div className="flex items-end justify-between mb-12 gap-8 flex-wrap">
              <div>
                <div className="text-xs uppercase tracking-[0.25em] text-forest-700 font-medium flex items-center gap-2">
                  <Newspaper size={14} /> Media Coverage
                </div>
                <h2 className="mt-4 font-serif text-4xl md:text-5xl font-light leading-tight">
                  上過這些
                  <span className="italic text-forest-700">媒體。</span>
                </h2>
              </div>
              <Link href="/press" className="text-ink-700 hover:text-forest-700 text-sm font-medium border-b border-ink-900/20 pb-0.5">
                看全部報導 →
              </Link>
            </div>
          </Reveal>

          <div className="grid md:grid-cols-3 gap-px bg-ink-900/10 border border-ink-900/10 rounded-2xl overflow-hidden">
            {[
              { src: "香港經濟日報 HKET", title: "食品創新科技公司研港式奶茶沖茶機", date: "2022" },
              { src: "自由時報 LTN", title: "立陶宛奶水卡關中國 台廠甘田接手", date: "2022" },
              { src: "Focus Taiwan", title: "Taiwan firm steps in for Lithuanian milk", date: "2022" },
            ].map((m, i) => (
              <Reveal key={m.title} delay={i * 0.05}>
                <Link href="/press" className="group block bg-cream-50 p-8 h-full hover:bg-cream-100 transition-colors">
                  <div className="text-xs uppercase tracking-[0.2em] text-ink-500">{m.src}</div>
                  <h3 className="mt-4 font-serif text-2xl font-light leading-tight text-balance">
                    {m.title}
                  </h3>
                  <div className="mt-6 flex items-center justify-between text-sm">
                    <span className="text-ink-500">{m.date}</span>
                    <ArrowUpRight size={16} className="text-forest-700 transition-transform group-hover:translate-x-1 group-hover:-translate-y-1" />
                  </div>
                </Link>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ───────────────── CTA ───────────────── */}
      <section className="py-32 bg-cream-100">
        <div className="container-x text-center">
          <Reveal>
            <Sparkles size={28} className="text-forest-700 mx-auto mb-6" />
            <h2 className="font-serif text-4xl md:text-6xl font-light leading-tight max-w-3xl mx-auto text-balance">
              想讓你的店,<br />也沖出 <span className="italic text-forest-700">香港的味道？</span>
            </h2>
          </Reveal>
          <Reveal delay={0.15}>
            <div className="mt-10 flex flex-wrap items-center justify-center gap-3">
              <Link href="/contact" className="px-7 py-3.5 bg-ink-900 text-cream-50 rounded-full font-medium hover:bg-forest-700 transition-colors">
                洽詢合作
              </Link>
              <Link href="/machine" className="px-7 py-3.5 border border-ink-900/20 rounded-full font-medium hover:bg-ink-900 hover:text-cream-50 transition-colors">
                了解煮茶機規格
              </Link>
            </div>
          </Reveal>
        </div>
      </section>
    </>
  );
}
