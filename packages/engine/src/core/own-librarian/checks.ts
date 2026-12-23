// Checks without a model: the numbers a text holds or says in words, and which language a call is in.

import { D, LETTER, lstrip } from "./py.ts";

const THOUSANDS = new RegExp(`(?<=${D})[ ,.\\u00a0](?=${D}{3}(?!${D}))`, "gu");
const DIGITS = new RegExp(`${D}+`, "gu");

/** Every run of digits in a text, without leading zeros, with thousands joined ("1 500", "18,000" are 1500, 18000). */
export function digitGroups(text: string): Set<string> {
  const joined = text.replace(THOUSANDS, "");
  return new Set([...(text.match(DIGITS) ?? []), ...(joined.match(DIGITS) ?? [])].map((group) => lstrip(group, "0") || "0"));
}

// Numbers as people say them, so "fifteen k" in a capture allows "15 km" in a plan, and "сто сорок два" allows 142.
// English words whole; stems for the two Cyrillic languages, longest first.
const SPOKEN_EN = new Map<string, number>([
  ["one", 1], ["two", 2], ["three", 3], ["four", 4], ["five", 5], ["six", 6], ["seven", 7], ["eight", 8], ["nine", 9], ["ten", 10],
  ["eleven", 11], ["twelve", 12], ["thirteen", 13], ["fourteen", 14], ["fifteen", 15], ["sixteen", 16], ["seventeen", 17],
  ["eighteen", 18], ["nineteen", 19], ["twenty", 20], ["thirty", 30], ["forty", 40], ["fifty", 50], ["sixty", 60], ["seventy", 70],
  ["eighty", 80], ["ninety", 90], ["hundred", 100], ["thousand", 1000], ["first", 1], ["second", 2], ["third", 3], ["fifth", 5],
  ["eighth", 8], ["ninth", 9], ["twelfth", 12], ["twentieth", 20], ["thirtieth", 30], ["half", 30], ["quarter", 15], ["a", 1],
]);
// In order: the first stem a word starts with gives its number.
const SPOKEN_CYR: ReadonlyArray<readonly [string, number]> = [
  ["одиннадцат", 11], ["одинадцят", 11], ["двенадцат", 12], ["дванадцят", 12], ["тринадцат", 13], ["тринадцят", 13],
  ["четырнадцат", 14], ["чотирнадцят", 14], ["пятнадцат", 15], ["п'ятнадцят", 15], ["шестнадцат", 16], ["шістнадцят", 16],
  ["семнадцат", 17], ["сімнадцят", 17], ["восемнадцат", 18], ["вісімнадцят", 18], ["девятнадцат", 19], ["дев'ятнадцят", 19],
  ["двадцат", 20], ["двадцят", 20], ["тридцат", 30], ["тридцят", 30], ["сорок", 40], ["пятьдесят", 50], ["пятидесят", 50],
  ["п'ятдесят", 50], ["шестьдесят", 60], ["шестидесят", 60], ["шістдесят", 60], ["семьдесят", 70], ["семидесят", 70],
  ["сімдесят", 70], ["восемьдесят", 80], ["восьмидесят", 80], ["вісімдесят", 80], ["девяност", 90], ["дев'яност", 90],
  ["двести", 200], ["двісті", 200], ["двухсот", 200], ["триста", 300], ["трехсот", 300], ["четыреста", 400], ["чотириста", 400],
  ["пятьсот", 500], ["п'ятсот", 500], ["шестьсот", 600], ["шістсот", 600], ["семьсот", 700], ["сімсот", 700],
  ["восемьсот", 800], ["вісімсот", 800], ["девятьсот", 900], ["дев'ятсот", 900], ["тысяч", 1000], ["тисяч", 1000], ["тыщ", 1000],
  ["полтор", 1500], ["півтор", 1500],
  ["десят", 10], ["девят", 9], ["дев'ят", 9], ["восем", 8], ["восьм", 8], ["вісім", 8], ["сем", 7], ["седьм", 7], ["сім", 7], ["сьом", 7],
  ["шест", 6], ["шіст", 6], ["пят", 5], ["п'ят", 5], ["четыр", 4], ["четверт", 4], ["четвёрт", 4], ["чотир", 4], ["трет", 3],
  ["втор", 2], ["друг", 2], ["перв", 1], ["перш", 1],
];
const SPOKEN_CYR_WHOLE = new Map<string, number>([
  ["сто", 100], ["ста", 100], ["два", 2], ["две", 2], ["дві", 2], ["двух", 2], ["двох", 2], ["три", 3], ["трех", 3], ["трёх", 3],
  ["трьох", 3], ["один", 1], ["одна", 1], ["одно", 1], ["одного", 1], ["одну", 1], ["пол", 30], ["пів", 30], ["тыс", 1000], ["тис", 1000],
]);
const MONTHS: ReadonlyArray<readonly string[]> = [
  ["jan", "янв", "січ"], ["feb", "фев", "лют"], ["mar", "мар", "берез"], ["apr", "апр", "квіт"], ["may", "ма", "трав"],
  ["jun", "июн", "черв"], ["jul", "июл", "лип"], ["aug", "авг", "серп"], ["sep", "сен", "верес"], ["oct", "окт", "жовт"],
  ["nov", "ноя", "листопад"], ["dec", "дек", "груд"],
];
const SAID_WORD = new RegExp(`${LETTER}+(?:'${LETTER}+)?`, "gu");

