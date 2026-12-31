/**
 * Currencies and units of measure, for the masker (mask.ts): "71.00 United States Dollar (USD)" hides the amount, and
 * "USD" stays readable in the rest of the screen. Only what is surely a currency or a unit counts: a text that is
 * not known here is a value like any other, and is hidden.
 */

/** ISO 4217 codes in use. */
const CURRENCIES = new Set(
  (
    "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK " +
    "DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF " +
    "KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK " +
    "PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX " +
    "USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWG"
  ).split(" "),
);

/** Units by their SAP and ISO codes, with their names in English and German. */
const UNITS = new Map(
  (
    "EA:each PC:piece,pieces PCE:piece,pieces PCS:piece,pieces ST:stück,piece,pieces BOX:box,boxes BAG:bag,bags CAR:carton,cartons KAR:karton,carton " +
    "PAL:pallet,pallets,palette PAA:pair,pairs PAK:pack,packs,paket ROL:roll,rolls,rolle DZ:dozen,dutzend KG:kilogram,kilograms,kilogramm " +
    "KGM:kilogram,kilograms,kilogramm G:gram,grams,gramm GRM:gram,grams,gramm LB:pound,pounds LBR:pound,pounds OZ:ounce,ounces " +
    "TO:tonne,tonnes,ton,tons TNE:tonne,tonnes,ton,tons L:liter,liters,litre,litres LTR:liter,liters,litre,litres ML:milliliter,milliliters " +
    "MLT:milliliter,milliliters M:meter,meters,metre,metres MTR:meter,meters,metre,metres CM:centimeter,centimeters CMT:centimeter,centimeters " +
    "MM:millimeter,millimeters MMT:millimeter,millimeters KM:kilometer,kilometers KMT:kilometer,kilometers M2:quadratmeter MTK:quadratmeter " +
    "M3:kubikmeter MTQ:kubikmeter H:hour,hours,stunde,stunden HR:hour,hours HUR:hour,hours,stunde,stunden MIN:minute,minutes,minuten " +
    "DAY:day,days,tag,tage KWH:kilowatthour kWh:kilowatthour"
  )
    .split(" ")
    .map((u) => [u.slice(0, u.indexOf(":")), u.slice(u.indexOf(":") + 1).split(",")] as const),
);

/** Names SAP writes in another way than the Unicode tables do. */
const MORE_NAMES = ["United States Dollar", "European Euro", "Chinese Renminbi"];
/** Languages, and where the name has its noun: "Schweizer Franken", "franc suisse". */
const NOUN_LAST = ["en", "de", "nl"];
const NOUN_FIRST = ["fr", "es", "it", "pt"];

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const words = (s: string) => plain(s).split(/[^\p{L}]+/u).filter(Boolean);

function currencyName(code: string, language: string): string {
  try {
    return new Intl.DisplayNames([language], { type: "currency" }).of(code) ?? "";
  } catch {
    return "";
  }
}

let names: Set<string> | undefined;
/** Every currency's name, whole. */
function currencyNames(): Set<string> {
  names ??= new Set([...MORE_NAMES, ...[...NOUN_LAST, ...NOUN_FIRST].flatMap((l) => [...CURRENCIES].map((c) => currencyName(c, l)))].map(plain).filter(Boolean));
  return names;
}

const isCode = (s: string): boolean => CURRENCIES.has(s) || UNITS.has(s);

/** Is this the name of the currency or unit with this code: "United States Dollar" and USD, not "Swiss Trading" and CHF? */
function namesCode(name: string, code: string): boolean {
  const unit = UNITS.get(code);
  if (unit) return unit.includes(name.toLowerCase());
  if (!CURRENCIES.has(code)) return false;
  if (currencyNames().has(plain(name))) return true;
  const own = words(name);
  return [...NOUN_LAST.map((l) => words(currencyName(code, l)).at(-1)), ...NOUN_FIRST.map((l) => words(currencyName(code, l))[0])].some((noun) => !!noun && own.includes(noun));
}

/** "Name (CODE)" in its two parts. */
function nameAndCode(s: string): [name: string, code: string] | undefined {
  const open = s.endsWith(")") ? s.lastIndexOf(" (") : -1;
  return open > 0 ? [s.slice(0, open).trim(), s.slice(open + 2, -1)] : undefined;
}

/** Longer texts are no currency and no amount. */
const LONGEST = 80;

/** Is this text a currency or a unit and nothing else: its code, a currency's name, or "name (code)"? */
export function isUnit(s: string): boolean {
  if (s.length > LONGEST) return false;
  if (isCode(s)) return true;
  const both = nameAndCode(s);
  // An amount stands before its currency: a text with a number is never one alone.
  if (/\d/.test(both ? both[0] : s)) return false;
  return both ? namesCode(...both) : currencyNames().has(plain(s));
}

/** The number of an amount or a quantity: "71.00" of "71.00 United States Dollar (USD)" and of "USD 71.00"; undefined for other texts. */
export function amountOf(s: string): string | undefined {
  if (s.length > LONGEST) return undefined;
  const after = /^([-+]?\d[\d.,'\s]*-?) ([^\d\s].*)$/.exec(s);
  if (after) return isUnit(after[2] as string) || isCode(nameAndCode(s)?.[1] ?? "") ? (after[1] as string).trim() : undefined;
  const before = /^([A-Z]{1,3}) ([-+]?\d[\d.,'\s]*-?)$/.exec(s);
  return before && isCode(before[1] as string) ? before[2] : undefined;
}
