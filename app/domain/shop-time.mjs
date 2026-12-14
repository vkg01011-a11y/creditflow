const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const formatterCache = new Map();

export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== "string" || !timeZone.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

export function normalizeDateOnly(value, field = "date") {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new Error(`${field} must use YYYY-MM-DD format.`);
  const match = value.match(DATE_PATTERN);
  if (!match) throw new Error(`${field} must use YYYY-MM-DD format.`);
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day)
  ) {
    throw new Error(`${field} is not a valid calendar date.`);
  }
  return value;
}

function formatter(timeZone) {
  let value = formatterCache.get(timeZone);
  if (!value) {
    value = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(timeZone, value);
  }
  return value;
}

function partsAt(timestamp, timeZone) {
  const parts = Object.fromEntries(
    formatter(timeZone).formatToParts(new Date(timestamp))
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

function dateFromParts(parts) {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function dateOnlyInTimeZone(value, timeZone) {
  if (!isValidTimeZone(timeZone)) throw new Error("A valid IANA timezone is required.");
  const timestamp = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(timestamp)) throw new Error("A valid timestamp is required.");
  return dateFromParts(partsAt(timestamp, timeZone));
}

export function addDateOnlyDays(value, days) {
  const dateOnly = normalizeDateOnly(value);
  if (!dateOnly || !Number.isInteger(days)) throw new Error("A valid date and whole-day offset are required.");
  const [year, month, day] = dateOnly.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function evaluateRuleSchedule({ startsOn, endsOn, timeZone = "UTC", evaluatedAt }) {
  const start = normalizeDateOnly(startsOn, "Start date");
  const end = normalizeDateOnly(endsOn, "End date");
  if (!isValidTimeZone(timeZone)) {
    return { active: false, reason: "SCHEDULE_TIMEZONE_INVALID", localDate: null, timeZone };
  }
  if (start && end && start > end) {
    return { active: false, reason: "SCHEDULE_RANGE_INVALID", localDate: null, timeZone };
  }
  let localDate;
  try {
    localDate = dateOnlyInTimeZone(evaluatedAt, timeZone);
  } catch {
    return { active: false, reason: "SCHEDULE_TIME_INVALID", localDate: null, timeZone };
  }
  if (start && localDate < start) {
    return { active: false, reason: "SCHEDULE_NOT_STARTED", localDate, timeZone };
  }
  if (end && localDate > end) {
    return { active: false, reason: "SCHEDULE_ENDED", localDate, timeZone };
  }
  return { active: true, reason: "SCHEDULE_ACTIVE", localDate, timeZone };
}

function matchesLocal(parts, dateOnly, hour, minute, second) {
  return dateFromParts(parts) === dateOnly &&
    parts.hour === hour && parts.minute === minute && parts.second === second;
}

function startOfLocalDate(dateOnly, timeZone) {
  const [year, month, day] = dateOnly.split("-").map(Number);
  const target = Date.UTC(year, month - 1, day);
  let candidate = target;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const local = partsAt(candidate, timeZone);
    const representedAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    candidate += target - representedAsUtc;
    const result = partsAt(candidate, timeZone);
    if (matchesLocal(result, dateOnly, 0, 0, 0)) return candidate;
  }

  // A few timezones have historically skipped local midnight. Use the first
  // real instant on that local calendar date instead of applying a fixed offset.
  const found = [];
  const scanStart = candidate - 18 * 60 * 60 * 1000;
  for (let minute = 0; minute <= 36 * 60; minute += 1) {
    const timestamp = scanStart + minute * 60 * 1000;
    if (dateFromParts(partsAt(timestamp, timeZone)) === dateOnly) found.push(timestamp);
  }
  if (found.length) return found[0];
  throw new Error(`The local calendar date ${dateOnly} does not exist in ${timeZone}.`);
}

export function dateRangeUtcBounds(from, to, timeZone = "UTC") {
  const startDate = normalizeDateOnly(from, "From date");
  const endDate = normalizeDateOnly(to, "To date");
  if (!startDate || !endDate || startDate > endDate) {
    throw new Error("Select a valid date range.");
  }
  if (!isValidTimeZone(timeZone)) throw new Error("A valid IANA timezone is required.");
  return {
    start: new Date(startOfLocalDate(startDate, timeZone)),
    endExclusive: new Date(startOfLocalDate(addDateOnlyDays(endDate, 1), timeZone)),
  };
}
