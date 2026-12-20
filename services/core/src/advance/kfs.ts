/**
 * Key Fact Statement, rendered from fixed text.
 *
 * The language model never writes or paraphrases the KFS. The server renders
 * these templates with the offer's numbers, hashes the exact text, and the
 * phone plays it verbatim. The agent is only told that it has been played.
 *
 * PROTOTYPE: the lender, its fee and its grievance officer are a MOCK lender's
 * illustrative terms, not any real lender's.
 */
import { createHash } from 'node:crypto';

export const KFS_VERSION = 'KFS-MOCK-2026-12-v2';

/** Look-up period: days after disbursal in which the loan can be returned with no fee. */
export const LOOKUP_DAYS = 1;

export const CONSENT_NOTICE_VERSION = 'CREDIT-SHARE-WITH-LENDER-v1';

/** Fixed notice read before the CREDIT consent is asked for. Never model-written. */
export function consentNotice(language: string): { text: string; language: 'hi' | 'en'; version: string } {
  const en = language.startsWith('en');
  return {
    version: CONSENT_NOTICE_VERSION,
    language: en ? 'en' : 'hi',
    text: en
      ? 'To offer you an advance, Shramik Setu will share your days worked and wages earned this month with the lender. Nothing else is shared. You can withdraw this consent at any time. Do you agree? Please say yes or no.'
      : 'एडवांस देने के लिए श्रमिक सेतु आपके इस महीने के काम के दिन और कमाई ऋणदाता के साथ साझा करेगा। इसके अलावा कुछ साझा नहीं होगा। आप यह सहमति कभी भी वापस ले सकते हैं। क्या आप सहमत हैं? हाँ या ना बोलिए।',
  };
}

export interface KfsTerms {
  lenderName: string;
  amountRupees: number;
  feeRupees: number;
  repayRupees: number;
  dueDate: string; // YYYY-MM-DD
  tenureDays: number;
  aprPercent: number;
}

function hiDate(iso: string): string {
  const [y = 1970, m = 1, d = 1] = iso.split('-').map(Number);
  const months = ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त',
    'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];
  return `${d} ${months[m - 1]} ${y}`;
}

const TEMPLATES: Record<'hi' | 'en', (t: KfsTerms) => string> = {
  hi: (t) =>
    [
      `मुख्य तथ्य विवरण। यह ऋण ${t.lenderName} दे रहा है, श्रमिक सेतु नहीं।`,
      `ऋण की रक़म ${t.amountRupees} रुपये।`,
      `शुल्क ${t.feeRupees} रुपये। इसके अलावा कोई ब्याज या छुपा शुल्क नहीं।`,
      `कुल चुकाना है ${t.repayRupees} रुपये, ${hiDate(t.dueDate)} को, यानी ${t.tenureDays} दिन में।`,
      `सालाना दर के हिसाब से यह ${t.aprPercent} प्रतिशत है।`,
      `पैसा आपके अपने बैंक खाते से ऑटोपे से कटेगा, आपकी मज़दूरी आने के बाद। मज़दूरी से कोई कटौती नहीं होगी।`,
      `पैसा मिलने के ${LOOKUP_DAYS} दिन के अंदर आप पूरी रक़म लौटाकर ऋण बंद कर सकते हैं, तब कोई शुल्क नहीं लगेगा।`,
      `कोई शिकायत हो तो इसी ऐप में दर्ज करें।`,
      `यह विवरण आपके ऐप में "मेरा ऋण" में हमेशा रहेगा।`,
    ].join(' '),
  en: (t) =>
    [
      `Key Fact Statement. This loan is from ${t.lenderName}, not from Shramik Setu.`,
      `Loan amount: ${t.amountRupees} rupees.`,
      `Fee: ${t.feeRupees} rupees. No interest or other charges.`,
      `Total to repay: ${t.repayRupees} rupees on ${t.dueDate}, in ${t.tenureDays} days.`,
      `As an annual rate, this is ${t.aprPercent} percent.`,
      `It is collected by Autopay from your own bank account after your wages arrive. Nothing is deducted from your wages.`,
      `Within ${LOOKUP_DAYS} day of receiving the money you may return the full amount and close the loan with no fee.`,
      `For any complaint, raise it in this app.`,
      `This statement stays in your app under "My loan".`,
    ].join(' '),
};

export function renderKfs(terms: KfsTerms, language: string): { text: string; language: 'hi' | 'en'; sha256: string } {
  // Bhojpuri speakers hear the Hindi KFS: a statutory text must not be machine-translated.
  const lang: 'hi' | 'en' = language.startsWith('en') ? 'en' : 'hi';
  const text = TEMPLATES[lang](terms);
  const sha256 = createHash('sha256').update(`${KFS_VERSION}\n${text}`).digest('hex');
  return { text, language: lang, sha256 };
}
