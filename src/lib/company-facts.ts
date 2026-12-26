/**
 * 甘田食品科技 — 機器可讀的 canonical 事實。
 *
 * 這是單一真實來源：/company 頁、/api/company.json、llms.txt、sitemap.ts
 * 全部從這裡取值。改事實只改這一個檔。
 *
 * 規則（重要）：
 * - 只放公司真的說過的事實。沒有的欄位留 null，不要臆測。
 * - 地址 / 電話 / 營業時間 目前公司尚未提供 → 保持 null，補上後自動出現在 schema。
 * - 評分等第三方資料必須標明來源，不可寫成公司自己的評價。
 */

/**
 * 兩個站並存（C 方案，2026-12-09 user 拍板）
 *
 * - SITE_URL_SITES：品牌官網 = Google Sites（www.goodland-food.com）
 *   → 門面 / 視覺 / 影片 / 社群入口。使用者自行貼內容。
 * - SITE_URL_APP：應用站 = Next.js on Vercel（goodland-food.vercel.app）
 *   → 機器可讀層 / schema / 深度內容 / 資料層。
 *
 * 兩站 canonical 各自指向自己 → 互不搶排名。
 * 但 sitemap / robots 只放應用站（Google Sites 無法自訂這些檔案）。
 */
export const SITE_URL_SITES = "https://www.goodland-food.com";
export const SITE_URL_APP = "https://goodland-food.vercel.app";

/**
 * 應用站（Next.js）的 canonical base。
 * 所有 JSON-LD @id、sitemap、robots 的 Sitemap 都用這個。
 */
export const SITE_URL = SITE_URL_APP;

/**
 * 經濟部公司登記（公開資料，查詢自台灣工商服務資訊網 twbi.com.tw/company/335776）
 * 查詢日期：2026-12-08
 *
 * 注意：以下是「公司登記地址」，不等於實際營業或收件地址。
 * 公司尚未提供實際營業地址與電話 → 仍保持 null。
 */
export const REGISTRY = {
  source: "經濟部公司登記",
  sourceUrl: "https://twbi.com.tw/company/335776",
  queriedAt: "2026-12-08",
  unifiedNumber: "82945771",
  responsiblePerson: "董家威",
  registeredAddress: "新竹市東區埔頂里慈雲路118號7樓之9",
  approvedOn: "2020-12-02",
  registrationAuthority: "經濟部中部辦公室",
  capitalAmountTwd: 100000,
  /** 有進出口廠商登記，與進口茶葉／淡奶業務一致 */
  hasImportExportRegistration: true,
} as const;

