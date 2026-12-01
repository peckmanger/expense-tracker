// app.js — boot, events, actions, exports.
import * as db from './db.js';
import * as fx from './fx.js';
import {
  S, defaults, load, saveSettings, upsert, remove, uid, today, curMonth, addMonthsKey, addDays, daysInMonth, monthName,
  fmtDate, parseAmount, round2, money, dispCur, fmtE, toDisp, curToEur, eurToCur, eurOf, cat, catsOf, accounts,
  monthStats, byCategory, topN, hasBudget, totalBudgetEUR, catBudgetEUR, budgetFor, setBudget, removeCatBudget, advance, monthlyEquivalentEUR, freqLabel, pad,
  PALETTE, sortTx, acct, SHEET_HEAD, SHEET_TAIL, sheetKey, exportCur, exportCurSetting, toExport, fmtX, esc, rate, entryCur, foreignNote, monthTx,
  trip, trips, tripTx, activeTrip, budgetPlan,
} from './store.js';
import {
  renderTab, renderPage, tabBar, vTxList, sTx, sBudget, sRecurring, sGoal, sGoalAdd, sAccount, sCategory, sFilter,
  sWelcome, sFileReady, sTrip, dateSpan, I,
} from './views.js';
import { buildReportPDF, buildTripPDF } from './report.js';

const $ = id => document.getElementById(id);
const main = $('main'), tabbar = $('tabbar'), fab = $('fab'), sheetWrap = $('sheetWrap'), sheet = $('sheet'), toastEl = $('toast');
let sheetKind = null, budgetMode = null, budgetMk = null, pendingFile = null, lastDay = today(), toastTimer = null, promptActive = false;
let importFromWelcome = false;
// The sheet is a <form> only for native field behaviour; never let it submit and reload the page.
// (Done here rather than with onsubmit="" in index.html, which the Content-Security-Policy blocks.)
sheet.addEventListener('submit', e => e.preventDefault());

// Hidden picker for CSV imports (created here so index.html doesn't need to change).
const csvInput = document.createElement('input');
csvInput.type = 'file'; csvInput.accept = '.csv,text/csv,text/comma-separated-values'; csvInput.multiple = true; csvInput.hidden = true;
document.body.appendChild(csvInput);

// ---------------------------------------------------------------- render
function render() {
  const page = S.stack[S.stack.length - 1];
  main.innerHTML = page ? renderPage(page) : renderTab(S.tab);
  tabbar.innerHTML = tabBar();
  fab.hidden = page ? true : S.tab === 'more';
  if (!page && S.tab === 'more' && navigator.storage && navigator.storage.persisted) {
    navigator.storage.persisted().then(p => { const el = $('persistInfo'); if (el) el.textContent = p ? 'Storage is marked persistent — iOS won\'t clear it automatically.' : 'Tip: keep using the Home Screen icon so iOS keeps your data. Make a backup now and then.'; });
  }
}
const top0 = () => window.scrollTo(0, 0);

// ---------------------------------------------------------------- sheets & toasts
function openSheet(html, kind = null) {
  sheetKind = kind;
  sheet.innerHTML = html;
  sheetWrap.hidden = false;
  sheet.scrollTop = 0;
  document.body.style.overflow = 'hidden';
  fitSheet();
}
function closeSheet() {
  sheetWrap.hidden = true; sheet.innerHTML = ''; sheetKind = null; S.draft = null;
  document.body.style.overflow = '';
  sheetWrap.style.top = ''; sheetWrap.style.height = '';
}
// Keep the sheet inside the part of the screen the keyboard doesn't cover,
// so the amount you are typing stays visible at the top.
function fitSheet() {
  const vv = window.visualViewport;
  if (!vv || sheetWrap.hidden) return;
  sheetWrap.style.top = vv.offsetTop + 'px';
  sheetWrap.style.height = vv.height + 'px';
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', fitSheet);
  window.visualViewport.addEventListener('scroll', fitSheet);
}
// Focus a field without iOS scrolling the half-animated sheet to the bottom.
function focusTop(input) {
  if (!input) return;
  try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
  const reset = () => { sheet.scrollTop = 0; window.scrollTo(0, 0); fitSheet(); };
  requestAnimationFrame(reset);
  setTimeout(reset, 320);
  setTimeout(reset, 650);
}
const field = name => sheet.elements[name];
const val = name => (field(name) ? field(name).value : '');

function toast(title, { sub = '', actions = [], persist = false } = {}) {
  clearTimeout(toastTimer);
  toastEl.innerHTML = `<span class="grow">${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</span>${actions.map(([l, a, alt]) => `<button class="tbtn${alt ? ' alt' : ''}" data-a="${esc(a)}">${esc(l)}</button>`).join('')}<button class="tx" data-a="toastClose" aria-label="Close">${I.x}</button>`;
  toastEl.hidden = false;
  if (!persist) toastTimer = setTimeout(hideToast, 2600);
}
function hideToast() { toastEl.hidden = true; toastEl.innerHTML = ''; }

// ---------------------------------------------------------------- currency conversion
async function convert(t) {
  try {
    const { rate, date } = await fx.rateOn(t.currency, t.date);
    t.rate = rate; t.rateDate = date; t.eur = round2(t.amount / rate); t.ratePending = false;
  } catch (e) {
    t.eur = null; t.ratePending = true;
  }
  return t;
}
async function resolvePending() {
  const pend = S.tx.filter(t => t.ratePending || typeof t.eur !== 'number');
  let fixed = 0;
  for (const t of pend) { await convert(t); if (!t.ratePending) { await upsert('tx', t); fixed++; } }
  return fixed;
}
function updateConvHint() {
  const el = $('convHint'); if (!el) return;
  const amt = parseAmount(val('amount')), cur = val('currency');
  if (!amt || cur === dispCur()) { el.textContent = cur === dispCur() ? '' : ' '; return; }
  el.textContent = `≈ ${fmtE(curToEur(amt, cur))}` + (val('date') && val('date') < today() ? ' · exact rate for that day is used on save' : '');
}

// ---------------------------------------------------------------- recurring
async function processRecurring() {
  const t = today();
  let added = 0;
  for (const r of S.recur) {
    if (!r.active || r.type === 'income') continue;
    let guard = 0, changed = false;
    while (r.nextDate <= t && guard++ < 400) {
      const tx = { id: uid(), type: r.type, amount: r.amount, currency: r.currency, categoryId: r.categoryId, accountId: r.accountId, date: r.nextDate, note: r.name, recurringId: r.id, createdAt: Date.now() };
      await convert(tx);
      await upsert('tx', tx);
      r.nextDate = advance(r.nextDate, r.frequency, r.anchorDay);
      added++; changed = true;
    }
    if (changed) await upsert('recur', r);
  }
  return added;
}

