// Скачивает xlsx с сайта колледжа и собирает data/schedule.json
// Запуск: node scripts/build-schedule.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// какие группы вытаскиваем из таблицы (порядок = порядок в меню приложения)
const GROUPS = ["2ТЭРПб-2", "2ЮРк-2"];
const COURSE = 2;
const SOURCE = `https://vpkver.ru/${COURSE}-kurs.xlsx`;
const CACHE = path.join(ROOT, "data", `${COURSE}-kurs.xlsx`);
const OUT = path.join(ROOT, "data", "schedule.json");
const OUT_JS = path.join(ROOT, "data", "schedule.js");

const TIMES = {
  "8:40 - 9:40": ["1", "8:40", "9:40"],
  "9:50 - 10:50": ["2", "9:50", "10:50"],
  "11:10 - 12:10": ["3", "11:10", "12:10"],
  "12:20 - 13:20": ["4", "12:20", "13:20"],
  "13:50 - 14:50": ["5", "13:50", "14:50"],
  "15:00 - 16:00": ["6", "15:00", "16:00"],
  "16:10 - 17:10": ["7", "16:10", "17:10"],
  "17:20 - 18:20": ["8", "17:20", "18:20"],
};

const DAY_KEYS = [
  ["понедельник", "Понедельник"],
  ["вторник", "Вторник"],
  ["среда", "Среда"],
  ["четверг", "Четверг"],
  ["пятниц", "Пятница"],
  ["суббот", "Суббота"],
];

async function download() {
  try {
    const res = await fetch(SOURCE, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(CACHE), { recursive: true });
    fs.writeFileSync(CACHE, buf);
    console.log("Скачано:", SOURCE, buf.length, "байт");
  } catch (e) {
    if (fs.existsSync(CACHE)) {
      console.warn("Не удалось скачать, использую кэш:", e.message);
    } else {
      throw e;
    }
  }
}

function splitLesson(raw) {
  let text = String(raw || "").replace(/\r\n|\r/g, "\n").replace(/[ \t]{2,}/g, " ").trim();
  text = text.replace(/\s*\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();
  if (!text) return { subject: "", teacher: "" };

  // преподаватели в конце строки: "Иванов И.И." или несколько через пробел
  const teacherRe = /((?:[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?\s+[А-ЯЁ]\.\s?[А-ЯЁ]\.)(?:\s+(?:[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?\s+[А-ЯЁ]\.\s?[А-ЯЁ]\.))*)\s*$/;
  const m = text.match(teacherRe);
  if (!m) return { subject: text, teacher: "" };

  const teacher = m[1].replace(/\s+/g, " ").trim();
  const subject = text.slice(0, m.index).replace(/\s+/g, " ").trim();
  return { subject: subject || text, teacher };
}

const norm = (v) => String(v || "").trim().toLowerCase().replace(/\s+/g, "");

function buildGroup(rows, header, groupName) {
  const groupCol = header.findIndex((c) => norm(c) === norm(groupName));
  if (groupCol < 0) throw new Error(`Группа ${groupName} не найдена в шапке`);
  const roomCol = groupCol + 1;

  const days = {};
  for (const [, name] of DAY_KEYS) days[name] = [];

  let currentDay = null;
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] || [];
    const first = String(row[0] || "").trim();
    const low = first.toLowerCase();
    const dayHit = DAY_KEYS.find(([needle]) => low.includes(needle));
    if (dayHit) {
      currentDay = dayHit[1];
      continue;
    }
    if (!currentDay) continue;

    const timeKey = Object.keys(TIMES).find((k) => norm(k) === norm(first));
    if (!timeKey) continue;

    const [pair, start, end] = TIMES[timeKey];
    const raw = String(row[groupCol] || "").trim();
    const roomRaw = String(row[roomCol] || "").trim();
    if (!raw && !roomRaw) continue;

    const { subject, teacher } = splitLesson(raw);
    let room = roomRaw.replace(/\s+/g, " ").trim();
    if (!room && /физ(ическая|\.)?\s*культур/i.test(subject)) room = "Спортзал";

    days[currentDay].push({ pair: Number(pair), start, end, subject, teacher, room });
  }

  for (const key of Object.keys(days)) days[key].sort((a, b) => a.pair - b.pair);

  // название берём из шапки таблицы — как его пишет колледж
  return { group: String(header[groupCol]).trim(), days };
}

function build(rows) {
  const header = rows[0] || [];
  return {
    course: COURSE,
    source: SOURCE,
    updated: new Date().toISOString(),
    times: Object.fromEntries(
      Object.values(TIMES).map(([pair, start, end]) => [pair, { start, end }])
    ),
    groups: GROUPS.map((name) => buildGroup(rows, header, name)),
  };
}

await download();
const wb = XLSX.read(fs.readFileSync(CACHE), { type: "buffer" });
const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "" });
const data = build(rows);

// если расписание не поменялось — оставляем прежнюю дату,
// иначе бот будет коммитить «обновление» каждый день впустую
try {
  const prev = JSON.parse(fs.readFileSync(OUT, "utf8"));
  const same =
    JSON.stringify(prev.groups) === JSON.stringify(data.groups) &&
    JSON.stringify(prev.times) === JSON.stringify(data.times);
  if (same && prev.updated) data.updated = prev.updated;
} catch {
  /* первый запуск */
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(data, null, 2), "utf8");
fs.writeFileSync(
  OUT_JS,
  `// Автоматически сгенерировано scripts/build-schedule.mjs\nwindow.SCHEDULE = ${JSON.stringify(data, null, 2)};\n`,
  "utf8"
);

const total = data.groups.reduce(
  (n, g) => n + Object.values(g.days).reduce((m, list) => m + list.length, 0),
  0
);
console.log(
  `Готово: ${data.groups.map((g) => g.group).join(", ")}, ${total} занятий -> ${path.relative(ROOT, OUT)}`
);
for (const g of data.groups) {
  console.log(` ${g.group}:`);
  for (const [day, list] of Object.entries(g.days)) {
    console.log(`   ${day}: ${list.map((l) => l.pair).join(", ") || "—"}`);
  }
}