export const COMPANY = {
  legalName: "甘田食品科技股份有限公司",
  legalNameEn: "Goodland Food Technology Co., Ltd.",
  brandName: "甘田",
  brandNameEn: "Goodland Food Tech",
  productBrand: "三點三",
  productBrandEn: "3:30",
  slogan: "讓你甘甜",
  founded: "2017",
  /**
   * 品牌創立年份 2017，但公司設立登記核准日為 2020-12-02。
   * 兩者並存，勿混用 — 對外說明時要分清楚。
   */
  foundedNote: "品牌創立於 2017 年，公司設立登記核准於 2020 年 12 月 2 日。",
  description:
    "甘田食品科技是一家專注港式茶飲文化的食品科技公司。從進口斯里蘭卡茶葉與立陶宛奶製品起家，發展自有品牌「三點三」拼配茶、立陶宛淡奶，以及全球首創的快速煮茶機。",
  email: "hello@goodland-food.com",
  /**
   * 營業地址與電話（2026-12-09 user 拍板：地址用慈雲路）
   *
   * 曾一度誤填成 Maps 上的「光明一路588巷1號」——那是「三點三港式茶飲(網上訂購)」
   * 零售門市的地址，user 確認公司地址要用慈雲路。已改回。
   *
   * 現在的地址 = REGISTRY.registeredAddress（公司登記地址，也是營業／收件地址）。
   * 光明一路的零售門市地址不寫進公司資料，避免混淆。
   *
   * 電話 0933-885-114：舊站 /聯絡甘田 頁與 Maps 商家檔一致，保留。
   */
  phone: "0933-885-114",
  address: {
    street: "新竹市東區埔頂里慈雲路118號7樓之9",
    addressLocality: "新竹市",
    addressRegion: "新竹縣",
    postalCode: "300",
    addressCountry: "TW",
  },
  /**
   * 營業時間：09:00–18:00（2026-12-09 user 提供）。
   * 星期未指定 → 不臆測，只寫時間。
   */
  openingHours: ["09:00–18:00"],
  markets: ["台灣 Taiwan", "香港 Hong Kong"],
  serviceArea: "華語市場、東亞、東南亞",
  social: {
    facebook: "https://www.facebook.com/goodland.food",
    line: null as string | null,
  },
  products: [
    {
      name: "三點三拼配茶",
      description:
        "來自斯里蘭卡茶葉的港式拼配茶基底，為港式奶茶調配的茶膽配方。",
      category: "茶葉原料 / 拼配茶",
    },
    {
      name: "立陶宛淡奶",
      description:
        "立陶宛出產的港式奶茶及烘焙用淡奶，2021 年起由甘田接手代理通路。",
      category: "食材 / 原料",
    },
    {
      name: "快速煮茶機",
      description:
        "全球首創的港式奶茶沖煮設備。上煮下保溫，一次可用兩壺，高腳設計方便出茶，一壼好茶八分鐘。",
      category: "商用機器 / 設備",
    },
  ],
  milestones: [
    { year: "2017", text: "甘田食品科技成立，從茶葉代理與配方研發開始。" },
    { year: "2019", text: "帶著研發產品參加上海國際食品展，於立陶宛館首度曝光。" },
    { year: "2021", text: "立陶宛淡奶進口受阻，甘田接手代理通路。" },
    { year: "2022", text: "全球首創「快速煮茶機」問世，獲多家媒體專題報導。" },
    { year: "2024", text: "三點三食材系列上市，港式茶飲走進家庭與便利商店。" },
  ],
  press: [
    { outlet: "香港經濟日報", topic: "食品創新科技公司研港式奶茶沖茶機" },
    { outlet: "TVBS", topic: "立陶宛奶水卡關中國，台廠甘田接手" },
    { outlet: "自由時報", topic: "港式奶茶機專題報導" },
    { outlet: "FocusTaiwan", topic: "台灣廠商接手立陶宛奶製品進口" },
  ],
  b2b: {
    audience: "港式茶餐廳、冰室、飲茶店、便利商店與食品通路",
    value:
      "提供可穩定供應的港式茶飲原料（茶葉、淡奶）與高效率沖煮設備，協助店家標準化出品品質、降低訓練成本。",
  },
  retailChannels: ["蝦皮 Shopee", "momo", "PChome", "Yahoo 購物"],
  /**
   * FAQ — 這是 GEO 最重要的一塊。
   * 寫法要求：每一則都用「問句」開頭（AI 助手常直接抓問句+答案），
   * 答案第一句就給結論，不要先鋪陳。這是 GEO 與 SEO 都吃的格式。
   *
   * 規則：答案必須可從上面的事實推導，不得出現新的、未驗證的數字或承諾。
   */
  faq: [
    {
      q: "甘田食品科技是做什麼的？",
      a: "甘田食品科技是專注港式茶飲文化的食品科技公司，提供三項產品線：三點三斯里蘭卡拼配茶、立陶宛淡奶，以及全球首創的快速煮茶機。並以 B2B 方式供應港式茶餐廳、冰室、飲茶店、便利商店與食品通路。",
    },
    {
      q: "快速煮茶機跟一般煮茶爐有什麼不同？",
      a: "全球首創「上煮下保溫」一體式結構。煮茶時間 8 分鐘、一次可出 2 壼、高腳出茶免傾倒不滴灑。茶膽為食品級不鏽鋼可拆洗，支援即沖茶包、拼配散茶與茶磚，附獨立包裝茶包專用槽位。",
    },
    {
      q: "三點三拼配茶的茶葉來自哪裡？",
      a: "來自斯里蘭卡高山茶園，以五種茶葉比例拼配，重現 1960 年代香港茶餐廳的茶膽風味。每包 12g、20 包一盒（240g），冷萃與熱沖兩用。",
    },
    {
      q: "立陶宛淡奶為什麼由台灣的甘田代理？",
      a: "立陶宛奶製品出口中國受阻後，甘田於 2021 年接手代理通路。淡奶以立陶宛當地牧場低脂鮮乳低溫蒸發而成，為港式奶茶專用比例。",
    },
    {
      q: "甘田的公司登記資料是哪裡？",
      a: "公司全名為甘田食品科技股份有限公司（Goodland Food Technology Co., Ltd.），統一編號 82945771，負責人董家威，設立登記核准於 2020 年 12 月 2 日，登記機關為經濟部中部辦公室。品牌創立於 2017 年。",
    },
    {
      q: "可以買到三點三的產品嗎？有哪些通路？",
      a: "可以。零售通路包括蝦皮 Shopee、momo、PChome 與 Yahoo 購物；B2B 採購可透過 Email hello@goodland-food.com 洽詢。",
    },
    {
      q: "甘田有在哪些媒體被報導過？",
      a: "包括香港經濟日報（食品創新科技公司研港式奶茶沖茶機）、TVBS（立陶宛奶水卡關中國，台廠甘田接手）、自由時報（台廠自製港式奶茶機 8 分鐘沖出茶餐廳味道）、FocusTaiwan（Taiwan firm steps in for Lithuanian milk），以及 2019 年上海國際食品展立陶宛館首次國際曝光。",
    },
    {
      q: "甘田做的是原料還是設備？可以只買其中一項嗎？",
      a: "兩者都有。原料端為茶葉與淡奶（可零售或 B2B 供應），設備端為快速煮茶機。廠商可依需求只採購原料或設備，設備並不強制綁定原料。",
    },
  ],
} as const;

