// Replaces Intl.DateTimeFormat, Date.prototype.toLocale*String and moment.locale().
// Plain ECMAScript. Delete the languages and time zones you do not need.

// The short names are the ones Intl uses next to a day number, with their dots: "5. Jan. 2026", "5 janv. 2026".
const DATE_NAMES = {
  en: {
    months: "January February March April May June July August September October November December".split(" "),
    shortMonths: "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" "),
    days: "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" "),
    shortDays: "Sun Mon Tue Wed Thu Fri Sat".split(" "),
  },
  de: {
    months: "Januar Februar März April Mai Juni Juli August September Oktober November Dezember".split(" "),
    shortMonths: "Jan. Feb. März Apr. Mai Juni Juli Aug. Sept. Okt. Nov. Dez.".split(" "),
    days: "Sonntag Montag Dienstag Mittwoch Donnerstag Freitag Samstag".split(" "),
    shortDays: "So. Mo. Di. Mi. Do. Fr. Sa.".split(" "),
  },
  fr: {
    months: "janvier février mars avril mai juin juillet août septembre octobre novembre décembre".split(" "),
    shortMonths: "janv. févr. mars avr. mai juin juil. août sept. oct. nov. déc.".split(" "),
    days: "dimanche lundi mardi mercredi jeudi vendredi samedi".split(" "),
    shortDays: "dim. lun. mar. mer. jeu. ven. sam.".split(" "),
  },
  es: {
    months: "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split(" "),
    shortMonths: "ene feb mar abr may jun jul ago sept oct nov dic".split(" "),
    days: "domingo lunes martes miércoles jueves viernes sábado".split(" "),
    shortDays: "dom lun mar mié jue vie sáb".split(" "),
  },
  it: {
    months: "gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre".split(" "),
    shortMonths: "gen feb mar apr mag giu lug ago set ott nov dic".split(" "),
    days: "domenica lunedì martedì mercoledì giovedì venerdì sabato".split(" "),
    shortDays: "dom lun mar mer gio ven sab".split(" "),
  },
  nl: {
    months: "januari februari maart april mei juni juli augustus september oktober november december".split(" "),
    shortMonths: "jan feb mrt apr mei jun jul aug sep okt nov dec".split(" "),
    days: "zondag maandag dinsdag woensdag donderdag vrijdag zaterdag".split(" "),
    shortDays: "zo ma di wo do vr za".split(" "),
  },
  pt: {
    months: "janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro".split(" "),
    shortMonths: "jan. fev. mar. abr. mai. jun. jul. ago. set. out. nov. dez.".split(" "),
    days: "domingo segunda-feira terça-feira quarta-feira quinta-feira sexta-feira sábado".split(" "),
    shortDays: "dom. seg. ter. qua. qui. sex. sáb.".split(" "),
  },
};

// offset: standard time in minutes from UTC. dst: the daylight saving rule, if there is one.
const TIME_ZONES = {
  "UTC": { offset: 0 },
  "Europe/London": { offset: 0, dst: "EU" },
  "Europe/Lisbon": { offset: 0, dst: "EU" },
  "Europe/Berlin": { offset: 60, dst: "EU" },
  "Europe/Paris": { offset: 60, dst: "EU" },
  "Europe/Madrid": { offset: 60, dst: "EU" },
  "Europe/Rome": { offset: 60, dst: "EU" },
  "Europe/Amsterdam": { offset: 60, dst: "EU" },
  "Europe/Vienna": { offset: 60, dst: "EU" },
  "Europe/Zurich": { offset: 60, dst: "EU" },
  "Europe/Helsinki": { offset: 120, dst: "EU" },
  "Europe/Istanbul": { offset: 180 },
  "America/New_York": { offset: -300, dst: "US" },
  "America/Chicago": { offset: -360, dst: "US" },
  "America/Denver": { offset: -420, dst: "US" },
  "America/Phoenix": { offset: -420 },
  "America/Los_Angeles": { offset: -480, dst: "US" },
  "America/Sao_Paulo": { offset: -180 },
  "Asia/Dubai": { offset: 240 },
  "Asia/Kolkata": { offset: 330 },
  "Asia/Singapore": { offset: 480 },
  "Asia/Tokyo": { offset: 540 },
  "Australia/Sydney": { offset: 600, dst: "AU" },
};