function spokenValue(word: string): number | null {
  const english = SPOKEN_EN.get(word) ?? (word.endsWith("th") ? SPOKEN_EN.get(word.slice(0, -2)) : undefined);
  if (english !== undefined) return english;
  return SPOKEN_CYR_WHOLE.get(word) ?? SPOKEN_CYR.find(([stem]) => word.startsWith(stem))?.[1] ?? null;
}

/**
 * The numbers a text says in words, with what neighbours make together ("twenty five" 25, "три тысячи" 3000), and the
 * numbers of the months it names. Generous on purpose: it only has to explain a number, not to parse one.
 */
export function spokenNumbers(text: string): Set<string> {
  const found = new Set<string>();
  let run: number[] = [];
  for (const word of [...(text.toLowerCase().replaceAll("’", "'").match(SAID_WORD) ?? []), ""]) {
    MONTHS.forEach((stems, index) => {
      if (stems.some((stem) => word.startsWith(stem) && Array.from(word).length >= 3)) found.add(String(index + 1));
    });
    const value = word ? spokenValue(word) : null;
    if (value !== null) {
      run.push(value);
      continue;
    }
    for (let start = 0; start < run.length; start++) {
      let total = 0;
      for (const part of run.slice(start, start + 5)) {
        // "three thousand" multiplies, "one hundred forty two" adds.
        total = (part === 100 || part === 1000) && total > 0 && total < part ? total * part : total + part;
        found.add(String(total));
      }
    }
    run = [];
  }
  return found;
}

const CYRILLIC = /[Ѐ-ӿ]/gu;
const LATIN = /[A-Za-z]/g;
// Letters Ukrainian has and Russian lacks, and the other way round.
const ONLY_UK = /[іїєґІЇЄҐ]/gu;
const ONLY_RU = /[ыэъёЫЭЪЁ]/gu;
const UK_WORDS = new Set(
  ("треба що це як але вже від та й бо дуже сьогодні мені мене він вона вони був була було буде є ще також тільки " +
    "тиждень завтра вчора потрібно зробити коли якщо чи або їх його її ми ти ні так де тут там щоб після перед між " +
    "хочу можна навіть майже разом знову зараз потім тому цей ця ці той").split(" "),
);
const RU_WORDS = new Set(
  ("что это как или уже нужно надо сегодня очень если когда был была было будет есть ещё еще тоже только меня мне " +
    "он она они неделя завтра вчера сделать их его её мы ты нет да где тут там чтобы после перед между хочу можно " +
    "даже почти вместе снова сейчас потом поэтому этот эта эти тот и но от").split(" "),
);
const WORDS = new RegExp(`${LETTER}+`, "gu");

const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;

/** A guess at en, ru or uk. "cyrillic" when a text is in that script and too short to tell which of the two. */
export function language(text: string): "en" | "ru" | "uk" | "cyrillic" {
  const cyrillic = count(text, CYRILLIC);
  const latin = count(text, LATIN);
  if ((cyrillic + latin ? cyrillic / (cyrillic + latin) : 0) < 0.5) return "en";
  const words = text.toLowerCase().match(WORDS) ?? [];
  const uk = count(text, ONLY_UK) + 2 * words.filter((word) => UK_WORDS.has(word) && !RU_WORDS.has(word)).length;
  const ru = count(text, ONLY_RU) + 2 * words.filter((word) => RU_WORDS.has(word) && !UK_WORDS.has(word)).length;
  return uk > ru ? "uk" : ru > uk ? "ru" : "cyrillic";
}
