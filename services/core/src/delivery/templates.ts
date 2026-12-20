/**
 * OTP message templates.
 *
 * Two channels, six languages, and the two are written differently on purpose.
 *
 * SMS is read. Voice is HEARD, usually once, often on a speakerphone in the
 * noise of a site, by someone who is writing the digits on their hand. So the
 * voice script:
 *
 *   - says the digits ONE AT A TIME, not as a number ("four, two, seven ...",
 *     never "four hundred and twenty-seven")
 *   - repeats the whole code twice, with a pause between
 *   - leads with who is calling, because an unknown number is usually ignored
 *   - carries the warning at the end, when the listener has the digits already
 *
 * The corridor languages come first because the pilot corridor is
 * Bihar / Eastern UP to Delhi-NCR. Bhojpuri and Maithili are first languages
 * for a large share of that workforce and are rarely offered to them.
 */

export type LanguageCode = 'hi-IN' | 'en-IN' | 'bho-IN' | 'mai-IN' | 'bn-IN' | 'or-IN';

export interface SmsTemplate {
  /** DLT-registered template id. TRAI requires this for transactional SMS. */
  dltTemplateId: string;
  /** Body with a single {code} placeholder. Must match the registered text. */
  body: string;
}

/**
 * The name of the single variable in every registered SMS template.
 *
 * Under DLT the body is registered with the carrier and the sender supplies
 * only variable VALUES at send time. Register each template below with exactly
 * one variable under this name — if the registered name differs, the carrier
 * substitutes nothing and the worker gets an SMS with a blank where the code
 * should be.
 */
export const SMS_VARIABLE = 'code';

/**
 * SMS templates.
 *
 * ⚠ The `dltTemplateId` values are PLACEHOLDERS. Transactional SMS in India
 * must match a template registered on a DLT platform against the sender's
 * entity id, and an unregistered template is silently dropped by the carrier —
 * which looks exactly like a worker "not getting the OTP". Register each
 * template and replace these ids before any pilot.
 *
 * Non-Latin bodies are sent as unicode SMS, which is 70 characters per part.
 * Each body below is kept within that so a code never arrives split in two.
 */
export const SMS_TEMPLATES: Record<LanguageCode, SmsTemplate> = {
  'en-IN': {
    dltTemplateId: 'DLT_PLACEHOLDER_EN',
    body: '{code} is your Shramik Setu code. Valid 5 minutes. Do not share it with anyone.',
  },
  'hi-IN': {
    dltTemplateId: 'DLT_PLACEHOLDER_HI',
    body: '{code} आपका श्रमिक सेतु कोड है। 5 मिनट वैध। किसी को न बताएं।',
  },
  'bho-IN': {
    dltTemplateId: 'DLT_PLACEHOLDER_BHO',
    body: '{code} रउआ के श्रमिक सेतु कोड बा। 5 मिनट ले चली। केहू के मत बताईं।',
  },
  'mai-IN': {
    dltTemplateId: 'DLT_PLACEHOLDER_MAI',
    body: '{code} अहाँक श्रमिक सेतु कोड अछि। 5 मिनट धरि वैध। केओ केँ नै कहू।',
  },
  'bn-IN': {
    dltTemplateId: 'DLT_PLACEHOLDER_BN',
    body: '{code} আপনার শ্রমিক সেতু কোড। ৫ মিনিট বৈধ। কাউকে জানাবেন না।',
  },
  'or-IN': {
    dltTemplateId: 'DLT_PLACEHOLDER_OR',
    body: '{code} ଆପଣଙ୍କ ଶ୍ରମିକ ସେତୁ କୋଡ୍। ୫ ମିନିଟ୍ ବୈଧ। କାହାକୁ କୁହନ୍ତୁ ନାହିଁ।',
  },
};

/**
 * Voice scripts.
 *
 * `{spaced}` is the code with each digit separated, so the TTS engine reads
 * digits individually rather than as a quantity. The code is spoken twice.
 */