// ---------------------------------------------------------------- files
function download(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function offerFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  pendingFile = file;
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; openSheet(sFileReady(name), 'file'); return; }
  }
  download(file);
}
// Spreadsheet apps (Excel, Numbers, Google Sheets) treat text starting with = + - @ (or a tab/CR) as a
// formula. Prefix such text with an apostrophe so it stays plain text. Plain numbers like -12.50 are left alone.
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/;
const csvSafe = s => (FORMULA_START.test(s) && !PLAIN_NUMBER.test(s) ? "'" + s : s);
const csvCell = v => { const s = csvSafe(String(v ?? '')); return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csvBlob = (lines, { bom = true } = {}) => new Blob([(bom ? '\uFEFF' : '') + lines.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' });
const monthFileName = mk => `Expense-tracker-${monthName(mk).replace(/\s+/g, '-')}.csv`;

// Monthly summary sheet, matching the user's template: Month, the fixed categories through Sports,
// any other categories, a column with an empty header (always there), then Subscription, Travel,
// Housing Cost, Other. One row per month, amounts in the default currency, blank where nothing was spent.
function sheetColumns() {
  const slot = name => ({ name, ids: [] });
  const head = new Map(SHEET_HEAD.map(n => [n.toLowerCase(), slot(n)]));
  const tail = new Map(SHEET_TAIL.map(n => [n.toLowerCase(), slot(n)]));
  const extra = new Map();
  for (const c of catsOf('expense')) {
    const k = sheetKey(c.name);
    const col = head.get(k) || tail.get(k) || extra.get(k) || extra.set(k, slot(c.name.trim())).get(k);
    col.ids.push(c.id);
  }
  return [...head.values(), ...extra.values(), slot(''), ...tail.values()];
}
function sheetLines(months) {
  const cols = sheetColumns(), other = cols[cols.length - 1];
  const known = new Set(cols.flatMap(c => c.ids));
  const lines = [['Month', ...cols.map(c => c.name)]];
  for (const mk of months) {
    const { byCat } = monthStats(mk, true);
    const extraSum = Object.entries(byCat).reduce((a, [id, v]) => known.has(id) ? a : a + v, 0); // deleted categories → Other
    lines.push([monthName(mk), ...cols.map(c => {
      const v = c.ids.reduce((a, id) => a + (byCat[id] || 0), 0) + (c === other ? extraSum : 0);
      return c.name && round2(v) ? toExport(v).toFixed(2) : '';
    })]);
  }
  return lines;
}
async function exportCsv(mk) {
  if (S.tx.some(t => t.date.startsWith(mk) && (t.ratePending || typeof t.eur !== 'number'))) await resolvePending();
  const m = monthStats(mk, true);
  await ensureExportRate();
  await offerFile(csvBlob(sheetLines([mk]), { bom: false }), monthFileName(mk));
  exportFallbackNote();
  return { count: m.count, spent: m.spent };
}
// Same sheet with every month from the first expense up to this month.
async function exportMonthsCsv() {
  if (S.tx.some(t => t.ratePending || typeof t.eur !== 'number')) await resolvePending();
  const cm = curMonth();
  let mk = S.tx.filter(t => t.type === 'expense').reduce((a, t) => t.date.slice(0, 7) < a ? t.date.slice(0, 7) : a, cm);
  const months = [];
  for (; mk <= cm; mk = addMonthsKey(mk, 1)) months.push(mk);
  await ensureExportRate();
  await offerFile(csvBlob(sheetLines(months), { bom: false }), `Expense-tracker-Monthly-summary-${today()}.csv`);
  exportFallbackNote();
}
// Everything in the app in one CSV, so it restores fully. Every expense comes first, one per row
// (same columns as before plus Trip and Subscription), then one titled table per kind of data:
// subscriptions & recurring, trips, categories, accounts, budgets, savings goals and settings.
const yesNo = b => (b ? 'Yes' : 'No');
const isYes = v => /^(y|yes|true|1|on)$/i.test(String(v || '').trim());
const BUDGET_START = 'All months';
const SETTING_ROWS = [
  ['Default currency', st => st.defaultCurrency],
  ['Travel currency', st => st.travelCurrency || ''],
  ['Travel currency on', st => yesNo(st.travelOn)],
  ['Currencies', st => (st.currencies || []).join(' ')],
  ['Default account', st => (acct(st.defaultAccount) || {}).name || ''],
  ['Current trip', st => (trip(st.activeTrip) || {}).name || ''],
  ['Appearance', st => st.theme || 'auto'],
  ['Joe Mode', st => yesNo(st.joeMode)],
];
function allDataLines() {
  const st = S.settings, recName = id => (S.recur.find(r => r.id === id) || {}).name || '';
  const rows = S.tx.filter(t => t.type === 'expense').sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0));
  const lines = [['Date', 'Amount (EUR)', 'Category', 'Description', 'Account', 'Original amount', 'Original currency', 'Trip', 'Subscription']];
  for (const t of rows) lines.push([t.date, eurOf(t).toFixed(2), cat(t.categoryId).name, t.note || '', (acct(t.accountId) || {}).name || '', (+t.amount).toFixed(2), t.currency, (trip(t.tripId) || {}).name || '', t.recurringId ? recName(t.recurringId) : '']);
  const section = (title, head, body) => { lines.push([], [title], head, ...body); };
  section(SECTIONS.recur, ['Name', 'Amount', 'Currency', 'Frequency', 'Next date', 'Day', 'Category', 'Account', 'Subscription', 'Active'],
    S.recur.filter(r => r.type !== 'income').map(r => [r.name, (+r.amount).toFixed(2), r.currency, freqLabel(r.frequency), r.nextDate, r.anchorDay || '', cat(r.categoryId).name, (acct(r.accountId) || {}).name || '', yesNo(r.isSub), yesNo(r.active)]));
  section(SECTIONS.trips, ['Name', 'Icon', 'Current'], trips().map(tr => [tr.name, tr.icon || '', yesNo(tr.id === st.activeTrip)]));
  section(SECTIONS.cats, ['Name', 'Icon', 'Colour', 'Count in spending'], catsOf('expense').map(c => [c.name, c.icon || '', c.color || '', yesNo(!c.excluded)]));
  section(SECTIONS.accts, ['Name', 'Icon', 'Opening balance (EUR)', 'Default'], accounts().map(a => [a.name, a.icon || '', round2(a.openingEUR || 0).toFixed(2), yesNo(a.id === st.defaultAccount)]));
  const budgetRows = [];
  for (const [mk, b] of Object.entries(budgetPlan()).sort(([a], [c]) => a.localeCompare(c))) {
    const from = mk === '0000-00' ? BUDGET_START : monthName(mk), type = b.mode === 'category' ? 'Per category' : 'Total';
    budgetRows.push([from, type, '', (+b.total || 0).toFixed(2), b.currency || 'EUR']);
    for (const [id, v] of Object.entries(b.perCategory || {})) if (S.cats.some(c => c.id === id)) budgetRows.push([from, type, cat(id).name, (+v || 0).toFixed(2), b.currency || 'EUR']);
  }
  section(SECTIONS.budgets, ['From month', 'Type', 'Category', 'Amount', 'Currency'], budgetRows);
  section(SECTIONS.goals, ['Name', 'Icon', 'Colour', 'Target', 'Saved', 'Currency', 'Target date'], S.goals.map(g => [g.name, g.icon || '', g.color || '', (+g.target || 0).toFixed(2), (+g.saved || 0).toFixed(2), g.currency, g.targetDate || '']));
  section(SECTIONS.settings, ['Setting', 'Value'], SETTING_ROWS.map(([k, f]) => [k, f(st)]));
  return lines;
}
async function exportAllCsv() {
  if (S.tx.some(t => t.ratePending || typeof t.eur !== 'number')) await resolvePending();
  await offerFile(csvBlob(allDataLines()), `Expense-tracker-All-data-${today()}.csv`);
}
// Only the expenses tagged with one trip, one per row, amounts in the default currency.
const tripFileName = (tr, ext) => `Trip-${(tr.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'trip')}.${ext}`;
async function exportTripCsv(id) {
  const tr = trip(id); if (!tr) return;
  if (tripTx(id).some(t => t.ratePending || typeof t.eur !== 'number')) await resolvePending();
  await ensureExportRate();
  const xc = exportCur();
  const lines = [['Date', `Amount (${xc})`, 'Category', 'Description', 'Account', 'Original amount', 'Original currency']];
  for (const t of tripTx(id)) lines.push([t.date, toExport(eurOf(t)).toFixed(2), cat(t.categoryId).name, t.note || '', (acct(t.accountId) || {}).name || '', (+t.amount).toFixed(2), t.currency]);
  await offerFile(csvBlob(lines), tripFileName(tr, 'csv'));
  exportFallbackNote();
}

// ---------------------------------------------------------------- CSV import
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const delim = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  // Undo the apostrophe our exports put in front of formula-like text (see csvSafe).
  const unguard = x => (/^'[=+\-@\t\r]/.test(x) ? x.slice(1) : x);
  return rows.filter(r => r.some(x => x.trim() !== '')).map(r => r.map(unguard));
}
function normDate(v) {
  v = String(v || '').trim();
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = v.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/); // 03/11/2026 — day first, as Excel saves it in the UK/EU
  if (m) return `${m[3]}-${pad(+m[2])}-${pad(+m[1])}`;
  return null;
}
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function monthFromName(name) {
  const n = name.toLowerCase();
  let m = n.match(/(\d{4})-(\d{2})/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${m[2]}`;
  m = n.match(/(january|february|march|april|may|june|july|august|september|october|november|december)[-_ ]?(\d{4})/);
  if (m) return `${m[2]}-${pad(MONTHS.indexOf(m[1]) + 1)}`;
  return null;
}
// "January 2025", "Jan 2025", "2025-01", "01/2025" → "2025-01"
function monthFromLabel(v) {
  const n = String(v || '').trim().toLowerCase();
  let y, mo, m;
  if ((m = n.match(/^(\d{4})-(\d{1,2})$/))) [y, mo] = [m[1], +m[2]];
  else if ((m = n.match(/^(\d{1,2})[./](\d{4})$/))) [y, mo] = [m[2], +m[1]];
  else if ((m = n.match(/^([a-z]{3,9})\.?[-\s]+(\d{4})$/))) [y, mo] = [m[2], MONTHS.findIndex(x => x === m[1] || (m[1].length === 3 && x.startsWith(m[1])) || (m[1] === 'sept' && x === 'september')) + 1];
  return y && mo >= 1 && mo <= 12 ? `${y}-${pad(mo)}` : null;
}
const sheetAmount = v => round2(Math.abs(parseAmount(String(v || '').replace(/€|EUR/gi, ''))));
// Titles of the extra tables in the All data CSV, after the expenses.
const SECTIONS = { recur: 'Subscriptions & recurring', trips: 'Trips', cats: 'Categories', accts: 'Accounts', budgets: 'Budgets', goals: 'Savings goals', settings: 'Settings' };
const SECTION_OF = Object.fromEntries(Object.entries(SECTIONS).map(([k, v]) => [v.toLowerCase(), k]));
// Splits a parsed CSV into the leading table and the titled tables after it.
// Each titled table becomes a list of objects keyed by its lower-case column names.
function splitSections(rows) {
  const isTitle = r => SECTION_OF[(r[0] || '').trim().toLowerCase()] && r.slice(1).every(x => !x.trim());
  const first = rows.findIndex(isTitle);
  const main = first < 0 ? rows : rows.slice(0, first), sections = {};
  if (first < 0) return { main, sections };
  let key = null, head = null;
  for (const r of rows.slice(first)) {
    if (isTitle(r)) { key = SECTION_OF[r[0].trim().toLowerCase()]; head = null; sections[key] = []; continue; }
    if (!head) { head = r.map(x => x.trim().toLowerCase()); continue; }
    sections[key].push(Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
  }
  return { main, sections };
}
// Reads detailed files (one expense per row: the All data CSV or older All expenses CSVs, or old v2 monthly CSVs)
// and monthly summary files (category columns + one row of sums).
async function readImportFiles(files) {
  const out = [], sections = {}; let incomeSkipped = 0, badRows = 0, futureSkipped = 0;
  // Template columns go to the category the export puts in that column (e.g. "Transportation" → "Transport").
  const catNames = catsOf('expense').map(c => c.name);
  const sheetCat = name => catNames.find(n => n.trim().toLowerCase() === name.toLowerCase()) || catNames.find(n => sheetKey(n) === sheetKey(name)) || name;
  for (const f of files) {
    const split = splitSections(parseCsv(await f.text())), rows = split.main;
    Object.assign(sections, split.sections); // the last file picked wins
    if (rows.length < 2) continue;
    const h = rows[0].map(x => x.trim().toLowerCase());
    if (h[0] === 'month') {
      // Monthly summary sheet (the template): one row per month, one column per category, EUR totals.
      const head = rows[0].map(x => x.trim());
      for (const r of rows.slice(1)) {
        const mk = monthFromLabel(r[0]);
        const cells = head.map((name, i) => [name, i ? sheetAmount(r[i]) : 0]).filter(([name, eur], i) => i && name && !/^total$/i.test(name) && eur > 0);
        if (!cells.length) continue; // empty month row
        if (!mk) { badRows++; continue; }
        if (mk > curMonth()) { futureSkipped++; continue; }
        const date = mk === curMonth() ? today() : `${mk}-${pad(daysInMonth(mk))}`;
        // Amounts are in the default currency, the same as the exported sheet.
        const xc = exportCurSetting(), xr = rate(xc);
        if (xc !== 'EUR' && !xr) throw new Error(`No ${xc} exchange rate yet. Go online and try again.`);
        for (const [name, amt] of cells) out.push({ date, eur: xc === 'EUR' ? amt : round2(amt / xr), catName: sheetCat(name), acctName: '', note: `${monthName(mk)} total`, amount: amt, currency: xc, month: mk });
      }
      continue;
    }
    const iD = h.findIndex(x => x.startsWith('date'));
    const iM = h.findIndex(x => x.startsWith('amount'));
    if (iD >= 0 && iM >= 0) {
      const col = k => h.findIndex(x => x.startsWith(k));
      const iT = col('type'), iC = col('category'), iA = col('account'), iO = col('original amount'), iOC = col('original currency'), iTr = col('trip'), iS = col('subscription');
      const iN = h.findIndex(x => x.startsWith('description') || x.startsWith('note'));
      for (const r of rows.slice(1)) {
        if (iT >= 0 && /^inc/i.test((r[iT] || '').trim())) { incomeSkipped++; continue; }
        const date = normDate(r[iD]), eur = round2(Math.abs(parseAmount(r[iM])));
        if (!date || !(eur > 0)) { badRows++; continue; }
        const oa = iO >= 0 ? round2(Math.abs(parseAmount(r[iO]))) : 0, oc = iOC >= 0 ? (r[iOC] || '').trim().toUpperCase() : '';
        const hasOrig = oa > 0 && /^[A-Z]{3}$/.test(oc);
        out.push({ date, eur, catName: (iC >= 0 ? r[iC] : '').trim() || 'Other', acctName: (iA >= 0 ? r[iA] : '').trim(), note: (iN >= 0 ? r[iN] : '').trim(), amount: hasOrig ? oa : eur, currency: hasOrig ? oc : 'EUR', tripName: (iTr >= 0 ? r[iTr] : '').trim(), subName: (iS >= 0 ? r[iS] : '').trim() });
      }
    } else {
      // monthly summary — the month comes from the file name (Expense-tracker-June-2026.csv)
      let mk = monthFromName(f.name);
      if (!mk) {
        const ans = prompt(`Which month is "${f.name}"? (e.g. 2026-06)`, addMonthsKey(curMonth(), -1));
        if (ans === null) continue;
        mk = monthFromName(ans.trim());
        if (!mk) throw new Error(`"${ans}" is not a month like 2026-06`);
      }
      const head = rows[0].map(x => x.trim()), vals = rows[1];
      const date = mk === curMonth() ? today() : `${mk}-${pad(daysInMonth(mk))}`;
      head.forEach((name, i) => {
        if (!name || /^total$/i.test(name)) return;
        const eur = round2(Math.abs(parseAmount(vals[i])));
        if (eur > 0) out.push({ date, eur, catName: name, acctName: '', note: `${monthName(mk)} total`, amount: eur, currency: 'EUR', month: mk });
      });
    }
  }
  return { out, sections, incomeSkipped, badRows, futureSkipped };
}
// What the extra tables of an All data CSV add or change. Everything is matched to what is
// already here by name, so importing the same file twice changes nothing.
const low = x => String(x || '').trim().toLowerCase();
const FREQS = ['weekly', 'monthly', 'yearly'];
const THEMES = ['auto', 'light', 'dark'];
const isCur = c => /^[A-Z]{3}$/.test(c);
function planSections(sec) {
  const p = { cats: [], catUpd: [], accts: [], acctUpd: [], trips: [], tripUpd: [], recur: [], goals: [], budgets: {}, settings: {} };
  const named = (rows = []) => rows.filter((r, i, a) => r.name && a.findIndex(x => low(x.name) === low(r.name)) === i);
  const ecats = catsOf('expense');
  named(sec.cats).forEach(r => {
    const attrs = { icon: r.icon || '🏷️', color: /^#[0-9a-f]{3,8}$/i.test(r.colour || '') ? r.colour : null, excluded: 'count in spending' in r ? !isYes(r['count in spending']) : false };
    const c = ecats.find(x => low(x.name) === low(r.name));
    if (!c) p.cats.push({ name: r.name, ...attrs });
    else if (c.icon !== attrs.icon || (attrs.color && c.color !== attrs.color) || !!c.excluded !== attrs.excluded) p.catUpd.push([c, attrs]);
  });
  named(sec.accts).forEach(r => {
    const attrs = { icon: r.icon || '🏦', openingEUR: round2(parseAmount(r['opening balance (eur)'])) };
    const a = S.accts.find(x => low(x.name) === low(r.name));
    if (!a) p.accts.push({ name: r.name, ...attrs });
    else if (a.icon !== attrs.icon || round2(a.openingEUR || 0) !== attrs.openingEUR) p.acctUpd.push([a, attrs]);
  });
  named(sec.trips).forEach(r => {
    const tr = trips().find(x => low(x.name) === low(r.name)), icon = r.icon || '✈️';
    if (!tr) p.trips.push({ name: r.name, icon }); else if (tr.icon !== icon) p.tripUpd.push([tr, icon]);
  });
  for (const r of sec.recur || []) {
    const frequency = low(r.frequency), amount = round2(Math.abs(parseAmount(r.amount))), nextDate = normDate(r['next date']), currency = (r.currency || '').toUpperCase();
    if (!r.name || !FREQS.includes(frequency) || !(amount > 0) || !nextDate || !isCur(currency)) continue;
    if (S.recur.some(x => low(x.name) === low(r.name) && x.frequency === frequency) || p.recur.some(x => low(x.name) === low(r.name) && x.frequency === frequency)) continue;
    const day = parseInt(r.day, 10);
    p.recur.push({ name: r.name, amount, currency, frequency, nextDate, anchorDay: day >= 1 && day <= 31 ? day : +nextDate.slice(8), catName: r.category || 'Other', acctName: r.account || '', isSub: isYes(r.subscription), active: 'active' in r ? isYes(r.active) : true });
  }
  named(sec.goals).forEach(r => {
    const target = round2(parseAmount(r.target)), currency = (r.currency || '').toUpperCase();
    if (!(target > 0) || !isCur(currency) || S.goals.some(g => low(g.name) === low(r.name))) return;
    p.goals.push({ name: r.name, icon: r.icon || '🎯', color: /^#[0-9a-f]{3,8}$/i.test(r.colour || '') ? r.colour : '#007aff', target, saved: Math.max(0, round2(parseAmount(r.saved))), currency, targetDate: normDate(r['target date']) || '' });
  });
  // Budgets: one row per month for the total, plus one row per category limit. Compared by category name.
  const byMonth = {};
  for (const r of sec.budgets || []) {
    const from = r['from month'], mk = low(from) === low(BUDGET_START) ? '0000-00' : monthFromLabel(from);
    if (!mk) continue;
    const b = byMonth[mk] || (byMonth[mk] = { mode: /categ/i.test(r.type) ? 'category' : 'total', total: 0, perCategory: {}, currency: isCur((r.currency || '').toUpperCase()) ? r.currency.toUpperCase() : 'EUR' });
    const v = round2(Math.abs(parseAmount(r.amount)));
    if (r.category) b.perCategory[r.category] = v; else b.total = v;
  }
  const plan = budgetPlan();
  const asNames = b => b && JSON.stringify({ mode: b.mode, total: +b.total || 0, currency: b.currency || 'EUR', per: Object.entries(b.perCategory || {}).map(([k, v]) => [low(k), +v || 0]).sort() });
  const byId = b => b && { ...b, perCategory: Object.fromEntries(Object.entries(b.perCategory || {}).map(([id, v]) => [cat(id).name, v])) };
  for (const [mk, b] of Object.entries(byMonth)) if (asNames(b) !== asNames(byId(plan[mk]))) p.budgets[mk] = b;
  // Settings
  const st = S.settings, set = Object.fromEntries((sec.settings || []).map(r => [low(r.setting), r.value ?? '']));
  const has = k => k in set, val = k => String(set[k]).trim();
  const ch = (k, v, cur) => { if (v !== undefined && JSON.stringify(v) !== JSON.stringify(cur)) p.settings[k] = v; };
  if (has('currencies')) { const list = val('currencies').toUpperCase().split(/[\s,;]+/).filter(isCur); if (list.length) ch('currencies', [...new Set([...st.currencies, ...list])], st.currencies); }
  if (has('default currency') && isCur(val('default currency').toUpperCase())) ch('defaultCurrency', val('default currency').toUpperCase(), st.defaultCurrency);
  if (has('travel currency') && isCur(val('travel currency').toUpperCase())) ch('travelCurrency', val('travel currency').toUpperCase(), st.travelCurrency);
  if (has('travel currency on')) ch('travelOn', isYes(val('travel currency on')), !!st.travelOn);
  if (has('default account') && val('default account')) ch('defaultAccount', val('default account'), (acct(st.defaultAccount) || {}).name || '');
  if (has('current trip')) ch('activeTrip', val('current trip'), (trip(st.activeTrip) || {}).name || '');
  if (has('appearance') && THEMES.includes(low(val('appearance')))) ch('theme', low(val('appearance')), st.theme || 'auto');
  if (has('joe mode')) ch('joeMode', isYes(val('joe mode')), !!st.joeMode);
  p.total = p.cats.length + p.catUpd.length + p.accts.length + p.acctUpd.length + p.trips.length + p.tripUpd.length + p.recur.length + p.goals.length + Object.keys(p.budgets).length + Object.keys(p.settings).length;
  return p;
}
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
function describePlan(p) {
  const part = (label, add, upd) => (add || upd) && `${label}: ${[add && `${add} new`, upd && `${upd} updated`].filter(Boolean).join(', ')}`;
  const nb = Object.keys(p.budgets).length, ns = Object.keys(p.settings).length;
  return [part('Subscriptions & recurring', p.recur.length), part('Trips', p.trips.length, p.tripUpd.length), part('Categories', p.cats.length, p.catUpd.length),
    part('Accounts', p.accts.length, p.acctUpd.length), nb && `Budgets for ${plural(nb, 'month')}`, part('Savings goals', p.goals.length), ns && `${plural(ns, 'setting')} changed`].filter(Boolean);
}

async function importCsv(files) {
  const { out, sections, incomeSkipped, badRows, futureSkipped } = await readImportFiles(files);
  const p = planSections(sections);
  const tripKnown = n => trips().some(x => low(x.name) === low(n)) || p.trips.some(x => low(x.name) === low(n));
  const recurKnown = n => S.recur.some(x => low(x.name) === low(n)) || p.recur.some(x => low(x.name) === low(n));
  // Skip expenses already on the device, so importing the same file twice is harmless.
  // Ones already here still pick up their trip and subscription if they don't have one.
  const have = {}, retag = [];
  const key = (d, c, e, n) => `${d}|${low(c)}|${(+e).toFixed(2)}|${low(n)}`;
  for (const t of S.tx) if (t.type === 'expense') (have[key(t.date, cat(t.categoryId).name, eurOf(t), t.note)] ||= []).push(t);
  const fresh = out.filter(r => {
    const list = have[key(r.date, r.catName, r.eur, r.note)];
    if (!list || !list.length) return true;
    const t = list.shift();
    if ((r.tripName && !t.tripId && tripKnown(r.tripName)) || (r.subName && !t.recurringId && recurKnown(r.subName))) retag.push([t, r]);
    return false;
  });
  const dupes = out.length - fresh.length;
  // Trips named on expenses but missing from the Trips table are added too.
  for (const r of [...fresh, ...retag.map(x => x[1])]) if (r.tripName && !tripKnown(r.tripName)) { p.trips.push({ name: r.tripName, icon: '✈️' }); p.total++; }
  if (!fresh.length && !p.total && !retag.length) {
    toast(out.length ? 'Nothing new to import' : 'Nothing to import in that file', { sub: out.length ? `All ${out.length} entries are already here.` : (incomeSkipped ? `${incomeSkipped} income rows skipped.` : '') });
    return { count: 0 };
  }
  const uniq = list => list.filter((n, i, a) => a.findIndex(x => low(x) === low(n)) === i);
  const catByName = Object.fromEntries(catsOf('expense').map(c => [low(c.name), c]));
  const acctByName = Object.fromEntries(S.accts.map(a => [low(a.name), a]));
  const newCats = uniq([...fresh.map(r => r.catName), ...p.recur.map(r => r.catName)].filter(n => !catByName[low(n)] && !p.cats.some(c => low(c.name) === low(n))));
  const newAccts = uniq([...fresh.map(r => r.acctName), ...p.recur.map(r => r.acctName)].filter(n => n && !acctByName[low(n)] && !p.accts.some(a => low(a.name) === low(n))));
  // Monthly totals land on top of whatever is already recorded for that month, so say which months overlap.
  const totalMonths = new Set(fresh.filter(r => r.month).map(r => r.month));
  const overlap = [...new Set(S.tx.filter(t => t.type === 'expense' && !t.imported && totalMonths.has(t.date.slice(0, 7))).map(t => t.date.slice(0, 7)))].sort();
  const extra = [dupes && `${plural(dupes, 'expense')} already here (skipped)`, retag.length && `Trip or subscription added to ${plural(retag.length, 'expense')} already here`,
    incomeSkipped && `${incomeSkipped} income rows skipped`, badRows && `${badRows} unreadable rows skipped`,
    futureSkipped && `${futureSkipped} future month${futureSkipped === 1 ? '' : 's'} skipped`,
    totalMonths.size && `Monthly totals for ${totalMonths.size} month${totalMonths.size === 1 ? '' : 's'}`,
    overlap.length && `These months already have expenses, the totals are added on top: ${overlap.map(k => monthName(k)).join(', ')}`,
    ...describePlan(p),
    newCats.length && `New categories: ${newCats.join(', ')}`, newAccts.length && `New accounts: ${newAccts.join(', ')}`].filter(Boolean);
  const title = fresh.length ? `Import ${plural(fresh.length, 'expense')}?` : 'Import from this file?';
  if (!confirm(`${title}${extra.length ? '\n\n' + extra.join('\n') : ''}`)) return { count: 0 };

  // Categories and accounts first, so everything else can point at them.
  let order = catsOf('expense').length;
  const cats = [...p.cats, ...newCats.map(name => ({ name }))].map(r => { const c = { id: uid(), name: r.name, icon: r.icon || '🏷️', color: r.color || PALETTE[order % PALETTE.length], type: 'expense', order: order++, excluded: !!r.excluded }; catByName[low(r.name)] = c; return c; });
  for (const [c, a] of p.catUpd) { c.icon = a.icon; if (a.color) c.color = a.color; c.excluded = a.excluded; cats.push(c); }
  let ao = S.accts.length;
  const accts = [...p.accts, ...newAccts.map(name => ({ name }))].map(r => { const a = { id: uid(), name: r.name, icon: r.icon || '🏦', openingEUR: r.openingEUR || 0, order: ao++ }; acctByName[low(r.name)] = a; return a; });
  for (const [a, x] of p.acctUpd) { a.icon = x.icon; a.openingEUR = x.openingEUR; accts.push(a); }
  const added = list => list.filter(x => !S.cats.includes(x) && !S.accts.includes(x));
  if (cats.length) { await db.bulkPut('categories', cats); S.cats.push(...added(cats)); }
  if (accts.length) { await db.bulkPut('accounts', accts); S.accts.push(...added(accts)); }
  const st = S.settings, defAcct = st.defaultAccount || (accounts()[0] || {}).id;
  const catId = n => (catByName[low(n)] || catByName.other || catsOf('expense')[0]).id;
  const acctId = n => (n && acctByName[low(n)] ? acctByName[low(n)].id : defAcct);
  // Trips live in settings.
  st.trips = trips();
  for (const r of p.trips) st.trips.push({ id: uid(), name: r.name, icon: r.icon });
  for (const [tr, icon] of p.tripUpd) tr.icon = icon;
  const tripId = n => (n && (st.trips.find(x => low(x.name) === low(n)) || {}).id) || null;
  const now = Date.now();
  const recs = p.recur.map((r, i) => ({ id: uid(), name: r.name, type: 'expense', amount: r.amount, currency: r.currency, categoryId: catId(r.catName), accountId: acctId(r.acctName), frequency: r.frequency, anchorDay: r.anchorDay, nextDate: r.nextDate, isSub: r.isSub, active: r.active, createdAt: now + i }));
  if (recs.length) { await db.bulkPut('recurring', recs); S.recur.push(...recs); }
  const recId = n => (n && (S.recur.find(x => low(x.name) === low(n)) || {}).id) || null;
  const goals = p.goals.map((g, i) => ({ id: uid(), ...g, createdAt: now + i, history: [] }));
  if (goals.length) { await db.bulkPut('goals', goals); S.goals.push(...goals); }
  const plan = budgetPlan();
  for (const [mk, b] of Object.entries(p.budgets)) plan[mk] = { mode: b.mode, total: b.total, perCategory: Object.fromEntries(Object.entries(b.perCategory).map(([n, v]) => [catId(n), v])), currency: b.currency };
  const ps = p.settings;
  for (const k of ['currencies', 'defaultCurrency', 'travelCurrency', 'travelOn', 'theme', 'joeMode']) if (k in ps) st[k] = ps[k];
  for (const c of [st.defaultCurrency, st.travelCurrency]) if (c && !st.currencies.includes(c)) st.currencies.push(c);
  if ('defaultAccount' in ps && acctByName[low(ps.defaultAccount)]) st.defaultAccount = acctByName[low(ps.defaultAccount)].id;
  if ('activeTrip' in ps) st.activeTrip = tripId(ps.activeTrip) || '';
  await saveSettings();
  if ('theme' in ps) applyTheme();
  if (('currencies' in ps || 'defaultCurrency' in ps) && navigator.onLine) { try { await fx.refresh(st.currencies); } catch (e) { /* offline */ } }

  for (const [t, r] of retag) {
    if (r.tripName && !t.tripId) t.tripId = tripId(r.tripName);
    if (r.subName && !t.recurringId) t.recurringId = recId(r.subName);
  }
  if (retag.length) await db.bulkPut('transactions', retag.map(x => x[0]));
  const txs = fresh.map((r, i) => ({
    id: uid(), type: 'expense', amount: r.amount, currency: r.currency, categoryId: catId(r.catName), accountId: acctId(r.acctName),
    date: r.date, note: r.note, eur: r.eur, rate: r.currency === 'EUR' ? 1 : Math.round((r.amount / r.eur) * 1e4) / 1e4, rateDate: r.date,
    tripId: tripId(r.tripName), recurringId: recId(r.subName), imported: true, createdAt: now + i,
  }));
  if (txs.length) { await db.bulkPut('transactions', txs); S.tx.push(...txs); sortTx(); }
  const more = describePlan(p).length;
  toast(txs.length ? `${plural(txs.length, 'expense')} imported` : 'Import done', { sub: [more && 'Subscriptions, trips, budgets and settings from the file are restored too', !more && newCats.length && `${plural(newCats.length, 'new category', 'new categories')} added`].filter(Boolean)[0] || '' });
  return { count: txs.length + p.total + retag.length, settings: Object.keys(ps).length > 0 };
}
csvInput.addEventListener('change', async () => {
  const files = [...(csvInput.files || [])];
  csvInput.value = '';
  if (!files.length) return;
  try {
    const res = await importCsv(files);
    if (res.count && importFromWelcome && sheetKind === 'welcome') await A.finishWelcome({ keepSettings: res.settings });
    else render();
  } catch (err) { console.error(err); toast('Import failed', { sub: String(err.message || err) }); }
  importFromWelcome = false;
});

// Make sure the default currency's rate is loaded before building a file with it.
async function ensureExportRate() {
  const c = exportCurSetting();
  if (c !== 'EUR' && !fx.rates()[c]) { try { await fx.refresh([c]); } catch (e) { /* offline: falls back to EUR */ } }
}
function exportFallbackNote() {
  if (exportCur() !== exportCurSetting()) toast(`Exported in ${exportCur()}`, { sub: `No ${exportCurSetting()} rate yet. Go online and try again.` });
}
async function exportPdf(mk) {
  toast('Creating report…');
  try {
    await ensureExportRate();
    const blob = await buildReportPDF(reportData(mk));
    hideToast();
    await offerFile(blob, `expense-report-${mk}.pdf`);
  } catch (e) {
    console.error(e); toast('Could not create the PDF', { sub: String(e.message || e) });
  }
}
async function exportTripPdf(id) {
  const tr = trip(id); if (!tr) return;
  toast('Creating report…');
  try {
    if (tripTx(id).some(t => t.ratePending || typeof t.eur !== 'number')) await resolvePending();
    await ensureExportRate();
    const blob = await buildTripPDF(tripData(tr));
    hideToast();
    await offerFile(blob, tripFileName(tr, 'pdf'));
    exportFallbackNote();
  } catch (e) {
    console.error(e); toast('Could not create the PDF', { sub: String(e.message || e) });
  }
}
// Expenses grouped by date for the "All expenses by date" list in a PDF.
function dayGroups(list) {
  const xc = exportCur(), orig = t => (t.currency !== xc ? money(t.amount, t.currency) : '');
  const all = [];
  for (const t of list) {
    let g = all[all.length - 1];
    if (!g || g.key !== t.date) all.push(g = { key: t.date, label: fmtDate(t.date, { weekday: 'short', day: 'numeric', month: 'short' }), sum: 0, items: [], tx: [] });
    g.sum += eurOf(t);
    const c = cat(t.categoryId);
    g.tx.push(t);
    g.items.push({ title: t.note || c.name, cat: `${c.icon} ${c.name}`, acct: (acct(t.accountId) || {}).name || '', value: fmtX(eurOf(t)), orig: orig(t) });
  }
  all.forEach(g => { g.sumStr = fmtX(g.sum); g.sumNote = foreignNote(g.tx, xc); delete g.tx; });
  return all;
}
function tripData(tr) {
  const list = tripTx(tr.id), xc = exportCur();
  const spent = list.reduce((a, t) => a + eurOf(t), 0);
  const first = list.length ? list[0].date : today(), last = list.length ? list[list.length - 1].date : today();
  const days = Math.round((new Date(last) - new Date(first)) / 864e5) + 1;
  const m = {};
  for (const t of list) m[t.categoryId] = (m[t.categoryId] || 0) + eurOf(t);
  const cats = Object.entries(m).map(([id, v]) => ({ cat: cat(id), value: v })).sort((a, b) => b.value - a.value);
  // One bar per day of the trip (only when it fits on the page).
  const daily = [];
  if (days > 1 && days <= 45) for (let d = first; d <= last; d = addDays(d, 1)) daily.push({ d, v: list.filter(t => t.date === d).reduce((a, t) => a + eurOf(t), 0) });
  const orig = t => (t.currency !== xc ? money(t.amount, t.currency) : '');
  const top = [...list].sort((a, b) => eurOf(b) - eurOf(a)).slice(0, 10)
    .map(t => ({ date: fmtDate(t.date, { day: 'numeric', month: 'short' }), title: t.note || cat(t.categoryId).name, cat: `${cat(t.categoryId).icon} ${cat(t.categoryId).name}`, value: fmtX(eurOf(t)), orig: orig(t) }));
  return {
    title: tr.name, span: list.length ? dateSpan(list) : 'No expenses yet', currency: xc,
    generated: fmtDate(today(), { day: 'numeric', month: 'long', year: 'numeric' }),
    foreignNote: foreignNote(list, xc),
    kpis: [
      { label: 'Total spent', value: fmtX(spent), sub: `${list.length} expense${list.length === 1 ? '' : 's'}` },
      { label: 'Days', value: String(list.length ? days : 0), sub: list.length ? dateSpan(list) : '' },
      { label: 'Average per day', value: fmtX(list.length ? spent / days : 0), sub: '' },
      cats[0] ? { label: 'Top category', value: `${cats[0].cat.icon} ${cats[0].cat.name}`, sub: `${fmtX(cats[0].value)} · ${Math.round(cats[0].value / (spent || 1) * 100)}% of spend` } : { label: 'Top category', value: '–', sub: '' },
    ],
    cats: cats.map(x => ({ name: x.cat.name, icon: x.cat.icon, color: x.cat.color, value: x.value, valueStr: fmtX(x.value) })),
    catsDonut: topN(cats, 6).map(x => ({ value: x.value, color: x.cat.color })),
    spentShort: fmtX(spent, { compact: true }), fmtShort: v => fmtX(v, { compact: true }),
    daily: daily.map(x => x.v), dailyLabels: daily.map((x, i) => (i === 0 || (i + 1) % 5 === 0) ? fmtDate(x.d, { day: 'numeric', month: 'short' }) : ''),
    top, all: dayGroups(list), allTotal: `${list.length} expense${list.length === 1 ? '' : 's'} · total ${fmtX(spent)}`,
  };
}
function reportData(mk) {
  // The PDF is an export, so it includes categories that are excluded from spending.
  // Only the budget comparison leaves them out, the same as in the app.
  const m = monthStats(mk, true), pk = addMonthsKey(mk, -1), p = monthStats(pk, true);
  const B = totalBudgetEUR(mk), hasB = hasBudget(mk), left = B - monthStats(mk).spent, dim = daysInMonth(mk);
  const isCur = mk === curMonth(), daysUsed = isCur ? +today().slice(8) : dim;
  const chg = p.spent > 0 ? (m.spent - p.spent) / p.spent : null;
  const green = '#248a3d', red = '#d70015';
  const cats = byCategory(mk + '-01', mk + '-31', true);
  const daily = Array.from({ length: dim }, () => 0);
  for (const t of S.tx) if (t.type === 'expense' && t.date.startsWith(mk)) daily[+t.date.slice(8) - 1] += eurOf(t);
  const busiest = daily.reduce((bi, v, i) => (v > daily[bi] ? i : bi), 0);
  const zero = daily.slice(0, daysUsed).filter(v => v === 0).length;
  const months = Array.from({ length: 6 }, (_, i) => addMonthsKey(mk, i - 5)).map(k => { const v = monthStats(k, true).spent; return { label: monthName(k, 'short', false), value: v, valueStr: v ? fmtX(v, { compact: true }) : '', budget: hasBudget(k) ? totalBudgetEUR(k) : 0 }; });
  // Entries recorded in another currency (e.g. while travelling) keep a small note with the original amount.
  const xc = exportCur(), orig = t => (t.currency !== xc ? money(t.amount, t.currency) : '');
  const monthExp = S.tx.filter(t => t.type === 'expense' && t.date.startsWith(mk)).sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0));
  const all = dayGroups(monthExp);
  const top = S.tx.filter(t => t.type === 'expense' && t.date.startsWith(mk)).sort((a, b) => eurOf(b) - eurOf(a)).slice(0, 10)
    .map(t => ({ date: fmtDate(t.date, { day: 'numeric', month: 'short' }), title: t.note || cat(t.categoryId).name, cat: `${cat(t.categoryId).icon} ${cat(t.categoryId).name}`, value: fmtX(eurOf(t)), orig: orig(t) }));
  const rec = S.recur.filter(r => r.active && r.type === 'expense').sort((a, b) => monthlyEquivalentEUR(b) - monthlyEquivalentEUR(a));
  const recMonthly = rec.reduce((a, r) => a + monthlyEquivalentEUR(r), 0);
  return {
    month: monthName(mk), currency: exportCur(), generated: fmtDate(today(), { day: 'numeric', month: 'long', year: 'numeric' }),
    headline: hasB ? (left >= 0 ? `Under budget by ${fmtX(left)}` : `Over budget by ${fmtX(-left)}`) : (chg != null ? `${chg <= 0 ? 'Down' : 'Up'} ${Math.abs(Math.round(chg * 100))}% vs ${monthName(pk, 'long', false)}` : ''),
    headlineGood: hasB ? left >= 0 : (chg == null || chg <= 0),
    kpis: [
      { label: isCur ? 'Spent so far' : 'Total spent', value: fmtX(m.spent), sub: `${m.count} expense${m.count === 1 ? '' : 's'}` },
      hasB ? { label: 'Monthly budget', value: fmtX(B, { whole: true }), sub: left >= 0 ? `${fmtX(left)} left` : `${fmtX(-left)} over`, subColor: left >= 0 ? green : red }
        : { label: 'Average per day', value: fmtX(m.spent / daysUsed), sub: `${daysUsed} days` },
      { label: `vs ${monthName(pk, 'long', false)}`, value: chg == null ? '–' : `${chg <= 0 ? '↓' : '↑'} ${Math.abs(Math.round(chg * 100))}%`, color: chg == null ? undefined : chg <= 0 ? green : red, sub: `${monthName(pk, 'short', false)}: ${fmtX(p.spent, { whole: true })}` },
      cats[0] ? { label: 'Top category', value: `${cats[0].cat.icon} ${cats[0].cat.name}`, sub: `${fmtX(cats[0].value)} · ${Math.round(cats[0].value / (m.spent || 1) * 100)}% of spend` } : { label: 'Top category', value: '–', sub: '' },
    ],
    cats: cats.map(x => ({ name: x.cat.name, icon: x.cat.icon, color: x.cat.color, value: x.value, valueStr: fmtX(x.value), budget: catBudgetEUR(x.cat.id, mk), budgetStr: fmtX(catBudgetEUR(x.cat.id, mk), { whole: true }) })),
    catsDonut: topN(cats, 6).map(x => ({ value: x.value, color: x.cat.color })),
    hasCatBudgets: hasB && budgetFor(mk).mode === 'category',
    spentShort: fmtX(m.spent, { compact: true }),
    daily, dailyBudget: hasB ? B / dim : null,
    dailyNote: m.spent ? `Busiest day: ${fmtDate(`${mk}-${pad(busiest + 1)}`, { weekday: 'short', day: 'numeric', month: 'short' })} (${fmtX(daily[busiest])}). ${zero} day${zero === 1 ? '' : 's'} with no spending.${hasB ? ` Dashed line = even daily share of your budget (${fmtX(B / dim)}).` : ''}` : 'No spending recorded this month.',
    months, budget: hasB ? B : 0, fmtShort: v => fmtX(v, { compact: true }),
    foreignNote: foreignNote(monthExp, xc),
    top, all, allTotal: `${monthExp.length} expense${monthExp.length === 1 ? '' : 's'} · total ${fmtX(m.spent)}`,
    recurring: rec.map(r => ({ name: r.name, freq: freqLabel(r.frequency) + (r.isSub ? ' · subscription' : ''), amount: money(r.amount, r.currency) })),
    recurringTotal: rec.length ? `≈ ${fmtX(recMonthly)} per month · ${fmtX(recMonthly * 12, { whole: true })} per year` : '',
  };
}

// ---------------------------------------------------------------- monthly CSV prompt
function maybeMonthlyPrompt() {
  const cm = curMonth(), lm = addMonthsKey(cm, -1);
  if (!S.settings.onboarded || S.settings.lastCsvPromptMonth === cm) return;
  if (!S.tx.some(t => t.date.startsWith(lm))) { S.settings.lastCsvPromptMonth = cm; saveSettings(); return; }
  promptActive = true;
  toast(`📄 ${monthName(lm, 'long', false)} is complete`, { sub: 'Download last month\'s summary CSV or PDF report?', actions: [['PDF', 'toastPdf', true], ['CSV', 'toastCsv']], persist: true });
}
function markPrompted() {
  if (!promptActive) return;
  promptActive = false; S.settings.lastCsvPromptMonth = curMonth(); saveSettings();
}

// ---------------------------------------------------------------- theme
// Browser/status-bar colours; keep in step with --bg in styles.css.
const THEME_LIGHT = '#f1eee4', THEME_DARK = '#0d0d0d';
function applyTheme() {
  const t = S.settings ? S.settings.theme : 'auto';
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('theme', t); } catch (e) { /* ignore */ }
  document.querySelectorAll('meta[name="theme-color"]').forEach(m => {
    const light = (m.media || '').includes('light');
    m.content = t === 'dark' ? THEME_DARK : t === 'light' ? THEME_LIGHT : light ? THEME_LIGHT : THEME_DARK;
  });
}

// ---------------------------------------------------------------- drafts
function newTxDraft() {
  const st = S.settings;
  return { type: 'expense', amount: '', currency: entryCur(), categoryId: '', accountId: st.defaultAccount || (accounts()[0] || {}).id, date: today(), note: '', tripId: activeTrip() };
}
function captureDraft() {
  const d = S.draft; if (!d) return;
  for (const k of ['amount', 'currency', 'date', 'accountId', 'note', 'categoryId', 'name', 'frequency', 'nextDate', 'repeat', 'tripId']) if (field(k)) d[k] = field(k).value;
  if (field('isSub')) d.isSub = field('isSub').checked;
  if (field('active')) d.active = field('active').checked;
}
function rerenderDraftSheet() {
  const scroll = sheet.scrollTop;
  sheet.innerHTML = sheetKind === 'recurring' ? sRecurring(S.draft) : sTx(S.draft);
  if (S.draft.repeat && field('repeat')) { field('repeat').value = S.draft.repeat; toggleSubRow(); }
  if (S.draft.isSub && field('isSub')) field('isSub').checked = true;
  sheet.scrollTop = scroll;
  updateConvHint();
}
function toggleSubRow() {
  const row = sheet.querySelector('.sub-row');
  if (row) row.hidden = val('repeat') === 'never' || val('repeat') === '';
}

// ---------------------------------------------------------------- actions
const A = {
  tab(el) { S.tab = el.dataset.v; S.stack = []; render(); top0(); },
  push(el) { S.stack.push(el.dataset.v); render(); top0(); },
  back() { S.stack.pop(); render(); top0(); },
  homeRange(el) { S.ui.homeRange = el.dataset.v; render(); },
  insRange(el) { S.ui.insRange = el.dataset.v; render(); },
  txType(el) { S.ui.txType = el.dataset.v; S.ui.txLimit = 120; render(); },
  moreTx() { S.ui.txLimit += 150; $('txList').innerHTML = vTxList(); },
  goalsTab(el) { S.ui.goalsTab = el.dataset.v; render(); },
  catsType(el) { S.ui.catsType = el.dataset.v; render(); },

  // filter
  openFilter() { openSheet(sFilter(), 'filter'); },
  applyFilter() {
    const num = n => { const v = val(n).trim(); return v === '' ? '' : String(parseAmount(v)); };
    let min = num('min'), max = num('max');
    if (min !== '' && max !== '' && +min > +max) [min, max] = [max, min];
    S.ui.filter = { month: val('month'), cat: val('cat'), acct: val('acct'), cur: val('cur'), min, max };
    S.ui.txLimit = 120; closeSheet(); render();
  },
  clearFilter() { S.ui.filter = { month: '', cat: '', acct: '', cur: '', min: '', max: '' }; S.ui.search = ''; if (sheetKind) closeSheet(); render(); },

  // budgets
  budgetMonth(el) {
    const cur = S.ui.budgetMonth || curMonth();
    const next = addMonthsKey(cur, +el.dataset.v);
    if (next > curMonth()) return;
    S.ui.budgetMonth = next; render();
  },
  // Edits the month shown in Budgets (data-v), or the current month from elsewhere.
  editBudget(el) { budgetMk = (el && el.dataset.v) || curMonth(); budgetMode = budgetFor(budgetMk).mode; openSheet(sBudget(budgetMk), 'budget'); },
  budgetMode(el) {
    budgetMode = el.dataset.v;
    sheet.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b.dataset.v === budgetMode));
    $('budTotal').hidden = budgetMode !== 'total'; $('budCats').hidden = budgetMode !== 'category';
  },
  async saveBudget() {
    const per = {};
    sheet.querySelectorAll('[data-cat]').forEach(i => { const n = parseAmount(i.value); if (n > 0) per[i.dataset.cat] = round2(n); });
    const total = round2(parseAmount(val('total')));
    if (budgetMode === 'total' && !(total > 0)) return toast('Enter a monthly amount');
    if (budgetMode === 'category' && !Object.keys(per).length) return toast('Set at least one category limit');
    setBudget(budgetMk, { mode: budgetMode, total, perCategory: per, currency: dispCur() });
    await saveSettings(); closeSheet(); render(); toast(budgetMk < curMonth() ? `Budget saved for ${monthName(budgetMk, 'long', false)}` : 'Budget saved');
  },
  async clearBudget() {
    if (!confirm(budgetMk < curMonth() ? `Remove the budget for ${monthName(budgetMk)}?` : 'Remove your budget from this month on?')) return;
    setBudget(budgetMk, { mode: 'total', total: 0, perCategory: {}, currency: dispCur() });
    await saveSettings(); closeSheet(); render();
  },
  async inheritBudget() {
    setBudget(budgetMk, null);
    await saveSettings(); closeSheet(); render(); toast(`${monthName(budgetMk, 'long', false)} follows the month before again`);
  },

  // transactions
  addTx() {
    S.draft = newTxDraft();
    openSheet(sTx(S.draft), 'tx');
    focusTop(field('amount'));
  },
  editTx(el) {
    const t = S.tx.find(x => x.id === el.dataset.id); if (!t) return;
    S.draft = { ...t };
    openSheet(sTx(S.draft), 'tx');
    updateConvHint();
  },
  draftType(el) {
    captureDraft();
    if (S.draft.type !== el.dataset.v) { S.draft.type = el.dataset.v; S.draft.categoryId = ''; }
    rerenderDraftSheet();
  },
  pickCat(el) {
    field('categoryId').value = el.dataset.id;
    sheet.querySelectorAll('.cat-grid .chip').forEach(c => c.classList.toggle('on', c === el));
  },
  async saveTx() {
    captureDraft();
    const d = S.draft;
    const amount = round2(Math.abs(parseAmount(d.amount)));
    if (!(amount > 0)) { toast('Enter an amount'); field('amount').focus(); return; }
    if (!d.categoryId) return toast('Pick a category');
    if (!d.date) return toast('Pick a date');
    const old = d.id ? S.tx.find(x => x.id === d.id) : null;
    const t = {
      id: d.id || uid(), type: 'expense', amount, currency: d.currency, categoryId: d.categoryId, accountId: d.accountId,
      date: d.date, note: (d.note || '').trim(), tripId: d.tripId || null, createdAt: d.createdAt || Date.now(),
      recurringId: d.recurringId || null, eur: old ? old.eur : null, rate: old ? old.rate : null, rateDate: old ? old.rateDate : null,
    };
    const btn = sheet.querySelector('[data-a="saveTx"]'); if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    if (!old || old.amount !== t.amount || old.currency !== t.currency || old.date !== t.date || typeof old.eur !== 'number') await convert(t);
    if (!d.id && d.repeat && d.repeat !== 'never') {
      const anchorDay = +t.date.slice(8);
      const r = { id: uid(), name: t.note || cat(t.categoryId).name, type: 'expense', amount, currency: t.currency, categoryId: t.categoryId, accountId: t.accountId, frequency: d.repeat, anchorDay, nextDate: advance(t.date, d.repeat, anchorDay), isSub: !!d.isSub, active: true, createdAt: Date.now() };
      await upsert('recur', r);
      t.recurringId = r.id;
    }
    await upsert('tx', t);
    if (t.accountId) { S.settings.lastAccount = t.accountId; }
    closeSheet();
    const added = d.repeat && d.repeat !== 'never' ? await processRecurring() : 0;
    render();
    toast(`${old ? 'Saved' : 'Expense added'}${t.ratePending ? ' · rate will update when online' : ''}${added ? ` · ${added} repeat${added === 1 ? '' : 's'} filled in` : ''}`);
  },
  async deleteTx() {
    if (!confirm('Delete this expense?')) return;
    await remove('tx', S.draft.id); closeSheet(); render(); toast('Deleted');
  },

  // recurring
  newRecurring() {
    const st = S.settings;
    S.draft = { type: 'expense', name: '', amount: '', currency: st.defaultCurrency, categoryId: '', accountId: st.defaultAccount, frequency: 'monthly', nextDate: today(), isSub: true, active: true };
    openSheet(sRecurring(S.draft), 'recurring');
  },
  editRecurring(el) {
    const r = S.recur.find(x => x.id === el.dataset.id); if (!r) return;
    S.draft = { ...r }; openSheet(sRecurring(S.draft), 'recurring');
  },
  async saveRecurring() {
    captureDraft();
    const d = S.draft, amount = round2(Math.abs(parseAmount(d.amount)));
    if (!d.name.trim()) return toast('Give it a name');
    if (!(amount > 0)) return toast('Enter an amount');
    if (!d.categoryId) return toast('Pick a category');
    if (!d.nextDate) return toast('Pick a date');
    const r = { ...d, id: d.id || uid(), type: 'expense', name: d.name.trim(), amount, anchorDay: +d.nextDate.slice(8), active: d.id ? !!d.active : true, createdAt: d.createdAt || Date.now() };
    delete r.repeat;
    await upsert('recur', r);
    closeSheet();
    const added = await processRecurring();
    render();
    toast(d.id ? 'Saved' : 'Recurring payment added', added ? { sub: `${added} payment${added === 1 ? '' : 's'} up to today added to transactions` } : {});
  },
  async deleteRecurring() {
    if (!confirm('Delete this recurring payment? Past transactions stay.')) return;
    await remove('recur', S.draft.id); closeSheet(); render();
  },

  // goals
  newGoal() {
    S.draft = { name: '', icon: '🚗', color: '#007aff', target: '', saved: '', currency: dispCur(), targetDate: '' };
    openSheet(sGoal(S.draft), 'goal');
  },
  editGoal(el) {
    const g = S.goals.find(x => x.id === el.dataset.id); if (!g) return;
    S.draft = { ...g }; openSheet(sGoal(S.draft), 'goal');
  },
  pickEmoji(el) {
    field('icon').value = el.dataset.v;
    sheet.querySelectorAll('.emo').forEach(b => b.classList.toggle('on', b === el));
  },
  pickColor(el) {
    field('color').value = el.dataset.v;
    sheet.querySelectorAll('.sw').forEach(b => b.classList.toggle('on', b === el));
    const p = $('catPrev'); if (p) p.style.setProperty('--c', el.dataset.v);
  },
  async saveGoal() {
    const target = round2(parseAmount(val('target')));
    if (!val('name').trim()) return toast('Give your goal a name');
    if (!(target > 0)) return toast('Enter a goal amount');
    const d = S.draft;
    const g = { ...d, id: d.id || uid(), name: val('name').trim(), icon: val('icon'), color: val('color'), target, saved: Math.max(0, round2(parseAmount(val('saved')))), currency: val('currency'), targetDate: val('targetDate'), createdAt: d.createdAt || Date.now(), history: d.history || [] };
    await upsert('goals', g); closeSheet(); render(); toast(d.id ? 'Goal saved' : 'Goal created');
  },
  async deleteGoal() {
    if (!confirm('Delete this goal?')) return;
    await remove('goals', S.draft.id); closeSheet(); render();
  },
  addToGoal(el) {
    const g = S.goals.find(x => x.id === el.dataset.id); if (!g) return;
    openSheet(sGoalAdd(g), 'goalAdd'); focusTop(field('amount'));
  },
  async saveGoalAdd(el) {
    const g = S.goals.find(x => x.id === el.dataset.id); if (!g) return;
    const n = round2(parseAmount(val('amount')));
    if (!n) return toast('Enter an amount');
    g.saved = Math.max(0, round2(g.saved + n));
    g.history = [...(g.history || []), { date: today(), amount: n }];
    await upsert('goals', g); closeSheet(); render();
    toast(g.saved >= g.target ? '🎉 Goal reached!' : `${money(n, g.currency)} added`);
  },

  // accounts
  newAccount() { S.draft = { name: '', icon: '🏦', opening: '' }; openSheet(sAccount(S.draft), 'account'); },
  editAccount(el) {
    const a = S.accts.find(x => x.id === el.dataset.id); if (!a) return;
    S.draft = { ...a, opening: a.openingEUR ? round2(eurToCur(a.openingEUR, dispCur())) : '' };
    openSheet(sAccount(S.draft), 'account');
  },
  async saveAccount() {
    if (!val('name').trim()) return toast('Give the account a name');
    const d = S.draft;
    const a = { id: d.id || uid(), name: val('name').trim(), icon: val('icon') || '🏦', openingEUR: d.openingEUR || 0, order: d.order ?? S.accts.length };
    await upsert('accts', a);
    if (field('isDefault').checked) { S.settings.defaultAccount = a.id; await saveSettings(); }
    closeSheet(); render();
  },
  async deleteAccount() {
    const d = S.draft;
    if (S.accts.length <= 1) return toast('You need at least one account');
    const other = accounts().find(a => a.id !== d.id);
    const used = S.tx.filter(t => t.accountId === d.id);
    if (!confirm(used.length ? `Delete "${d.name}"? Its ${used.length} expenses move to "${other.name}".` : `Delete "${d.name}"?`)) return;
    for (const t of used) { t.accountId = other.id; await upsert('tx', t); }
    for (const r of S.recur.filter(r => r.accountId === d.id)) { r.accountId = other.id; await upsert('recur', r); }
    if (S.settings.defaultAccount === d.id) { S.settings.defaultAccount = other.id; await saveSettings(); }
    await remove('accts', d.id); closeSheet(); render();
  },

  // categories
  newCategory() { S.draft = { name: '', icon: '🏷️', color: PALETTE[catsOf('expense').length % PALETTE.length], type: 'expense' }; openSheet(sCategory(S.draft), 'category'); },
  editCategory(el) {
    const c = S.cats.find(x => x.id === el.dataset.id); if (!c) return;
    S.draft = { ...c }; openSheet(sCategory(S.draft), 'category');
  },
  async saveCategory() {
    if (!val('name').trim()) return toast('Give the category a name');
    const d = S.draft;
    const c = { ...d, id: d.id || uid(), name: val('name').trim(), icon: val('icon') || '🏷️', color: val('color'), order: d.order ?? catsOf(d.type).length, excluded: !field('counted').checked };
    await upsert('cats', c); closeSheet(); render();
  },
  async deleteCategory() {
    const d = S.draft;
    const others = catsOf(d.type).filter(c => c.id !== d.id);
    if (!others.length) return toast('You need at least one category');
    const target = others.find(c => /other/i.test(c.name)) || others[others.length - 1];
    const used = S.tx.filter(t => t.categoryId === d.id);
    if (!confirm(used.length ? `Delete "${d.name}"? Its ${used.length} expenses move to "${target.name}".` : `Delete "${d.name}"?`)) return;
    for (const t of used) { t.categoryId = target.id; await upsert('tx', t); }
    for (const r of S.recur.filter(r => r.categoryId === d.id)) { r.categoryId = target.id; await upsert('recur', r); }
    if (removeCatBudget(d.id)) await saveSettings();
    await remove('cats', d.id); closeSheet(); render();
  },

  // trips
  newTrip() { S.draft = { name: '', icon: '✈️' }; openSheet(sTrip(S.draft), 'trip'); },
  editTrip(el) {
    const tr = trip(el.dataset.id); if (!tr) return;
    S.draft = { ...tr }; openSheet(sTrip(S.draft), 'trip');
  },
  async saveTrip() {
    const name = val('name').trim();
    if (!name) return toast('Give the trip a name');
    const st = S.settings, d = S.draft;
    st.trips = trips();
    const tr = { id: d.id || uid(), name, icon: val('icon').trim() || '✈️' };
    const i = st.trips.findIndex(x => x.id === tr.id);
    if (i >= 0) st.trips[i] = tr; else st.trips.push(tr);
    if (field('isActive').checked) st.activeTrip = tr.id;
    else if (st.activeTrip === tr.id) st.activeTrip = '';
    await saveSettings(); closeSheet(); render();
  },
  async deleteTrip() {
    const d = S.draft, st = S.settings, used = S.tx.filter(t => t.tripId === d.id);
    if (!confirm(used.length ? `Delete "${d.name}"? Its ${used.length} expenses stay, without a trip.` : `Delete "${d.name}"?`)) return;
    for (const t of used) { t.tripId = null; await upsert('tx', t); }
    st.trips = trips().filter(x => x.id !== d.id);
    if (st.activeTrip === d.id) st.activeTrip = '';
    await saveSettings(); closeSheet(); render();
  },

  // currencies & theme
  async toggleCur(el) {
    const c = el.dataset.v, st = S.settings;
    if (st.currencies.includes(c)) {
      if (c === st.defaultCurrency) return toast('That is your default currency');
      if (c === S.settings.travelCurrency && S.settings.travelOn) return toast('That is your travel currency');
      st.currencies = st.currencies.filter(x => x !== c);
    } else {
      st.currencies.push(c);
      if (!fx.rates()[c]) fx.refresh([c]).then(render).catch(() => {});
    }
    await saveSettings(); render();
  },
  theme(el) { S.settings.theme = el.dataset.v; applyTheme(); saveSettings(); render(); },

  // calendar
  calMode(el) { S.ui.calMode = el.dataset.v; render(); },
  calNav(el) {
    const n = +el.dataset.v, u = S.ui;
    if (u.calMode === 'month') u.calMonth = addMonthsKey(u.calMonth || curMonth(), n);
    else if (u.calMode === 'week') { const t = today(); const d = new Date(); const w = (d.getDay() + 6) % 7; u.calWeek = addDays(u.calWeek || addDays(t, -w), 7 * n); }
    else u.calYear = (u.calYear || +today().slice(0, 4)) + n;
    render();
  },
  calSel(el) { S.ui.calSel = el.dataset.v; render(); },
  calJump(el) { S.ui.calMode = 'month'; S.ui.calMonth = el.dataset.v.slice(0, 7); S.ui.calSel = el.dataset.v; render(); },
  calSelMonth(el) { S.ui.calSelMonth = el.dataset.v; render(); },
  calGroup(el) {
    S.tab = 'tx'; S.stack = []; S.ui.search = ''; S.ui.txType = 'all';
    S.ui.filter = { month: el.dataset.m, cat: el.dataset.cat, acct: '' };
    render(); top0();
  },

  // data
  async backup() {
    const data = { app: 'expense-tracker', version: 1, exportedAt: new Date().toISOString(), transactions: S.tx, categories: S.cats, accounts: S.accts, recurring: S.recur, goals: S.goals, settings: S.settings };
    await offerFile(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), `expenses-backup-${today()}.json`);
  },
  restore() { $('restoreInput').value = ''; $('restoreInput').click(); },
  async eraseAll() {
    if (!confirm('Erase ALL data on this device? This cannot be undone.')) return;
    if (!confirm('Really erase everything? Consider making a backup first.')) return;
    await db.clearAll();
    try { localStorage.removeItem('theme'); } catch (e) { /* ignore */ }
    location.reload();
  },
  makeCsv(el) { exportCsv(el.dataset.v); },
  makeAllCsv() { exportAllCsv(); },
  makeMonthsCsv() { exportMonthsCsv(); },
  importCsv() { importFromWelcome = sheetKind === 'welcome'; csvInput.value = ''; csvInput.click(); },
  makePdf(el) { exportPdf(el.dataset.v); },
  makeTripCsv(el) { exportTripCsv(el.dataset.id || ($('reportTrip') || {}).value); },
  makeTripPdf(el) { exportTripPdf(el.dataset.id || ($('reportTrip') || {}).value); },
  async shareFile() {
    if (!pendingFile) return closeSheet();
    try { await navigator.share({ files: [pendingFile], title: pendingFile.name }); } catch (e) { if (!e || e.name !== 'AbortError') download(pendingFile); }
    closeSheet();
  },

  // toasts
  toastClose() { markPrompted(); hideToast(); },
  toastCsv() { const lm = addMonthsKey(curMonth(), -1); markPrompted(); hideToast(); exportCsv(lm); },
  toastPdf() { const lm = addMonthsKey(curMonth(), -1); markPrompted(); hideToast(); exportPdf(lm); },

  // welcome
  // keepSettings: an imported All data CSV already brought the currencies and budgets back.
  async finishWelcome(opts) {
    const keep = !!(opts && opts.keepSettings);
    const st = S.settings, cur = keep ? st.defaultCurrency : (val('cur') || 'EUR'), b = keep ? 0 : round2(parseAmount(val('budget')));
    if (!keep) {
      st.defaultCurrency = cur;
      st.currencies = [...new Set([cur, 'EUR', 'GBP', 'USD'])];
    }
    if (b > 0) setBudget(curMonth(), { mode: 'total', total: b, perCategory: {}, currency: cur });
    st.onboarded = true;
    st.lastCsvPromptMonth = curMonth();
    await saveSettings();
    closeSheet();
    if (!fx.rates()[cur]) { try { await fx.refresh([cur]); } catch (e) { /* offline */ } }
    render();
  },

  closeSheet() { if (sheetKind === 'welcome') return; closeSheet(); },
};

// ---------------------------------------------------------------- events
document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]');
  if (!el || el.disabled) return;
  const fn = A[el.dataset.a];
  if (!fn) return;
  e.preventDefault();
  Promise.resolve(fn(el, e)).catch(err => { console.error(err); toast('Something went wrong', { sub: String(err.message || err) }); });
});

document.addEventListener('input', e => {
  const el = e.target;
  if (el.id === 'txSearch') { S.ui.search = el.value; S.ui.txLimit = 120; $('txList').innerHTML = vTxList(); }
  else if (el.id === 'curSearch') {
    S.ui.curSearch = el.value; const pos = el.selectionStart; render();
    const n = $('curSearch'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (err) { /* ignore */ } }
  }
  else if (el.classList.contains('amount-in')) {
    // iOS Safari sometimes keeps painting the big "0.00" placeholder after you start typing
    // (the sheet is still animating in). Dropping the placeholder while there is a value forces a repaint.
    if (!el.dataset.ph) el.dataset.ph = el.getAttribute('placeholder') || '';
    el.setAttribute('placeholder', el.value ? '' : el.dataset.ph);
    if (el.name === 'amount' && sheet.contains(el)) updateConvHint();
  }
  else if (el.name === 'icon' && sheetKind === 'category') { const p = $('catPrev'); if (p) p.textContent = el.value || '🏷️'; }
});

document.addEventListener('change', async e => {
  const el = e.target, k = el.dataset.change;
  if (!k) return;
  if (k === 'convHint') updateConvHint();
  else if (k === 'repeat') toggleSubRow();
  else if (k === 'defaultCurrency') {
    S.settings.defaultCurrency = el.value;
    if (!S.settings.currencies.includes(el.value)) S.settings.currencies.push(el.value);
    await saveSettings();
    if (!fx.rates()[el.value]) { try { await fx.refresh([el.value]); } catch (err) { /* offline */ } }
    render(); toast(`Showing amounts in ${el.value}`);
  } else if (k === 'travelOn' || k === 'travelCurrency') {
    const st = S.settings;
    if (k === 'travelOn') st.travelOn = el.checked; else { st.travelCurrency = el.value; st.travelOn = true; }
    if (!st.travelCurrency || st.travelCurrency === st.defaultCurrency) st.travelCurrency = st.currencies.find(c => c !== st.defaultCurrency) || 'USD';
    if (!st.currencies.includes(st.travelCurrency)) st.currencies.push(st.travelCurrency);
    await saveSettings();
    if (st.travelOn && !fx.rates()[st.travelCurrency]) { try { await fx.refresh([st.travelCurrency]); } catch (err) { /* offline */ } }
    render();
    toast(st.travelOn ? `✈️ Travel currency: ${st.travelCurrency}` : 'Travel currency off', { sub: st.travelOn ? `New expenses start in ${st.travelCurrency}. Totals stay in ${st.defaultCurrency}.` : `New expenses start in ${st.defaultCurrency}. Earlier entries keep their original amounts.` });
  } else if (k === 'reportMonth') { S.ui.reportMonth = el.value; render(); }
  else if (k === 'reportTrip') S.ui.reportTrip = el.value;
  else if (k === 'joeMode') {
    S.settings.joeMode = el.checked; await saveSettings(); render();
    toast(el.checked ? '🙈 Joe Mode on' : 'Joe Mode off', { sub: el.checked ? 'Totals are hidden. Everything is still tracked and exported.' : '' });
  }
});

$('restoreInput').addEventListener('change', async e => {
  const f = e.target.files && e.target.files[0]; if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (data.app !== 'expense-tracker' || !Array.isArray(data.transactions)) throw new Error('This is not a backup from this app.');
    if (!confirm(`Restore backup from ${(data.exportedAt || '').slice(0, 10)} with ${data.transactions.length} transactions? Everything currently on this device is replaced.`)) return;
    await db.clearAll();
    await db.bulkPut('transactions', data.transactions);
    await db.bulkPut('categories', data.categories || []);
    await db.bulkPut('accounts', data.accounts || []);
    await db.bulkPut('recurring', data.recurring || []);
    await db.bulkPut('goals', data.goals || []);
    await db.kvSet('settings', { ...data.settings, onboarded: true, lastCsvPromptMonth: curMonth() });
    await load(); await migrateCurrencies(); applyTheme(); render(); toast('Backup restored');
  } catch (err) { toast('Restore failed', { sub: String(err.message || err) }); }
});

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !S.settings) return;
  if (today() !== lastDay) {
    lastDay = today();
    await fx.init(S.settings.currencies);
    const n = await processRecurring();
    if (!sheetKind) render();
    maybeMonthlyPrompt();
    if (n) toast(`${n} recurring payment${n === 1 ? '' : 's'} added`);
  }
});
window.addEventListener('online', async () => { if (await resolvePending()) render(); });

// ---------------------------------------------------------------- settings migration
// The separate export currency (EUR unless changed) became the default currency, which is now used
// both on screen and in exports. If something else was shown on screen before, it becomes the
// travel currency, switched off, so it's one tap to get it back.
async function migrateCurrencies() {
  const st = S.settings;
  if (!('exportCurrency' in st) && 'travelOn' in st) return;
  const shown = st.defaultCurrency, def = st.exportCurrency || 'EUR';
  delete st.exportCurrency;
  st.defaultCurrency = def;
  st.travelOn = false;
  st.travelCurrency = shown && shown !== def ? shown : (st.travelCurrency || 'USD');
  for (const c of [def, st.travelCurrency]) if (!st.currencies.includes(c)) st.currencies.push(c);
  await saveSettings();
}

// ---------------------------------------------------------------- boot
async function boot() {
  await load();
  let first = false;
  if (!S.settings) {
    const d = defaults();
    await db.bulkPut('categories', d.cats); await db.bulkPut('accounts', d.accts);
    S.cats = d.cats; S.accts = d.accts; S.settings = d.settings;
    await saveSettings();
    first = true;
  }
  if (!S.settings.onboarded) first = true;
  await migrateCurrencies();
  applyTheme();
  render();
  try { await fx.init(S.settings.currencies); } catch (e) { /* offline */ }
  const added = await processRecurring();
  render();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (first) openSheet(sWelcome(), 'welcome');
  else {
    maybeMonthlyPrompt();
    if (added && !promptActive) toast(`${added} recurring payment${added === 1 ? '' : 's'} added`);
  }
  if (await resolvePending()) render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

boot().catch(err => {
  console.error(err);
  main.innerHTML = `<div class="empty"><div class="empty-e">⚠️</div><div class="empty-t">Couldn't start</div><div class="empty-s">${esc(String(err.message || err))}</div></div>`;
});
