import type { Metadata } from "next";
import { PageShell } from "@/components/page-shell";
import { Reveal } from "@/components/reveal";
import {
  COMPANY,
  REGISTRY,
  SITE_URL,
  faqPageJsonLd,
  breadcrumbJsonLd,
  webSiteJsonLd,
} from "@/lib/company-facts";

/**
 * /geo — SCO + GEO 內容頁（草稿）
 *
 * 用途：這是一份「可以直接搬去 Google Sites」的強化內容稿。
 * 隨時可以整段複製到品牌官網，作為「公司資料 / 關於甘田」頁面的內容。
 *
 * 為什麼不直接放在公開頁面？
 * 品牌官網是 Google Sites（無法加 schema / 內嵌 HTML 會被 sanitize），
 * 所以：
 *   - 公開機器可讀版本 → /company（Vercel 站）
 *   - 這份可攜內容稿  → /geo（先在這裡寫好，你再複製過去）
 *
 * 未來若要正式上線公開 → 把 noindex 拿掉即可（見下方 metadata）。
 *
 * ─────────────────────────────────────────────────────────────
 * 內容設計原則（SCO + GEO 共用）
 *
 * SCO（Search / Semantic Content Optimization）在業界沒有統一標準定義
 * （有 Semantic Content Optimization 與 Search Content Optimization 兩派）。
 * 這裡採用的是兩派的實務交集：
 *
 *  1. 語意階層清楚：H1 唯一、H2 分區、H3 子項，不跳級
 *  2. 問答結構（Q&A）：AI 助手最常直接抓「問句 + 答案」配對
 *  3. 答案前置結論：第一句就給答案，不先鋪陳（避免被截斷時失焦）
 *  4. 實體一致性：同一個事實在頁面中用同一組名稱（品牌全名、產品名）
 *  5. 事實可追溯：登記資料標明來源與查詢日期
 *  6. 表格化：比較類資訊用表格，比段落更容易被抽取
 *  7. 明確邊界：不做無法證實的宣稱（評價、認證、數量）
 *
 * GEO（Generative Engine Optimization）專屬設計：
 *  - 每個事實區塊開頭都有可直接引用的完整句子
 *  - 提供「機器可讀版本」索引，讓 AI 一次取得結構化版本
 *  - 明確標示資料來源與更新日期（AI 引用時需要）
 *  - 明確切斷與第三方資料的邊界（避免 AI 誤認為甘田背書）
 * ─────────────────────────────────────────────────────────────
 */

export const metadata: Metadata = {
  title: "甘田食品科技 — 公司資料完整版 | SCO + GEO 內容稿",
  description:
    "甘田食品科技股份有限公司完整公司資料：產品線規格、公司登記、沿革、媒體報導與常見問題。可攜式內容稿，供品牌官網與 AI 引擎引用。",
  alternates: { canonical: `${SITE_URL}/geo` },
  // 先不進搜尋引擎索引 —— 這是給你複製用的草稿。
  // 正式上線時把這段刪掉即可。
  robots: { index: false, follow: false },
};