// UTC midnight of the nth Sunday of a month (nth = 0 means the last one). month: 0 to 11.
function nthSunday(year, month, nth) {
  if (nth === 0) {
    const lastDay = new Date(Date.UTC(year, month + 1, 0));
    return lastDay.getTime() - lastDay.getUTCDay() * 86400000;
  }
  const firstDay = new Date(Date.UTC(year, month, 1));
  const firstSunday = 1 + ((7 - firstDay.getUTCDay()) % 7);
  return Date.UTC(year, month, firstSunday + (nth - 1) * 7);
}

// Minutes from UTC at a moment. Uses today's rules: correct for the EU and AU from 2008
// and the US from 2007. Check the table again when a country changes its rules.
function timeZoneOffset(timestamp, timeZone) {
  const zone = TIME_ZONES[timeZone];
  if (!zone) throw new Error("No rules for time zone " + timeZone);
  const year = new Date(timestamp + zone.offset * 60000).getUTCFullYear();
  const hour = 3600000;
  const standardOffset = zone.offset * 60000;
  let isSummer = false;

  if (zone.dst === "EU") {
    isSummer = timestamp >= nthSunday(year, 2, 0) + hour && timestamp < nthSunday(year, 9, 0) + hour;
  } else if (zone.dst === "US") {
    const start = nthSunday(year, 2, 2) + 2 * hour - standardOffset;
    const end = nthSunday(year, 10, 1) + hour - standardOffset;
    isSummer = timestamp >= start && timestamp < end;
  } else if (zone.dst === "AU") {
    const end = nthSunday(year, 3, 1) + 2 * hour - standardOffset;
    const start = nthSunday(year, 9, 1) + 2 * hour - standardOffset;
    isSummer = timestamp < end || timestamp >= start;
  }
  return zone.offset + (isSummer ? 60 : 0);
}

// Tokens: YYYY YY MMMM MMM MM M DD D dddd ddd HH H hh h mm ss A. Put other letters in [brackets].
// date: a Date, a timestamp, or an ISO string with a time zone ("Z" or "+01:00").
function formatDate(date, pattern, language, timeZone) {
  const names = DATE_NAMES[language];
  if (!names) throw new Error("No date names for language " + language);
  const timestamp = date === null ? NaN : new Date(date).getTime();
  if (Number.isNaN(timestamp)) throw new Error("Invalid date: " + date);

  const local = new Date(timestamp + timeZoneOffset(timestamp, timeZone || "UTC") * 60000);
  const pad = (number) => String(number).padStart(2, "0");
  const month = local.getUTCMonth();
  const hours = local.getUTCHours();
  const values = {
    YYYY: String(local.getUTCFullYear()),
    YY: pad(local.getUTCFullYear() % 100),
    MMMM: names.months[month],
    MMM: names.shortMonths[month],
    MM: pad(month + 1),
    M: String(month + 1),
    DD: pad(local.getUTCDate()),
    D: String(local.getUTCDate()),
    dddd: names.days[local.getUTCDay()],
    ddd: names.shortDays[local.getUTCDay()],
    HH: pad(hours),
    H: String(hours),
    hh: pad(hours % 12 || 12),
    h: String(hours % 12 || 12),
    mm: pad(local.getUTCMinutes()),
    ss: pad(local.getUTCSeconds()),
    A: hours < 12 ? "AM" : "PM",
  };
  return pattern.replace(
    /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|ss|A/g,
    (token, literal) => (literal === undefined ? values[token] : literal)
  );
}
