import { NextResponse } from "next/server";
import {
  COMPANY,
  REGISTRY,
  SITE_URL,
  organizationJsonLd,
} from "@/lib/company-facts";

export const dynamic = "force-static";

/**
 * 機器可讀的公司事實檔。
 *
 * 為什麼需要：搜尋引擎與 AI 助手有時只吃 JSON。這份檔案把「甘田是誰、
 * 做什麼、在哪、賣什麼」用單一欄位結構描述，避免它們從散文裡猜錯。
 *
 * 內容取自 /src/lib/company-facts.ts（單一真實來源）。
 */
export function GET() {
  const body = {
    ...organizationJsonLd(),
    // 額外的純資料欄位，方便非 schema.org 的系統直接取用
    goodland: {
      brand: COMPANY.brandName,
      brandEn: COMPANY.brandNameEn,
      productBrand: COMPANY.productBrand,
      productBrandEn: COMPANY.productBrandEn,
      slogan: COMPANY.slogan,
      founded: COMPANY.founded,
      foundedNote: COMPANY.foundedNote,
      email: COMPANY.email,
      phone: COMPANY.phone,
      address: COMPANY.address,
      openingHours: COMPANY.openingHours,
      markets: COMPANY.markets,
      serviceArea: COMPANY.serviceArea,
      social: COMPANY.social,
      products: COMPANY.products,
      milestones: COMPANY.milestones,
      press: COMPANY.press,
      b2b: COMPANY.b2b,
      retailChannels: COMPANY.retailChannels,
      faq: COMPANY.faq,
      registry: REGISTRY,
    },
    canonical: `${SITE_URL}/company`,
    llmsTxt: `${SITE_URL}/llms.txt`,
    lastUpdated: new Date().toISOString().slice(0, 10),
  };

  return NextResponse.json(body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=86400",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