export default function GeoPage() {
  const jsonLd = [
    faqPageJsonLd(),
    breadcrumbJsonLd([
      { name: "首頁", path: "" },
      { name: "公司資料完整版", path: "/geo" },
    ]),
    webSiteJsonLd(),
  ];

  return (
    <>
      {jsonLd.map((obj, i) => (
        <script
          key={i}
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(obj).replace(/</g, "\\u003c"),
          }}
        />
      ))}

      <PageShell
        eyebrow="SCO + GEO · 可攜內容稿"
        title={
          <>
            甘田食品科技<br />
            <span className="italic text-forest-700">公司資料完整版。</span>
          </>
        }
        subtitle="這一頁的內容設計給搜尋引擎與 AI 助手讀：問答結構、實體一致性、事實可追溯。以下所有資訊都可整段複製到品牌官網使用。"
      />

      <section className="py-20">
        <div className="container-x space-y-16">
          {/* ① 一句話定義 */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              一句話說明
            </h2>
            <p className="mt-6 text-xl md:text-2xl leading-relaxed max-w-4xl text-ink-900 font-serif">
              {COMPANY.legalName}（{COMPANY.legalNameEn}）是一家專注港式茶飲文化的食品科技公司，
              產品線包含三點三斯里蘭卡拼配茶、立陶宛淡奶，以及全球首創的快速煮茶機，
              並以 B2B 方式供應港式茶餐廳、冰室、飲茶店與食品通路。
            </p>
            <p className="mt-5 text-ink-700 leading-relaxed max-w-3xl">
              市場範圍涵蓋{COMPANY.markets.join("與")}，業務範圍為
              {COMPANY.serviceArea}。品牌創立於 {COMPANY.founded} 年，
              {COMPANY.foundedNote}
            </p>
          </Reveal>

          {/* ② 基本資料表 */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              公司基本資料
            </h2>
            <div className="mt-8 overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b-2 border-ink-900/15">
                    <th className="py-4 pr-6 text-xs uppercase tracking-[0.2em] text-ink-500 font-medium w-48">
                      項目
                    </th>
                    <th className="py-4 pr-6 text-xs uppercase tracking-[0.2em] text-ink-500 font-medium">
                      內容
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <Row label="公司全名" value={COMPANY.legalName} />
                  <Row label="英文名稱" value={COMPANY.legalNameEn} />
                  <Row label="品牌名稱" value={`${COMPANY.brandName}（${COMPANY.brandNameEn}）`} />
                  <Row label="產品品牌" value={`${COMPANY.productBrand}（${COMPANY.productBrandEn}）`} />
                  <Row label="品牌標語" value={COMPANY.slogan} />
                  <Row label="統一編號" value={REGISTRY.unifiedNumber} />
                  <Row label="負責人" value={REGISTRY.responsiblePerson} />
                  <Row label="設立登記核准" value={`${REGISTRY.approvedOn}（${REGISTRY.registrationAuthority}）`} />
                  <Row label="登記地址" value={REGISTRY.registeredAddress} />
                  <Row label="進出口廠商登記" value={REGISTRY.hasImportExportRegistration ? "有" : "無"} />
                  <Row label="營業地址" value="公司尚未公開，請以聯絡頁面洽詢" />
                  <Row label="公司電話" value="公司尚未公開，請以聯絡頁面洽詢" />
                  <Row label="營業時間" value="公司尚未公開，請以聯絡頁面洽詢" />
                  <Row label="電子郵件" value={COMPANY.email} />
                  <Row label="Facebook" value={COMPANY.social.facebook} />
                  <Row label="零售通路" value={COMPANY.retailChannels.join("、")} />
                  <Row label="B2B 目標客群" value={COMPANY.b2b.audience} />
                </tbody>
              </table>
            </div>
            <p className="mt-4 text-sm text-ink-500 leading-relaxed">
              登記資料查詢自{REGISTRY.source}，查詢日期 {REGISTRY.queriedAt}。
              登記地址不等於實際營業或收件地址；營業地址、電話與營業時間目前未由公司公開。
            </p>
          </Reveal>

          {/* ③ 產品線規格 */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              產品線
            </h2>
            <p className="mt-5 text-ink-700 leading-relaxed max-w-3xl">
              甘田有三條產品線：原料端的茶葉與淡奶，以及設備端的快速煮茶機。
              下面是各產品線的完整規格。
            </p>
            <div className="mt-8 grid md:grid-cols-3 gap-8">
              <ProductCard
                category="茶葉原料 / 拼配茶"
                name="三點三拼配茶"
                desc="來自斯里蘭卡中低海拔茶園，以五種茶葉比例拼配，重現 1960 年代香港茶餐廳的茶膽風味。獨立茶包每包 8g、每盒 20 包，冷萃與熱沖兩用。"
              />
              <ProductCard
                category="食材 / 原料"
                name="立陶宛淡奶"
                desc="立陶宛當地牧場的低脂鮮乳，經低溫蒸發成港式奶茶專用比例。2021 年立陶宛奶製品出口中國受阻後，由甘田接手代理通路。"
              />
              <ProductCard
                category="商用機器 / 設備"
                name="快速煮茶機"
                desc="全球首創「上煮下保溫」一體式結構。煮茶時間 8 分鐘、一次可出 2 壼、高腳出茶免傾倒。食品級不鏽鋼茶膽易拆洗，支援即沖茶包、拼配散茶與茶磚。"
              />
            </div>

            <h3 className="mt-12 font-serif text-2xl">快速煮茶機技術規格</h3>
            <div className="mt-5 overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <tbody>
                  <Row label="煮茶時間" value="8 分鐘" />
                  <Row label="同時出茶量" value="2 壼" />
                  <Row label="保溫結構" value="上煮下保溫一體式" />
                  <Row label="出茶方式" value="高腳式專利出茶口，免傾倒，不滴、不灑、不燙手" />
                  <Row label="茶膽材質" value="食品級不鏽鋼，可拆洗" />
                  <Row label="溫控" value="智慧溫控曲線 90°C → 100°C" />
                  <Row label="適用茶種" value="即沖茶包、拼配散茶、茶磚" />
                  <Row label="專屬設計" value="獨立包裝茶包專用槽位" />
                </tbody>
              </table>
            </div>
          </Reveal>

          {/* ④ B2B */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              B2B 合作
            </h2>
            <p className="mt-5 text-ink-700 leading-relaxed max-w-3xl">
              <span className="font-medium text-ink-900">目標客群：</span>
              {COMPANY.b2b.audience}
            </p>
            <p className="mt-4 text-ink-700 leading-relaxed max-w-3xl">
              <span className="font-medium text-ink-900">合作價值：</span>
              {COMPANY.b2b.value}
            </p>
            <p className="mt-4 text-ink-700 leading-relaxed max-w-3xl">
              <span className="font-medium text-ink-900">洽詢方式：</span>
              Email {COMPANY.email}
            </p>
          </Reveal>

          {/* ⑤ 沿革 */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              公司沿革
            </h2>
            <ol className="mt-8 space-y-5">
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

          {/* ⑥ 媒體 */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              媒體報導
            </h2>
            <p className="mt-5 text-ink-700 leading-relaxed max-w-3xl">
              甘田食品科技曾獲下列媒體報導，涵蓋香港、台灣與國際媒體：
            </p>
            <ul className="mt-6 space-y-3">
              {COMPANY.press.map((p) => (
                <li key={p.outlet} className="text-ink-700">
                  <span className="font-medium text-ink-900">{p.outlet}</span> — {p.topic}
                </li>
              ))}
            </ul>
          </Reveal>

          {/* ⑦ FAQ — GEO 核心 */}
          <Reveal>
            <h2 className="font-serif text-3xl md:text-4xl font-light leading-tight">
              常見問題
            </h2>
            <div className="mt-8 space-y-8">
              {COMPANY.faq.map((f) => (
                <div key={f.q}>
                  <h3 className="font-serif text-xl md:text-2xl">{f.q}</h3>
                  <p className="mt-3 text-ink-700 leading-relaxed">{f.a}</p>
                </div>
              ))}
            </div>
          </Reveal>

          {/* ⑧ 機器可讀版本 */}
          <Reveal>
            <div className="bg-cream-100 p-8 md:p-10 rounded-[2rem]">
              <h2 className="font-serif text-2xl">機器可讀版本</h2>
              <p className="mt-3 text-ink-700 leading-relaxed">
                同一份資料的四種格式，方便不同系統取用。這些是 API 端點，
                品牌官網（Google Sites）無法提供，但 AI 與搜尋引擎可以直接抓取：
              </p>
              <ul className="mt-5 space-y-2 font-mono text-sm">
                <li>
                  <a className="text-forest-700 underline" href="/llms.txt">
                    /llms.txt
                  </a>{" "}
                  — 給 AI 助手的純文字說明（含本頁所有 FAQ）
                </li>
                <li>
                  <a className="text-forest-700 underline" href="/api/company.json">
                    /api/company.json
                  </a>{" "}
                  — 結構化 JSON
                </li>
                <li>
                  <a className="text-forest-700 underline" href="/company">
                    /company
                  </a>{" "}
                  — 公開的公司資料頁（JSON-LD）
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

          {/* ⑨ 聲明 */}
          <Reveal>
            <div className="border-l-2 border-forest-700/30 pl-6">
              <h2 className="font-serif text-xl">資料說明</h2>
              <ul className="mt-4 space-y-2 text-ink-700 leading-relaxed">
                <li>本頁內容取自甘田官方資料，來源為甘田食品科技股份有限公司。</li>
                <li>
                  公司登記資料查詢自{REGISTRY.source}，查詢日期 {REGISTRY.queriedAt}。
                </li>
                <li>營業地址、電話與營業時間尚未由公司公開，故未填寫。</li>
                <li>
                  網站上提及的港式茶飲店家資料屬公開資訊整理，不代表甘田對其評價或認證。
                </li>
              </ul>
            </div>
          </Reveal>
        </div>
      </section>
    </>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <tr className="border-b border-ink-900/8">
      <th scope="row" className="py-4 pr-6 align-top font-medium text-ink-900 w-48">
        {label}
      </th>
      <td className="py-4 pr-6 text-ink-700">{value}</td>
    </tr>
  );
}

function ProductCard({
  category,
  name,
  desc,
}: {
  category: string;
  name: string;
  desc: string;
}) {
  return (
    <div className="bg-cream-100 p-8 rounded-[2rem] border border-ink-900/5">
      <div className="text-xs uppercase tracking-[0.2em] text-forest-700">{category}</div>
      <h3 className="mt-3 font-serif text-2xl">{name}</h3>
      <p className="mt-3 text-ink-700 leading-relaxed">{desc}</p>
    </div>
  );
}
