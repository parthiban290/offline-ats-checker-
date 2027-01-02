/* Timezone and date parsing helpers shared by the interview APIs and tests. */
'use strict';

function validTimeZone(tz) {
  if (!tz || typeof tz !== 'string' || tz.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch (e) {
    return false;
  }
}

function parseInstant(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/.exec(text);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const hour = Number(match[4]), minute = Number(match[5]), second = Number(match[6] || 0);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
  const zone = match[7];
  if (zone !== 'Z') {
    const digits = zone.slice(1).replace(':', '');
    const offHours = Number(digits.slice(0, 2)), offMinutes = Number(digits.slice(2, 4));
    if (offHours > 14 || offMinutes > 59 || (offHours === 14 && offMinutes > 0)) return null;
  }
  const date = new Date(text);
  return Number.isFinite(date.getTime()) ? date : null;
}

function formatInstant(value, timeZone) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: validTimeZone(timeZone) ? timeZone : 'UTC',
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short'
    }).format(date);
  } catch (e) {
    return date.toISOString();
  }
}

function formatRange(start, end, timeZone) {
  return formatInstant(start, timeZone) + ' – ' + formatInstant(end, timeZone);
}

module.exports = {
  validTimeZone,
  parseInstant,
  formatInstant,
  formatRange
};