/** 對外可用的完整聯絡事實（給 schema / 機器可讀檔用） */
export function contactPoint() {
  return {
    "@type": "ContactPoint",
    contactType: "customer service",
    email: COMPANY.email,
    ...(COMPANY.phone ? { telephone: COMPANY.phone } : {}),
    availableLanguage: ["zh-TW", "en"],
    areaServed: "TW",
  };
}

/** Organization schema（公司主體） */
export function organizationJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${SITE_URL}/#organization`,
    name: COMPANY.legalName,
    alternateName: [COMPANY.brandName, COMPANY.brandNameEn],
    legalName: COMPANY.legalName,
    url: SITE_URL,
    description: COMPANY.description,
    foundingDate: COMPANY.founded,
    email: COMPANY.email,
    ...(COMPANY.phone ? { telephone: COMPANY.phone } : {}),
    ...(COMPANY.address
      ? {
          address: {
            "@type": "PostalAddress",
            streetAddress: COMPANY.address.street,
            addressLocality: COMPANY.address.addressLocality,
            addressRegion: COMPANY.address.addressRegion,
            ...(COMPANY.address.postalCode
              ? { postalCode: COMPANY.address.postalCode }
              : {}),
            addressCountry: COMPANY.address.addressCountry,
          },
        }
      : {}),
    // 2026-12-09：Google 商家檔要顯示營業時間，需要 openingHoursSpecification。
    // 沒有這個欄位，時間雖在頁面文字裡，但結構化資料不會呈現。
    ...(COMPANY.openingHours?.length
      ? {
          openingHoursSpecification: COMPANY.openingHours.map((h) => ({
            "@type": "OpeningHoursSpecification",
            opens: h.split("–")[0]?.trim() ?? "",
            closes: h.split("–")[1]?.trim() ?? "",
          })),
        }
      : {}),
    location: {
      "@type": "Place",
      name: COMPANY.markets.join(" / "),
    },
    sameAs: [COMPANY.social.facebook],
    brand: {
      "@type": "Brand",
      name: COMPANY.productBrand,
      alternateName: COMPANY.productBrandEn,
    },
    makesOffer: COMPANY.products.map((p) => ({
      "@type": "Offer",
      itemOffered: {
        "@type": "Product",
        name: p.name,
        description: p.description,
        category: p.category,
        brand: { "@type": "Brand", name: COMPANY.productBrand },
      },
    })),
    contactPoint: contactPoint(),
  };
}

/** WebSite + 品牌敘述 */
export function webSiteJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${SITE_URL}/#website`,
    url: SITE_URL,
    name: `${COMPANY.brandName} ${COMPANY.brandNameEn}`,
    inLanguage: "zh-Hant",
    publisher: { "@id": `${SITE_URL}/#organization` },
  };
}

/** FAQPage schema — 讓搜尋引擎/AI 直接抓到問答配對 */
export function faqPageJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": `${SITE_URL}/#faq`,
    mainEntity: COMPANY.faq.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.a,
      },
    })),
  };
}

/** BreadcrumbList schema — 麵包屑，強化站內結構理解 */
export function breadcrumbJsonLd(trail: { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map((t, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: t.name,
      item: `${SITE_URL}${t.path}`,
    })),
  };
}

/** llms.txt 內容（純文字，給 AI 讀） */
/**
 * 通用頁面 schema（WebPage + BreadcrumbList）
 *
 * 2026-12-09 補：之前只有 /company 和 /geo 有 JSON-LD，
 * /about /products /three-thirty /machine /press /contact 全都沒有。
 * AI crawler 抓不到這些頁的結構 → 補這個 helper 讓各頁掛上。
 */
export function webPageJsonLd(opts: {
  name: string;
  description: string;
  path: string;
  breadcrumb: { name: string; path: string }[];
  type?: "WebPage" | "CollectionPage" | "ItemPage" | "AboutPage" | "ContactPage";
}) {
  return {
    "@context": "https://schema.org",
    "@type": opts.type ?? "WebPage",
    "@id": `${SITE_URL}${opts.path}#webpage`,
    url: `${SITE_URL}${opts.path}`,
    name: opts.name,
    description: opts.description,
    inLanguage: "zh-Hant",
    isPartOf: { "@id": `${SITE_URL}/#website` },
    about: { "@id": `${SITE_URL}/#organization` },
    breadcrumb: breadcrumbJsonLd(opts.breadcrumb),
  };
}

