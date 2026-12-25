import { PageShell } from "@/components/page-shell";
import { Reveal } from "@/components/reveal";

export const metadata = {
  title: "服務條款 | 甘田食品科技",
  description:
    "甘田食品科技股份有限公司服務條款。說明網站使用規則、產品訂購與經銷合作之權利義務,以及責任限制。",
};

const SECTIONS = [
  {
    no: "01",
    title: "適用範圍",
    body: "本條款適用於您使用甘田食品科技股份有限公司(以下簡稱「本公司」)所經營之網站 www.goodland-food.com 及其相關服務。本條款亦適用於您透過網站或 LINE、Facebook Messenger、Instagram 官方帳號與本公司之任何互動。當您使用本網站,即表示您同意遵守本條款。",
  },
  {
    no: "02",
    title: "帳號與使用資格",
    body: "本網站部分功能(例如洽詢表單、活動報名、經銷商申請)可能需要您提供聯絡資訊。您應確保所提供資訊為真實且準確,並妥善保管聯繫管道。若發現有冒用、盜用或提供不實資訊之情事,本公司保留拒絕提供相關服務之權利。本網站內容僅供瀏覽,不得用於任何違法用途或干擾網站正常運作。",
  },
  {
    no: "03",
    title: "產品資訊與訂購",
    body: "本網站所載產品規格、成分、容量、保存期限與價格等資訊,以訂購當下本公司於網站或往來信件中所提供者為準。部分產品可能因批次或季節因素而有適當之調整,本公司將於出貨前告知。產品出貨後之退換貨、保固與瑕疵處理,依隨貨所附之說明文件及適用法律規定辦理。",
  },
  {
    no: "04",
    title: "經銷與通路合作",
    body: "本公司歡迎通路與經銷商合作,相關合作條件(價格、獨家區域、最低採購量、退換貨、保密與終止條件)另以書面契約或雙方確認之訊息為準。於雙方尚未完成簽署前,任何口頭或線上溝通均不構成正式契約。通路商應遵守本公司產品標示、宣傳素材使用規範及食品安全相關規定。",
  },
  {
    no: "05",
    title: "智慧財產權",
    body: "本網站之商標、著作、圖像、文字、影音及版面設計等,均歸本公司或其他權利人所有,受智慧財產權相關法律保護。未經本公司事先書面同意,不得複製、散布、修改、公開傳播或用於商業用途。",
  },
  {
    no: "06",
    title: "免責聲明",
    body: "本網站內容依現況提供。本公司已盡合理努力確保資訊正確,但不保證內容完全無誤或即時更新。透過本網站或官方通訊管道所為之任何決策,請您自行判斷並承擔相關責任。本條款之任何部分若被認定無效,不影響其餘部分之效力。",
  },
  {
    no: "07",
    title: "條款變更與準據法",
    body: "本公司得依營運需要修訂本條款,並於本網站公告。修訂後自公告日起適用,已成立之契約不受影響。本條款之解釋與爭議處理,適用中華民國法律。本公司就本條款所生之爭議,願以臺北地方法院為第一審管轄法院。",
  },
];

export default function TermsPage() {
  return (
    <>
      <PageShell
        eyebrow="Terms · 服務條款"
        title={
          <>
            使用我們的
            <br />
            <span className="italic text-forest-700">服務與合作。</span>
          </>
        }
        subtitle="本條款說明您使用甘田食品科技股份有限公司網站與服務時,雙方之權利義務。生效日期:2026 年 12 月 25 日。"
      />

      <section className="pb-20">
        <div className="container-x">
          <div className="grid lg:grid-cols-12 gap-12">
            <div className="lg:col-span-4">
              <Reveal>
                <div className="sticky top-24 space-y-6">
                  <div className="text-xs uppercase tracking-[0.3em] text-forest-700 font-medium">
                    Contents · 目次
                  </div>
                  <ol className="space-y-2 text-sm">
                    {SECTIONS.map((s) => (
                      <li key={s.no}>
                        <a
                          href={`#s${s.no}`}
                          className="flex gap-3 text-ink-700 hover:text-forest-700 transition-colors"
                        >
                          <span className="text-forest-700/60 font-mono text-xs pt-0.5">
                            {s.no}
                          </span>
                          <span>{s.title}</span>
                        </a>
                      </li>
                    ))}
                  </ol>
                </div>
              </Reveal>
            </div>

            <div className="lg:col-span-8 space-y-12">
              {SECTIONS.map((s, i) => (
                <Reveal key={s.no} delay={Math.min(i * 0.05, 0.3)}>
                  <article id={`s${s.no}`} className="scroll-mt-24">
                    <div className="flex items-baseline gap-4 mb-4">
                      <span className="font-mono text-sm text-forest-700/60">{s.no}</span>
                      <h2 className="font-serif text-2xl md:text-3xl font-light leading-tight">
                        {s.title}
                      </h2>
                    </div>
                    <p className="text-ink-700 leading-loose pl-0 md:pl-10">{s.body}</p>
                  </article>
                </Reveal>
              ))}

              <Reveal>
                <div className="mt-16 pt-10 border-t border-ink-900/10">
                  <h2 className="font-serif text-2xl font-light mb-6">聯絡我們</h2>
                  <div className="grid sm:grid-cols-2 gap-6 text-sm leading-relaxed">
                    <div>
                      <div className="text-xs uppercase tracking-[0.2em] text-forest-700 font-medium mb-2">
                        公司名稱
                      </div>
                      <p>甘田食品科技股份有限公司</p>
                      <p className="text-ink-700">
                        (Goodland Food Technology Co., Ltd.)
                      </p>
                    </div>
                    <div>
                      <div className="text-xs uppercase tracking-[0.2em] text-forest-700 font-medium mb-2">
                        條款相關申訴
                      </div>
                      <p>電子郵件:hello@goodland-food.com</p>
                      <p className="text-ink-700">專人於收到後 7 個工作天內回覆</p>
                    </div>
                  </div>
                </div>
              </Reveal>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
