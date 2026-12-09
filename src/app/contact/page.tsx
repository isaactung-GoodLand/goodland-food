import type { Metadata } from "next";
import { Mail, MapPin, Building2, Globe } from "lucide-react";
import { PageShell } from "@/components/page-shell";
import { Reveal } from "@/components/reveal";
import { JsonLd } from "@/components/json-ld";
import { ContactForm } from "@/components/contact-form";
import { COMPANY, SITE_URL, webPageJsonLd } from "@/lib/company-facts";

/**
 * /contact — 聯絡合作
 *
 * 2026-12-09：這頁原本整個是 "use client"（表單需要 useState），
 * 但 "use client" 的檔案不能 export metadata → title/description 缺失、
 * canonical 繼承首頁。已把表單拆到 components/contact-form.tsx，
 * 這裡是 server component，metadata 與 JSON-LD 都能正常輸出。
 */
export const metadata: Metadata = {
  title: "聯絡甘田 — 經銷合作・團購客製・媒體邀訪",
  description:
    "聯絡甘田食品科技：經銷合作、團購客製、媒體邀訪與產品諮詢。歡迎品牌、店家與個人洽談。",
  alternates: { canonical: `${SITE_URL}/contact` },
  openGraph: {
    title: "聯絡甘田 — 經銷合作・團購客製・媒體邀訪",
    description: "經銷合作、團購客製、媒體邀訪與產品諮詢。",
    url: `${SITE_URL}/contact`,
  },
};

export default function ContactPage() {
  return (
    <>
      <JsonLd
        data={[
          webPageJsonLd({
            name: "聯絡甘田 — 經銷合作・團購客製・媒體邀訪",
            description:
              "聯絡甘田食品科技：經銷合作、團購客製、媒體邀訪與產品諮詢。歡迎品牌、店家與個人洽談。",
            path: "/contact",
            type: "ContactPage",
            breadcrumb: [
              { name: "首頁", path: "/" },
              { name: "聯絡甘田", path: "/contact" },
            ],
          }),
        ]}
      />

      <PageShell
        eyebrow="Contact · 聯絡合作"
        title={
          <>
            聊聊你的<br />
            <span className="italic text-forest-700">下一個想法。</span>
          </>
        }
        subtitle="經銷合作、團購客製、媒體邀訪 — 不論你是品牌、店家還是個人,我們都想聽聽看。"
      />

      <section className="py-16">
        <div className="container-x">
          <div className="grid lg:grid-cols-5 gap-12">
            <div className="lg:col-span-2 space-y-8">
              <Reveal>
                <div className="flex items-start gap-4">
                  <div className="w-10 h-10 rounded-xl bg-forest-50 flex items-center justify-center text-forest-700 shrink-0">
                    <Mail size={18} />
                  </div>
                  <div>
                    <div className="text-xs uppercase tracking-[0.25em] text-ink-500">Email</div>
                    <a
                      href="mailto:hello@goodland-food.com"
                      className="block mt-1 font-serif text-xl hover:text-forest-700 transition-colors"
                    >
                      hello@goodland-food.com
                    </a>
                  </div>
                </div>
              </Reveal>

              <Reveal delay={0.05}>
                <div className="flex items-start gap-4">
                  <div className="w-10 h-10 rounded-xl bg-forest-50 flex items-center justify-center text-forest-700 shrink-0">
                    <Building2 size={18} />
                  </div>
                  <div>
                    <div className="text-xs uppercase tracking-[0.25em] text-ink-500">
                      Company
                    </div>
                    <div className="mt-1 font-serif text-xl">甘田食品科技股份有限公司</div>
                    <div className="text-sm text-ink-500 mt-1">
                      Goodland Food Technology Co., Ltd.
                    </div>
                  </div>
                </div>
              </Reveal>

              <Reveal delay={0.1}>
                <div className="flex items-start gap-4">
                  <div className="w-10 h-10 rounded-xl bg-forest-50 flex items-center justify-center text-forest-700 shrink-0">
                    <MapPin size={18} />
                  </div>
                  <div>
                    <div className="text-xs uppercase tracking-[0.25em] text-ink-500">
                      Address
                    </div>
                    <div className="mt-1 font-serif text-xl">
                      {COMPANY.address
                        ? COMPANY.address.street
                        : "請以 Email 洽詢"}
                    </div>
                    {COMPANY.phone && (
                      <div className="text-sm text-ink-500 mt-1">
                        <a
                          href={`tel:${COMPANY.phone.replace(/-/g, "")}`}
                          className="hover:text-forest-700 transition-colors"
                        >
                          {COMPANY.phone}
                        </a>
                        {COMPANY.openingHours && (
                          <span>（營業時間 {COMPANY.openingHours.join("、")}）</span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </Reveal>

              <Reveal delay={0.15}>
                <div className="flex items-start gap-4">
                  <div className="w-10 h-10 rounded-xl bg-forest-50 flex items-center justify-center text-forest-700 shrink-0">
                    <Globe size={18} />
                  </div>
                  <div>
                    <div className="text-xs uppercase tracking-[0.25em] text-ink-500">
                      Markets
                    </div>
                    <div className="mt-1 font-serif text-xl">Taiwan · Hong Kong</div>
                    <div className="text-sm text-ink-500 mt-1">
                      業務範圍: 華語市場、東亞、東南亞
                    </div>
                  </div>
                </div>
              </Reveal>
            </div>

            <div className="lg:col-span-3">
              <Reveal delay={0.15}>
                <ContactForm />
              </Reveal>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
