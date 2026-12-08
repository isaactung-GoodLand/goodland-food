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

export const SITE_URL = "https://goodland-food.vercel.app";

export const COMPANY = {
  legalName: "甘田食品科技股份有限公司",
  legalNameEn: "Goodland Food Technology Co., Ltd.",
  brandName: "甘田",
  brandNameEn: "Goodland Food Tech",
  productBrand: "三點三",
  productBrandEn: "3:30",
  slogan: "讓你甘甜",
  founded: "2017",
  description:
    "甘田食品科技是一家專注港式茶飲文化的食品科技公司。從進口斯里蘭卡茶葉與立陶宛奶製品起家，發展自有品牌「三點三」拼配茶、立陶宛淡奶，以及全球首創的快速煮茶機。",
  email: "hello@goodland-food.com",
  /** 尚未提供 → null */
  phone: null as string | null,
  address: null as {
    street: string;
    addressLocality: string;
    addressRegion: string;
    postalCode: string | null;
    addressCountry: string;
  } | null,
  openingHours: null as string[] | null,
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

/** llms.txt 內容（純文字，給 AI 讀） */
export function llmsTxt(): string {
  const lines: string[] = [];
  lines.push(`# ${COMPANY.legalName} (${COMPANY.legalNameEn})`);
  lines.push("");
  lines.push(`> ${COMPANY.description}`);
  lines.push("");
  lines.push("## 基本資料");
  lines.push(`- 品牌：${COMPANY.brandName} / ${COMPANY.brandNameEn}`);
  lines.push(`- 產品品牌：${COMPANY.productBrand} (${COMPANY.productBrandEn})`);
  lines.push(`- 成立年份：${COMPANY.founded}`);
  lines.push(`- Email：${COMPANY.email}`);
  if (COMPANY.phone) lines.push(`- 電話：${COMPANY.phone}`);
  if (COMPANY.address) {
    lines.push(
      `- 地址：${COMPANY.address.street}, ${COMPANY.address.addressLocality} ${COMPANY.address.addressRegion} ${COMPANY.address.postalCode ?? ""}`.trim(),
    );
  } else {
    lines.push("- 地址：公司尚未公開（請以聯絡頁面洽詢）");
  }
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
  lines.push("## 重要說明");
  lines.push(
    "- 甘田是茶葉與奶製品原料供應商，同時經營自有品牌與商用設備。",
  );
  lines.push(
    "- 網站上提及的港式茶飲店家資料，屬公開資訊整理，不代表甘田對其評價或認證。",
  );
  lines.push("");
  lines.push(`## 官方網站\n- ${SITE_URL}`);
  lines.push(`- 品牌官網：https://www.goodland-food.com`);
  return lines.join("\n");
}