export const VOICE_TEMPLATES: Record<LanguageCode, string> = {
  'en-IN':
    'Namaste. This is a call from Shramik Setu. ' +
    'Your code is {spaced}. ' +
    'Again, your code is {spaced}. ' +
    'This code is valid for five minutes. Please do not share it with anyone.',

  'hi-IN':
    'नमस्ते। यह श्रमिक सेतु की ओर से कॉल है। ' +
    'आपका कोड है {spaced}। ' +
    'दोबारा सुनिए, आपका कोड है {spaced}। ' +
    'यह कोड पाँच मिनट तक चलेगा। कृपया किसी को न बताएं।',

  'bho-IN':
    'नमस्ते। ई श्रमिक सेतु के तरफ से फोन बा। ' +
    'रउआ के कोड बा {spaced}। ' +
    'फेर से सुनीं, रउआ के कोड बा {spaced}। ' +
    'ई कोड पाँच मिनट ले चली। केहू के मत बताईं।',

  'mai-IN':
    'प्रणाम। ई श्रमिक सेतु दिस सँ फोन अछि। ' +
    'अहाँक कोड अछि {spaced}। ' +
    'फेर सुनू, अहाँक कोड अछि {spaced}। ' +
    'ई कोड पाँच मिनट धरि चलत। कृपया केओ केँ नै कहू।',

  'bn-IN':
    'নমস্কার। এটি শ্রমিক সেতু থেকে ফোন। ' +
    'আপনার কোড {spaced}। ' +
    'আবার শুনুন, আপনার কোড {spaced}। ' +
    'এই কোড পাঁচ মিনিট বৈধ। অনুগ্রহ করে কাউকে জানাবেন না।',

  'or-IN':
    'ନମସ୍କାର। ଏହା ଶ୍ରମିକ ସେତୁ ଠାରୁ ଫୋନ୍। ' +
    'ଆପଣଙ୍କ କୋଡ୍ {spaced}। ' +
    'ପୁନର୍ବାର ଶୁଣନ୍ତୁ, ଆପଣଙ୍କ କୋଡ୍ {spaced}। ' +
    'ଏହି କୋଡ୍ ପାଞ୍ଚ ମିନିଟ୍ ବୈଧ। ଦୟାକରି କାହାକୁ କୁହନ୍ତୁ ନାହିଁ।',
};

/** Insert a separator between digits so TTS reads them individually. */
export function spaceDigits(code: string, separator = ' '): string {
  return code.split('').join(separator);
}

export function renderSms(
  language: LanguageCode,
  code: string,
): SmsTemplate & { rendered: string; variables: Record<string, string> } {
  const tpl = SMS_TEMPLATES[language] ?? SMS_TEMPLATES['hi-IN'];
  return {
    ...tpl,
    // What the recipient should end up seeing. Used by the console provider
    // and by the single-part length test — NOT sent to an Indian carrier,
    // which substitutes into the registered body itself.
    rendered: tpl.body.replace(/\{code\}/g, code),
    variables: { [SMS_VARIABLE]: code },
  };
}

/**
 * How many SMS parts a rendered body occupies.
 *
 * Every non-Latin body here is UCS-2, which is 70 characters in a single part
 * and 67 per part once concatenated. A code that arrives split across two
 * messages, out of order, is a support call from someone standing at a site
 * gate — so the templates are length-tested rather than eyeballed.
 */
const GSM7 =
  /^[A-Za-z0-9 \r\n@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\[~\]|€]*$/;

export function smsPartCount(rendered: string): number {
  const isGsm7 = GSM7.test(rendered);
  // Codepoints outside the BMP take two UCS-2 units.
  const units = [...rendered].reduce(
    (n, ch) => n + ((ch.codePointAt(0) ?? 0) > 0xffff ? 2 : 1),
    0,
  );
  const single = isGsm7 ? 160 : 70;
  const concatenated = isGsm7 ? 153 : 67;
  return units <= single ? 1 : Math.ceil(units / concatenated);
}

export function renderVoice(language: LanguageCode, code: string): string {
  const tpl = VOICE_TEMPLATES[language] ?? VOICE_TEMPLATES['hi-IN'];
  // A comma between digits makes most TTS engines pause briefly, which is the
  // difference between a listener catching the code and asking for it again.
  return tpl.replace(/\{spaced\}/g, spaceDigits(code, ', '));
}

/**
 * Which channel should be tried first.
 *
 * The worker's own preference wins. Otherwise voice is chosen for the
 * languages whose speakers are least likely to read a script fluently —
 * a default that favours reaching the person over saving a rupee.
 */
export function preferredChannel(
  language: LanguageCode,
  explicitPreference?: 'SMS' | 'VOICE',
): 'SMS' | 'VOICE' {
  if (explicitPreference) return explicitPreference;
  if (language === 'bho-IN' || language === 'mai-IN') return 'VOICE';
  return 'SMS';
}
