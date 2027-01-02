// Replaces localeCompare options, regex named groups and String.prototype.bold() and friends.
// Plain ECMAScript. Copy only the functions you call, plus the ones they use.

// Removes accents: "Müller" -> "Muller". Combining marks only; "ß" and "ø" stay as they are.
function removeAccents(text) {
  return String(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// a.localeCompare(b, "en", { sensitivity: "base" }) === 0, for text in Latin letters: "Straße" equals "STRASSE".
// Some languages count these as different letters, for example "ø" and "o" in Danish: use the Extension there.
function equalsIgnoringCaseAndAccents(a, b) {
  const letters = { ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d" };
  const simplify = (text) => removeAccents(text).toLowerCase().replace(/[ßæœøłđð]/g, (letter) => letters[letter]);
  return simplify(a) === simplify(b);
}

// a.localeCompare(b, undefined, { numeric: true }): "item 9" sorts before "item 10".
function compareNatural(a, b) {
  const numbers = (String(a) + " " + String(b)).match(/\d+/g) || [];
  const width = Math.max(0, ...numbers.map((digits) => digits.length));
  // With all numbers at the same width, comparing the text also compares the numbers.
  const pad = (text) => String(text).replace(/\d+/g, (digits) => digits.replace(/^0+/, "").padStart(width, "0"));
  return Math.sign(pad(a).localeCompare(pad(b)));
}

// text.match(/(?<year>\d{4})-(?<month>\d{2})/).groups
// -> matchNamed(text, /(\d{4})-(\d{2})/, ["year", "month"])
// List one name per capturing group, in order. Returns null when there is no match.
function matchNamed(text, pattern, names) {
  const match = String(text).match(pattern);
  if (!match) return null;
  const groups = {};
  names.forEach((name, index) => {
    groups[name] = match[index + 1];
  });
  return groups;
}

// "text".bold() -> htmlTag("b", "text"). Like bold(), it does not escape the text.
function htmlTag(tag, text) {
  return "<" + tag + ">" + text + "</" + tag + ">";
}
