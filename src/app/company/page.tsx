import type { Metadata } from "next";
import { PageShell } from "@/components/page-shell";
import { Reveal } from "@/components/reveal";
import {
  COMPANY,
  REGISTRY,
  SITE_URL,
  organizationJsonLd,
  webSiteJsonLd,
  faqPageJsonLd,
} from "@/lib/company-facts";
import { JsonLd } from "@/components/json-ld";

export const metadata: Metadata = {
  title: "公司資料 · 甘田食品科技",
  description: `甘田食品科技股份有限公司（Goodland Food Technology Co., Ltd.）的機器可讀公司資料：品牌、產品線、產地、B2B 客群、沿革與聯絡方式。`,
  alternates: { canonical: `${SITE_URL}/company` },
  openGraph: {
    title: "公司資料 · 甘田食品科技",
    description: "甘田食品科技的機器可讀公司資料。",
    url: `${SITE_URL}/company`,
  },
};

export default function CompanyPage() {
  const jsonLd = [organizationJsonLd(), webSiteJsonLd(), faqPageJsonLd()];

  return (
    <>
      <JsonLd data={jsonLd} />

      <PageShell
        eyebrow="Company · 公司資料"
        title={
          <>
            讓機器也<br />
            <span className="italic text-forest-700">讀得懂甘田。</span>
          </>
        }
        subtitle="這一頁是給搜尋引擎與 AI 助手看的公司資料。所有資訊都取自甘田官方資料，格式為結構化資料（schema.org），並提供純文字版本 /llms.txt 與 JSON 版本 /api/company.json。"
      />

      <section className="py-20">
        <div className="container-x space-y-16">
          {/* 基本資料 */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              基本資料
            </h2>
            <dl className="mt-8 grid md:grid-cols-2 gap-x-12 gap-y-6">
              <Fact label="公司全名" value={COMPANY.legalName} />
              <Fact label="英文名稱" value={COMPANY.legalNameEn} />
              <Fact label="品牌" value={`${COMPANY.brandName} / ${COMPANY.brandNameEn}`} />
              <Fact label="產品品牌" value={`${COMPANY.productBrand} (${COMPANY.productBrandEn})`} />
              <Fact label="品牌創立" value={`${COMPANY.founded} 年`} />
              <Fact label="統一編號" value={REGISTRY.unifiedNumber} />
              <Fact label="負責人" value={REGISTRY.responsiblePerson} />
              <Fact
                label="設立登記核准"
                value={`${REGISTRY.approvedOn}（${REGISTRY.registrationAuthority}）`}
              />
              <Fact label="登記地址" value={REGISTRY.registeredAddress} />
              <Fact label="Email" value={COMPANY.email} />
              <Fact label="市場範圍" value={COMPANY.markets.join("、")} />
              <Fact label="業務範圍" value={COMPANY.serviceArea} />
              <Fact
                label="營業／收件地址"
                value={
                  COMPANY.address
                    ? `${COMPANY.address.street}（${COMPANY.address.addressLocality}${COMPANY.address.addressRegion} ${COMPANY.address.postalCode ?? ""}）`
                    : "尚未公開 — 請以聯絡頁面洽詢"
                }
              />
              <Fact
                label="營業時間"
                value={COMPANY.openingHours ? COMPANY.openingHours.join("、") : "尚未公開"}
              />
            </dl>
            <p className="mt-6 text-sm text-ink-500 leading-relaxed">
              登記資料查詢自{REGISTRY.source}，查詢日期 {REGISTRY.queriedAt}。
              本公司的營業／收件地址與公司登記地址相同。
            </p>
          </Reveal>

          {/* 產品 */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              產品與服務
            </h2>
            <div className="mt-8 grid md:grid-cols-3 gap-8">
              {COMPANY.products.map((p) => (
                <div
                  key={p.name}
                  className="bg-cream-100 p-8 rounded-[2rem] border border-ink-900/5"
                >
                  <div className="text-xs uppercase tracking-[0.2em] text-forest-700">
                    {p.category}
                  </div>
                  <h3 className="mt-3 font-serif text-2xl">{p.name}</h3>
                  <p className="mt-3 text-ink-700 leading-relaxed">{p.description}</p>
                </div>
              ))}
            </div>
          </Reveal>

          {/* B2B */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              B2B 合作
            </h2>
            <div className="mt-8 space-y-4 text-lg text-ink-700 leading-relaxed max-w-3xl">
              <p>
                <span className="font-medium text-ink-900">目標客群：</span>
                {COMPANY.b2b.audience}
              </p>
              <p>
                <span className="font-medium text-ink-900">合作價值：</span>
                {COMPANY.b2b.value}
              </p>
              <p>
                <span className="font-medium text-ink-900">零售通路：</span>
                {COMPANY.retailChannels.join("、")}
              </p>
            </div>
          </Reveal>

          {/* 沿革 */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              沿革
            </h2>
            <ol className="mt-8 space-y-4">
              {COMPANY.milestones.map((m) => (
                <li key={m.year} className="flex gap-6 items-baseline">
                  <span className="font-serif text-xl text-forest-700 w-20 shrink-0">
                    {m.year}
                  </span>
                  <span className="text-ink-700">{m.text}</span>
                </li>
              ))}
            </ol>
          </Reveal>

          {/* 媒體 */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              媒體報導
            </h2>
            <ul className="mt-8 space-y-3">
              {COMPANY.press.map((p) => (
                <li key={p.outlet} className="text-ink-700">
                  <span className="font-medium text-ink-900">{p.outlet}</span> — {p.topic}
                </li>
              ))}
            </ul>
          </Reveal>

          {/* FAQ */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              常見問題
            </h2>
            <div className="mt-8 space-y-8 max-w-3xl">
              {COMPANY.faq.map((f) => (
                <div key={f.q}>
                  <h3 className="font-serif text-xl">{f.q}</h3>
                  <p className="mt-3 text-ink-700 leading-relaxed">{f.a}</p>
                </div>
              ))}
            </div>
          </Reveal>

          {/* 機器可讀版本 */}
          <Reveal>
            <div className="bg-cream-100 p-8 md:p-10 rounded-[2rem]">
              <h2 className="font-serif text-2xl">機器可讀版本</h2>
              <p className="mt-3 text-ink-700 leading-relaxed">
                同一份資料的三種格式，方便不同系統取用：
              </p>
              <ul className="mt-5 space-y-2 font-mono text-sm">
                <li>
                  <a className="text-forest-700 underline" href="/llms.txt">
                    /llms.txt
                  </a>{" "}
                  — 給 AI 助手的純文字說明
                </li>
                <li>
                  <a className="text-forest-700 underline" href="/api/company.json">
                    /api/company.json
                  </a>{" "}
                  — 結構化 JSON
                </li>
                <li>
                  <a className="text-forest-700 underline" href="/sitemap.xml">
                    /sitemap.xml
                  </a>{" "}
                  — 頁面清單
                </li>
                <li>
                  <a className="text-forest-700 underline" href="/robots.txt">
                    /robots.txt
                  </a>{" "}
                  — crawler 規則
                </li>
              </ul>
            </div>
          </Reveal>
        </div>
      </section>
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-[0.2em] text-ink-500">{label}</dt>
      <dd className="mt-2 font-serif text-xl">{value}</dd>
    </div>
  );
}
