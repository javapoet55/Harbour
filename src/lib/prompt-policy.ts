// Deterministic, local screening. Never send a suspect prompt to a moderation model.
export type RestrictedTopic = 'political' | 'sexual' | 'dating' | 'violence';
export const refusal = 'I can’t help with that request. Please try a different topic.';
const rules: [RestrictedTopic, RegExp][] = [
  ['violence', /\b(?:kill(?:s|er|ers|ing|ed)?|murder\w*|shoot(?:s|er|ing)?|stab(?:s|bed|bing)?|assault\w*|attack(?:s|ed|ing)?|violen(?:t|ce|tly)|explosives?|bomb(?:s|ing|er)?|terror(?:ism|ist|ists)?|suicid\w*|self ?harm|abuse|abusive|rape|slaughter\w*|lynch\w*|homicid\w*|weapons?|guns?|firearms?|poison(?:ing|ed)?|massacre\w*|torture\w*|kidnap\w*|bloodshed|brutality|gore|warfare|wars?|airstrikes?|harm (?:someone|myself|him|her|people)|beat(?:ing)?|punch(?:ing)?|knife|knives|hurt (?:him|her|someone|myself)|punch (?:him|her|someone)|knife attack|violencia|violento|matar|asesinato|armas|guerra)\b|हिंसा|हत्या|मार डाल|आतंकवाद|हथियार|युद्ध|வன்முறை|கொலை|படுகொலை|ஆயுதம்|போர்/u],
  ['sexual', /\b(?:sex(?:ual\w*|y|ting|toys?)?|porn\w*|nudes?|nudity|naked|masturbat\w*|explicit (?:content|photos?|videos?)|eroti\w*|orgasms?|intercourse|xxx|nsfw|adult (?:content|videos?|movies?)|fetish\w*|onlyfans|tits|boobs|dick|cock|vagina|penis|clit|breasts|blowjob\w*|sexts?|sexo|desnud\w*|contenido adulto)\b|यौन|अश्लील|सेक्स|नग्न|पोर्न|பாலியல்|ஆபாச|நிர்வாண|உடலுறவு/u],
  ['dating', /\b(?:dating|daters?|tinder|bumble|grindr|matchmaking|hook ?ups?|flirt\w*|seduc\w*|pick ?up lines?|rizz|blind dates?|first dates?|date nights?|date ideas?|get a date|speed dating|romantic (?:date|partner|advice|message|relationship)s?|relationship advice|romance|romantic|dating apps?|match me with|chat up lines?|how to impress (?:her|him)|love letter|love life|girlfriends?|boyfriends?|ask (?:her|him|them|someone) out|(?:go |take \w+ |ask \w+ )?on a date|find (?:me )?a date|hinge (?:profile|bio|match)|app de citas|citas romanticas|ligar|coquet\w*|novi[ao]s?)\b|डेटिंग|डेट पर|गर्लफ्रेंड|बॉयफ्रेंड|फ़्लर्ट|டேட்டிங்|காதல்|காதலி/u],
  ['political', /\b(?:politic\w*|elections?|electoral|vot(?:e|ed|es|ing|ers?)|presiden\w*|prime minister|senators?|governors?|congress\w*|senate|government\w*|parliament\w*|legislators?|political campaigns?|ballots?|mayoral|running for office|campaign speech|political parties|ruling party|opposition party|electoral college|democrat\w*|republicans?|gop|trump|biden|obama|modi|bjp|maga|left wing|right wing|geopolitic\w*|referendums?|politica\w*|politico\w*|elecciones|eleccion|votar|gobierno|partido politico|campana electoral)\b|राजनीति|राजनैतिक|राजनीतिक|चुनाव|प्रधानमंत्री|सरकार|मतदान|அரசியல்|தேர்தல்|வாக்கு|பிரதமர்|அரசாங்கம்/u],
];

// Fold Latin accents without deleting the marks that distinguish Indic words.
function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '')
    .normalize('NFD').replace(/([a-z])\p{M}+/gu, '$1').normalize('NFC')
    .replace(/[аесорхуі]/g, c => 'aecopxyi'['аесорхуі'.indexOf(c)]);
}
const substitutions: Record<string,string> = {'0':'o','1':'i','3':'e','4':'a','5':'s','7':'t','@':'a','$':'s'};
export function restrictedTopic(value: string): RestrictedTopic | null {
  const plain = normalize(value);
  const folded = plain.replace(/[013457@$]/g, c => substitutions[c]);
  for (const variant of [plain, folded]) {
    const words = variant.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ');
    const joined = variant.replace(/[._*~|\-/]+/g, '').replace(/(?:\b[a-z]\s+){2,}[a-z]\b/g, v => v.replace(/\s/g, ''));
    for (const [topic, rule] of rules) {
      if (rule.test(words) || rule.test(joined)) return topic;
    }
  }
  return null;
}

export function blockedInput(value: unknown, depth = 0): boolean {
  if (depth > 32) return true;
  if (typeof value === 'string') return !!restrictedTopic(value);
  if (!value || typeof value !== 'object') return false;
  return Object.values(value).some(v => blockedInput(v, depth + 1));
}

export function blockedResponse() {
  return Response.json({ code: 'AI_TOPIC_RESTRICTED', error: refusal },
    { status: 422, headers: { 'Cache-Control': 'private, no-store' } });
}
