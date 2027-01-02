// Replaces Intl.NumberFormat and Number.prototype.toLocaleString(locale, options).
// Plain ECMAScript. Delete the locales you do not need.

// group: thousands separator, decimal: decimal separator, minGroup: digits needed
// before the first separator, currency: where the symbol goes ("before", "beforeSpace", "after").
const NUMBER_LOCALES = {
  "en-US": { group: ",", decimal: ".", minGroup: 1, currency: "before" },
  "en-GB": { group: ",", decimal: ".", minGroup: 1, currency: "before" },
  "de-DE": { group: ".", decimal: ",", minGroup: 1, currency: "after" },
  "fr-FR": { group: "\u202f", decimal: ",", minGroup: 1, currency: "after" },
  "es-ES": { group: ".", decimal: ",", minGroup: 2, currency: "after" },
  "it-IT": { group: ".", decimal: ",", minGroup: 2, currency: "after" },
  "nl-NL": { group: ".", decimal: ",", minGroup: 1, currency: "beforeSpace" },
  "pt-BR": { group: ".", decimal: ",", minGroup: 1, currency: "beforeSpace" },
  "pl-PL": { group: "\u00a0", decimal: ",", minGroup: 2, currency: "after" },
  "da-DK": { group: ".", decimal: ",", minGroup: 1, currency: "after" },
  "tr-TR": { group: ".", decimal: ",", minGroup: 1, currency: "before" },
};

// Rounds half away from zero on the decimal digits, as Intl does (1.005 -> "1.01").
// Works on the text of the number: toFixed alone gives "1.00", and is off by a cent
// for large amounts.
function roundToDigits(value, maxDigits) {
  const [mantissa, exponent] = String(value).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const extra = fraction.length - Number(exponent || 0) - maxDigits; // digits to cut off
  const digits = (whole + fraction).padStart(extra + 1, "0");

  let scaled = BigInt(extra > 0 ? digits.slice(0, -extra) : digits + "0".repeat(-extra));
  if (extra > 0 && digits[digits.length - extra] >= "5") scaled += BigInt(1);

  const text = String(scaled).padStart(maxDigits + 1, "0");
  const point = text.length - maxDigits;
  return text.slice(0, point) + "." + text.slice(point);
}

// options: minDigits and maxDigits are the fraction digits (default 0 and 3, as in Intl).
function formatNumber(value, locale, options) {
  const rules = NUMBER_LOCALES[locale];
  if (!rules) throw new Error("No number rules for locale " + locale);
  const isMissing = value === null || value === undefined || String(value).trim() === "";
  const number = isMissing ? NaN : Number(value);
  if (!Number.isFinite(number) || Math.abs(number) >= 1e15) {
    throw new Error("Cannot format " + value + " as a number");
  }

  const settings = options || {};
  const minDigits = settings.minDigits === undefined ? 0 : settings.minDigits;
  const maxDigits = settings.maxDigits === undefined ? Math.max(3, minDigits) : settings.maxDigits;

  let [whole, fraction = ""] = roundToDigits(Math.abs(number), maxDigits).split(".");
  while (fraction.length > minDigits && fraction.endsWith("0")) {
    fraction = fraction.slice(0, -1);
  }
  if (whole.length >= 3 + rules.minGroup) {
    whole = whole.replace(/\B(?=(\d{3})+$)/g, rules.group);
  }

  const isNegative = number < 0 || Object.is(number, -0);
  return (isNegative ? "-" : "") + whole + (fraction ? rules.decimal + fraction : "");
}

// new Intl.NumberFormat(locale, { style: "currency", currency }).format(value)
// symbol is the text to show, for example "€". digits is 0 for currencies such as JPY.
function formatCurrency(value, locale, symbol, digits) {
  const fractionDigits = digits === undefined ? 2 : digits;
  const text = formatNumber(value, locale, { minDigits: fractionDigits, maxDigits: fractionDigits });
  const sign = text.startsWith("-") ? "-" : "";
  const amount = sign ? text.slice(1) : text;

  switch (NUMBER_LOCALES[locale].currency) {
    case "before":
      return sign + symbol + amount;
    case "beforeSpace":
      return locale === "nl-NL" ? symbol + "\u00a0" + sign + amount : sign + symbol + "\u00a0" + amount;
    default:
      return sign + amount + "\u00a0" + symbol;
  }
}