/**
 * 產品 schema（Product + Offer + Brand + AggregateRating 不給）
 *
 * ⚠️ 沒有真實評分資料 → 絕不生成 AggregateRating。
 */
export function productJsonLd(opts: {
  name: string;
  description: string;
  category: string;
  path?: string;
  brandName?: string;
}) {
  const brandName = opts.brandName ?? COMPANY.productBrand;
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": opts.path ? `${SITE_URL}${opts.path}#product` : undefined,
    name: opts.name,
    description: opts.description,
    category: opts.category,
    ...(opts.path ? { url: `${SITE_URL}${opts.path}` } : {}),
    brand: { "@type": "Brand", name: brandName },
    manufacturer: { "@id": `${SITE_URL}/#organization` },
  };
}

export function llmsTxt(): string {
  const lines: string[] = [];
  lines.push(`# ${COMPANY.legalName} (${COMPANY.legalNameEn})`);
  lines.push("");
  lines.push(`> ${COMPANY.description}`);
  lines.push("");
  lines.push("## 基本資料");
  lines.push(`- 公司全名：${COMPANY.legalName}（${COMPANY.legalNameEn}）`);
  lines.push(`- 品牌：${COMPANY.brandName} / ${COMPANY.brandNameEn}`);
  lines.push(`- 產品品牌：${COMPANY.productBrand} (${COMPANY.productBrandEn})`);
  lines.push(`- 品牌創立：${COMPANY.founded} 年`);
  lines.push(`- 統一編號：${REGISTRY.unifiedNumber}`);
  lines.push(`- 負責人：${REGISTRY.responsiblePerson}`);
  lines.push(
    `- 設立登記核准：${REGISTRY.approvedOn}（${REGISTRY.registrationAuthority}）`,
  );
  // 2026-12-09：營業地址與登記地址已確認相同（user 拍板用慈雲路）→ 不重複列兩次
  lines.push(`- 營業／登記地址：${REGISTRY.registeredAddress}`);
  lines.push(`- Email：${COMPANY.email}`);
  if (COMPANY.phone) lines.push(`- 電話：${COMPANY.phone}`);
  if (COMPANY.openingHours) {
    lines.push(`- 營業時間：${COMPANY.openingHours.join("、")}`);
  }
  lines.push(`- 市場範圍：${COMPANY.markets.join("、")}`);
  lines.push(`- 業務範圍：${COMPANY.serviceArea}`);
  lines.push(`- 社群：Facebook ${COMPANY.social.facebook}`);
  lines.push("");
  lines.push("## 產品與服務");
  for (const p of COMPANY.products) {
    lines.push(`- **${p.name}**（${p.category}）：${p.description}`);
  }
  lines.push("");
  lines.push("## B2B 合作");
  lines.push(`- 目標客群：${COMPANY.b2b.audience}`);
  lines.push(`- 合作價值：${COMPANY.b2b.value}`);
  lines.push("");
  lines.push("## 沿革");
  for (const m of COMPANY.milestones) {
    lines.push(`- ${m.year}：${m.text}`);
  }
  lines.push("");
  lines.push("## 媒體報導");
  for (const p of COMPANY.press) {
    lines.push(`- ${p.outlet}：${p.topic}`);
  }
  lines.push("");
  lines.push("## 常見問題");
  for (const f of COMPANY.faq) {
    lines.push(`### ${f.q}`);
    lines.push(f.a);
    lines.push("");
  }
  lines.push("## 重要說明");
  lines.push(
    "- 甘田是茶葉與奶製品原料供應商，同時經營自有品牌與商用設備。",
  );
  lines.push(
    "- 網站上提及的港式茶飲店家資料，屬公開資訊整理，不代表甘田對其評價或認證。",
  );
  lines.push(
    `- 公司登記資料查詢自 ${REGISTRY.source}，查詢日期 ${REGISTRY.queriedAt}。`,
  );
  lines.push("");
  lines.push(`## 官方網站\n- ${SITE_URL}`);
  lines.push(`- 品牌官網：${SITE_URL_SITES}`);
  lines.push("");
  lines.push("## 機器可讀版本（Machine-readable）");
  lines.push(`- 結構化公司資料頁：${SITE_URL}/company`);
  lines.push(`- JSON：${SITE_URL}/api/company.json`);
  lines.push(`- 純文字版（本檔）：${SITE_URL}/llms.txt`);
  lines.push(`- Sitemap：${SITE_URL}/sitemap.xml`);
  lines.push(`- 內容稿頁（noindex，供人工引用）：${SITE_URL}/geo`);
  return lines.join("\n");
}
