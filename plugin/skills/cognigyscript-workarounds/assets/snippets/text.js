// Replaces localeCompare options, regex named groups and String.prototype.bold() and friends.
// Plain ECMAScript. Copy only the functions you call, plus the ones they use.

// Removes accents: "Müller" -> "Muller". Combining marks only; "ß" and "ø" stay as they are.
function removeAccents(text) {
  return String(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// a.localeCompare(b, undefined, { sensitivity: "base" }) === 0
function equalsIgnoringCaseAndAccents(a, b) {
  return removeAccents(a).toLowerCase() === removeAccents(b).toLowerCase();
}

// a.localeCompare(b, undefined, { numeric: true }): "item 9" sorts before "item 10".
function compareNatural(a, b) {
  const partsA = String(a).match(/\d+|\D+/g) || [];
  const partsB = String(b).match(/\d+|\D+/g) || [];
  for (let i = 0; i < Math.min(partsA.length, partsB.length); i++) {
    const bothNumbers = /^\d/.test(partsA[i]) && /^\d/.test(partsB[i]);
    const order = bothNumbers
      ? Number(partsA[i]) - Number(partsB[i])
      : partsA[i].localeCompare(partsB[i]);
    if (order !== 0) return order < 0 ? -1 : 1;
  }
  return Math.sign(partsA.length - partsB.length);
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
