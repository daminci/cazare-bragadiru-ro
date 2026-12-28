// Reads the owner's Google Calendar (private iCal link) and writes availability.json.
// Only date ranges are published: events can hold guest names and notes.
// Every event counts as booked. An all-day event covers the nights of the days it spans.
// If the feed fails, nothing is written, so booked dates never show up as free.
import { readFile, writeFile } from 'node:fs/promises';

const OUT = process.env.AVAILABILITY_OUT || 'availability.json';
const HEARTBEAT_HOURS = 12; // refresh "updated" this often even with no changes
const FEEDS = { 'Google Calendar': 'BOOKINGS_ICAL_URL' };

const addDay = iso => new Date(Date.parse(iso) + 864e5).toISOString().slice(0, 10);

function parseDate(line) {
  const m = line.match(/:(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z?))?$/);
  if (!m) throw new Error('unreadable event date');
  if (m[6]) { // UTC time: use the local calendar day
    return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00Z`)
      .toLocaleDateString('sv-SE', { timeZone: 'Europe/Bucharest' });
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function parseIcal(text) {
  const body = text.replace(/\r?\n[ \t]/g, ''); // unfold long lines
  if (!/^\uFEFF?\s*BEGIN:VCALENDAR/.test(body) || !/END:VCALENDAR\s*$/.test(body)) {
    throw new Error('response is not a complete calendar');
  }
  const ranges = [];
  for (const [, event] of body.matchAll(/BEGIN:VEVENT\r?\n([\s\S]*?)END:VEVENT/g)) {
    const lines = event.split(/\r?\n/);
    const find = name => lines.find(l => l.startsWith(name + ':') || l.startsWith(name + ';'));
    if (find('STATUS')?.endsWith(':CANCELLED')) continue;
    if (find('RRULE')) throw new Error('repeating events are not supported');
    const start = parseDate(find('DTSTART') || '');
    let end = find('DTEND') ? parseDate(find('DTEND')) : addDay(start);
    if (end <= start) end = addDay(start);
    ranges.push([start, end]); // end = check-out day, that night is free
  }
  return ranges;
}

async function load(name, variable) {
  const url = process.env[variable];
  if (!url) throw new Error(`${name}: secret ${variable} is not set`);
  try {
    const res = await fetch(url.trim(), { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseIcal(await res.text());
  } catch (e) {
    // Never print the URL: it is private.
    throw new Error(`${name}: ${String(e.message).replaceAll(url.trim(), '[url]')}`);
  }
}

function merge(ranges) {
  const out = [];
  for (const [s, e] of ranges.sort((a, b) => a[0].localeCompare(b[0]))) {
    const last = out.at(-1);
    if (last && s <= last[1]) { if (e > last[1]) last[1] = e; }
    else out.push([s, e]);
  }
  return out;
}

try {
  const all = await Promise.all(Object.entries(FEEDS).map(([n, v]) => load(n, v)));
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Bucharest' });
  const booked = merge(all.flat().filter(([, end]) => end > today));

  let old = null;
  try { old = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* first run */ }
  const ageHours = old ? (Date.now() - Date.parse(old.updated)) / 36e5 : Infinity;
  if (JSON.stringify(old?.booked) === JSON.stringify(booked) && ageHours < HEARTBEAT_HOURS) {
    console.log('No changes.');
  } else {
    await writeFile(OUT, JSON.stringify({ updated: new Date().toISOString(), booked }, null, 1) + '\n');
    console.log(`Wrote ${booked.length} booked period(s).`);
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
