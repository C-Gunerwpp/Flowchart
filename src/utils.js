/* Flowchart Studio — utilities
 * HTML-escaping, debounce, datum/week-conversie, geldformatters,
 * kleurberekening en kleine helpers.
 */
(function (FS) {
  'use strict';

  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  /** Escape gebruikersinvoer voor veilig gebruik in innerHTML. */
  function escapeHtml(value) {
    if (value == null) return '';
    return String(value).replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
  }

  /** Escape voor gebruik in dubbele attributen (style/value/etc.). */
  function escapeAttr(value) {
    return escapeHtml(value);
  }

  /** Standaard debounce — voor autosave en metric-keyboard input. */
  function debounce(fn, ms) {
    let timer = null;
    const debounced = function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), ms);
    };
    debounced.cancel = () => clearTimeout(timer);
    debounced.flush = function (...args) {
      clearTimeout(timer);
      fn.apply(this, args);
    };
    return debounced;
  }

  function toIsoDate(date) {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function parseIsoDate(dateStr) {
    if (!dateStr) return null;
    const date = new Date(`${dateStr}T12:00:00`);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  /** Maandag van ISO-week `week` in ISO-weekjaar `isoYear`. */
  function isoWeekMonday(isoYear, week) {
    const monday = new Date(isoYear, 0, 4, 12);
    monday.setDate(4 - ((monday.getDay() || 7) - 1) + (week - 1) * 7);
    return monday;
  }

  /** ISO-weeknummer en ISO-weekjaar van een datum (yyyy-mm-dd). Rond de
   *  jaarwisseling wijkt het weekjaar af van het kalenderjaar:
   *  1 jan 2027 valt in week 53 van 2026. */
  function isoWeekParts(dateStr) {
    const date = parseIsoDate(dateStr);
    if (!date) return null;
    const thursday = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
    const y = thursday.getUTCFullYear();
    return { y, w: Math.ceil(((thursday - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7) };
  }

  /** ISO 8601 weeknummer van een datum (yyyy-mm-dd). Bewust los van het
   *  gekozen jaar: in een gebroken boekjaar houdt een periode in het andere
   *  kalenderjaar zo zijn echte weeknummer in plaats van week 1 of 53. */
  function dateToWeek(dateStr) {
    const parts = isoWeekParts(dateStr);
    return parts ? parts.w : 1;
  }

  /** Weeknummer → maandag van die week (yyyy-mm-dd) in het actieve jaar. */
  function weekToDate(week) {
    return toIsoDate(isoWeekMonday(FS.state.year, week));
  }

  /** Getypt weeknummer → maandag (yyyy-mm-dd) van die week in het juiste jaar.
   *  Uitgangspunt is de huidige datum van het veld (`anchor`): de week telt in
   *  hetzelfde ISO-jaar, of in het buurjaar als dat binnen een half jaar ligt.
   *  Zo valt eindweek 8 na startweek 45 in het volgende jaar (gebroken
   *  boekjaar). Weken die [min, max] overlappen gaan voor (een eindweek ligt
   *  niet vóór de startweek). Past er geen, dan telt de week zoals die in de
   *  zichtbare Gantt-periode staat en zorgen de bestaande grenzen voor de rest. */
  function weekToDateNear(week, anchor, min, max) {
    const parts = isoWeekParts(anchor);
    const year = parts ? parts.y : FS.state.year;
    const ref = parseIsoDate(anchor) || isoWeekMonday(year, week);
    const distance = (monday) => Math.abs(parseIsoDate(monday) - ref);
    const nearest = (list) => list.reduce((best, monday) => (!best || distance(monday) < distance(best) ? monday : best), '');
    const fits = (monday) => {
      const sunday = parseIsoDate(monday);
      sunday.setDate(sunday.getDate() + 6);
      return (!min || toIsoDate(sunday) >= min) && (!max || monday <= max);
    };
    const plausible = [];
    for (let y = year - 1; y <= year + 1; y++) {
      const monday = toIsoDate(isoWeekMonday(y, week));
      if (dateToWeek(monday) !== week) continue; // jaar zonder week 53
      if (y === year || distance(monday) <= 26 * 7 * 86400000) plausible.push(monday);
    }
    const valid = nearest(plausible.filter(fits));
    if (valid) return valid;
    const visible = FS.viewport && FS.viewport.weeks ? FS.viewport.weeks() : [];
    const shown = visible.filter((wk) => wk.w === week).map((wk) => wk.mondayStr);
    return nearest(shown) || nearest(plausible) || weekToDate(week);
  }

  /** Aantal kalenderweken dat een periode raakt, ook over de jaargrens. */
  function weekSpan(sd, ed) {
    const start = parseIsoDate(sd);
    const end = parseIsoDate(ed);
    if (!start || !end) return 1;
    const toMonday = (date) => date.setDate(date.getDate() - ((date.getDay() || 7) - 1));
    return Math.round((toMonday(end) - toMonday(start)) / (7 * 86400000)) + 1;
  }

  /** Weekbereik als label: "W45–W52". Ligt de periode (deels) buiten het
   *  actieve jaar, dan staat het jaar erbij: "W9–W16 '27" of "W45 '26–W8 '27". */
  function weekRangeLabel(sd, ed) {
    const start = isoWeekParts(sd);
    const end = isoWeekParts(ed);
    if (!start || !end) return `W${dateToWeek(sd)}–W${dateToWeek(ed)}`;
    const yy = (year) => `'${String(year).slice(-2)}`;
    if (start.y !== end.y) return `W${start.w} ${yy(start.y)}–W${end.w} ${yy(end.y)}`;
    if (start.y !== FS.state.year) return `W${start.w}–W${end.w} ${yy(start.y)}`;
    return `W${start.w}–W${end.w}`;
  }

  function today() {
    return new Date().toISOString().substring(0, 10);
  }

  /** Huidig ISO-weeknummer voor het actieve jaar, of null als vandaag buiten dat jaar valt. */
  function getCurrentWeek() {
    const now = new Date();
    if (now.getFullYear() !== FS.state.year) return null;
    const iso = now.toISOString().substring(0, 10);
    return dateToWeek(iso);
  }

  /** Maandindex (0-11) voor het opgegeven ISO-weeknummer in het actieve jaar.
   *  Gebruikt de donderdag van die week (ISO-representatieve dag). */
  function weekToMonth(week) {
    const d = new Date(`${weekToDate(week)}T12:00:00`);
    d.setDate(d.getDate() + 3); // maandag -> donderdag
    return d.getMonth();
  }

  /** € 1.234 (afgerond). */
  function formatCurrency(value) {
    return `€${Math.round(value).toLocaleString('nl-NL')}`;
  }

  /** € 1.234,56 (twee decimalen). */
  function formatCurrency2(value) {
    return `€${value.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
  }

  /** Compact: € 1,2M / € 12K / € 123. Geeft lege string voor 0. */
  function formatK(value) {
    if (!value) return '';
    if (value >= 1e6) return `€${(value / 1e6).toFixed(1)}M`;
    if (value >= 1e3) return `€${Math.round(value / 1e3)}K`;
    return `€${value}`;
  }

  /** Item.col valt terug op parent.col valt terug op standaard. */
  function pickColor(item, parent) {
    return item.col || (parent && parent.col) || '#0026C5';
  }

  /** WCAG-luminance-gebaseerde tekstkleur (#000050 of #fff). */
  function autoTextColor(hex) {
    let r = parseInt(hex.substr(1, 2), 16) / 255;
    let g = parseInt(hex.substr(3, 2), 16) / 255;
    let b = parseInt(hex.substr(5, 2), 16) / 255;
    r = r <= 0.03928 ? r / 12.92 : Math.pow((r + 0.055) / 1.055, 2.4);
    g = g <= 0.03928 ? g / 12.92 : Math.pow((g + 0.055) / 1.055, 2.4);
    b = b <= 0.03928 ? b / 12.92 : Math.pow((b + 0.055) / 1.055, 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.35 ? '#000050' : '#fff';
  }

  /** Index van campagne in state.campaigns op basis van id. */
  function findCampaignIndex(id) {
    const camps = FS.state.campaigns;
    for (let i = 0; i < camps.length; i++) if (camps[i].id === id) return i;
    return -1;
  }

  /** Kleur uit lijst van statussen. */
  function statusColor(id) {
    const s = FS.constants.STATUSES.find((x) => x.id === id);
    return s ? s.color : '';
  }

  /** Begrens tactics binnen flight-dates. */
  function clampTactics(flight) {
    if (!flight.tac) return;
    flight.tac.forEach((t) => {
      if (t.sd < flight.sd) t.sd = flight.sd;
      if (t.ed > flight.ed) t.ed = flight.ed;
      if (t.ed < t.sd) t.ed = t.sd;
    });
  }

  function normalizeFlightFinance(source, prefix) {
    const raw = source && typeof source === 'object' ? source : {};
    const poNumbers = [];
    const usedPoIds = new Set();
    const poIdMap = new Map();
    (Array.isArray(raw.poNumbers) ? raw.poNumbers : []).forEach((item, index) => {
      const row = item && typeof item === 'object' ? item : { value: item };
      const oldId = row.id == null ? '' : String(row.id);
      let id = oldId || `${prefix}_po_${index + 1}`;
      while (usedPoIds.has(id)) id += '_2';
      usedPoIds.add(id);
      if (oldId && !poIdMap.has(oldId)) poIdMap.set(oldId, id);
      poNumbers.push({ id, value: row.value == null ? (row.number == null ? '' : String(row.number)) : String(row.value) });
    });

    function poIdForReference(reference) {
      const value = reference == null ? '' : String(reference).trim();
      if (!value) return '';
      const existing = poNumbers.find((po) => po.value.trim() === value);
      if (existing) return existing.id;
      let id = `${prefix}_po_${poNumbers.length + 1}`;
      while (usedPoIds.has(id)) id += '_2';
      usedPoIds.add(id);
      poNumbers.push({ id, value });
      return id;
    }

    const entries = [];
    const usedEntryIds = new Set();
    (Array.isArray(raw.entries) ? raw.entries : []).filter((entry) => entry && typeof entry === 'object').forEach((entry, index) => {
      let id = typeof entry.id === 'string' && entry.id ? entry.id : `${prefix}_entry_${index + 1}`;
      while (usedEntryIds.has(id)) id += '_2';
      usedEntryIds.add(id);
      const requestedPoId = entry.poId == null ? '' : String(entry.poId);
      const poId = poIdMap.get(requestedPoId) || (usedPoIds.has(requestedPoId) ? requestedPoId : '')
        || poIdForReference(entry.reference);
      entries.push({
        id,
        type: entry.type === 'credit' ? 'credit' : 'invoice',
        amount: Math.abs(Number(entry.amount) || 0),
        date: typeof entry.date === 'string' ? entry.date : '',
        number: entry.number == null ? '' : String(entry.number),
        poId,
      });
    });
    const finance = { poNumbers, entries };
    if (raw.status === 'completed') finance.status = 'completed';
    if (raw.attention === true && finance.status !== 'completed') finance.attention = true;
    return finance;
  }

  function mergeFlightFinance(target, incoming) {
    const usedPoIds = new Set(target.poNumbers.map((po) => po.id));
    const poIdMap = new Map();
    incoming.poNumbers.forEach((po) => {
      let id = po.id;
      while (usedPoIds.has(id)) id += '_2';
      usedPoIds.add(id);
      poIdMap.set(po.id, id);
      target.poNumbers.push({ id, value: po.value });
    });
    const usedEntryIds = new Set(target.entries.map((entry) => entry.id));
    incoming.entries.forEach((entry) => {
      let id = entry.id;
      while (usedEntryIds.has(id)) id += '_2';
      usedEntryIds.add(id);
      target.entries.push(Object.assign({}, entry, { id, poId: poIdMap.get(entry.poId) || '' }));
    });
  }

  /** Normaliseert oudere data-formats naar het huidige schema. */
  function normalize(campaigns) {
    const channelIds = new Set((FS.constants.CHANNELS || []).map((channel) => channel.id));
    // Zorg dat elke campagne een uniek, numeriek id heeft. Bestanden zonder
    // `nextId` (of met dubbele/ontbrekende ids) zouden anders een nieuwe
    // campagne hetzelfde id kunnen geven als een bestaande, waardoor je de
    // verkeerde verwijdert. We dedupliceren hier en schuiven nextId voorbij
    // het hoogste gebruikte id.
    const usedIds = new Set();
    let maxId = 99;
    campaigns.forEach((camp) => {
      let id = Number(camp.id);
      if (!Number.isFinite(id) || usedIds.has(id)) {
        do { maxId += 1; } while (usedIds.has(maxId));
        id = maxId;
      }
      camp.id = id;
      usedIds.add(id);
      if (id > maxId) maxId = id;
    });
    if (FS.state) {
      FS.state.nextId = Math.max(Number(FS.state.nextId) || 100, maxId + 1);
    }
    campaigns.forEach((camp) => {
      if (camp.budget == null) camp.budget = 0;
      const legacyCampaignCompleted = camp.financeStatus === 'completed';
      delete camp.financeStatus;
      if (camp.feePlaceholderChannel && !channelIds.has(camp.feePlaceholderChannel)) delete camp.feePlaceholderChannel;
      const legacyCampaignFinance = camp.finance && typeof camp.finance === 'object' ? camp.finance : null;
      if (camp.segs && camp.segs.length) delete camp.finance;
      // Funnel: oud model had 1 fase (camp.funnel). Nieuw model = meerdere
      // (camp.funnels[]). Migreer bestaande waarde eenmalig.
      if (!Array.isArray(camp.funnels)) camp.funnels = camp.funnel ? [camp.funnel] : [];
      (camp.segs || []).forEach((f, flightIndex) => {
        if (!f.sd) f.sd = f.s ? weekToDate(f.s) : '2026-01-05';
        if (!f.ed) f.ed = f.e ? weekToDate(f.e) : f.sd;
        if (f.cb == null) f.cb = 0;
        if (f.tc == null) f.tc = 0;
        if (f.ub == null) f.ub = 0;
        if (f.b == null) f.b = 0;
        f.finance = normalizeFlightFinance(f.finance, `fin_${camp.id}_${flightIndex + 1}`);
        if (f.feePlaceholderChannel && !channelIds.has(f.feePlaceholderChannel)) delete f.feePlaceholderChannel;
        if (!Array.isArray(f.funnels)) f.funnels = [];
        if (!f.tac) {
          if (f.ch && Object.keys(f.ch).length) {
            f.tac = [{ n: f.n || '', sd: f.sd, ed: f.ed, b: f.b, ch: f.ch, col: f.col || '', nt: '', met: {} }];
          } else {
            f.tac = [];
          }
          delete f.ch;
        }
        f.tac.forEach((t) => {
          if (!t.sd) t.sd = t.s ? weekToDate(t.s) : f.sd;
          if (!t.ed) t.ed = t.e ? weekToDate(t.e) : f.ed;
          if (!t.ch) t.ch = {};
          if (!t.met) t.met = {};
          if (t.funnel == null) t.funnel = '';
          if (!t.bp) t.bp = {};
        });
        clampTactics(f);
        // Oudere plannen konden een flight als actual markeren zonder bedrag.
        // De rest van de app viel dan terug op de planning, maar Finance leest
        // alleen het expliciete bedrag en toonde daardoor € 0.
        if (f.actualized && f.actualBudget == null) {
          f.actualBudget = FS.calc ? FS.calc.flightBudget(f) : (Number(f.b) || 0);
        }
      });
      if (legacyCampaignFinance && camp.segs && camp.segs.length) {
        const legacy = normalizeFlightFinance(legacyCampaignFinance, `legacy_${camp.id}`);
        mergeFlightFinance(camp.segs[0].finance, legacy);
      }
      if (legacyCampaignCompleted) {
        (camp.segs || []).forEach((flight) => { flight.finance.status = 'completed'; });
      }
    });
  }

  /* ------- Doelgroepen (target audiences) ------- */
  /** Naam van een geslacht-id (m/v/b) via constants; '' als onbekend. */
  function genderName(g) {
    const found = (FS.constants && FS.constants.GENDERS || []).find((x) => x.id === g);
    return found ? found.name : '';
  }
  /** Stabiele sleutel voor een doelgroep zodat we in inzichten kunnen groeperen
   *  en filteren. Lege/ongeldige doelgroep → '' (— Geen doelgroep —). */
  function audienceKey(aud) {
    if (!aud || !aud.gender) return '';
    const min = Number.isFinite(aud.ageMin) ? aud.ageMin : '';
    const max = Number.isFinite(aud.ageMax) ? aud.ageMax : '';
    return `${aud.gender}|${min}|${max}`;
  }
  /** Leesbaar label voor een doelgroep, bijv. "Man 18–34" of "Beide 18+". */
  function audienceLabel(aud) {
    if (!aud || !aud.gender) return '';
    const g = genderName(aud.gender) || '?';
    const min = Number.isFinite(aud.ageMin) ? aud.ageMin : null;
    const max = Number.isFinite(aud.ageMax) ? aud.ageMax : null;
    let age = '';
    if (min != null && max != null) age = ` ${min}–${max}`;
    else if (min != null) age = ` ${min}+`;
    else if (max != null) age = ` t/m ${max}`;
    return `${g}${age}`;
  }

  FS.utils = {
    escapeHtml,
    escapeAttr,
    debounce,
    dateToWeek,
    weekToDate,
    weekToDateNear,
    weekSpan,
    weekRangeLabel,
    weekToMonth,
    getCurrentWeek,
    today,
    formatCurrency,
    formatCurrency2,
    formatK,
    pickColor,
    autoTextColor,
    findCampaignIndex,
    statusColor,
    clampTactics,
    normalize,
    genderName,
    audienceKey,
    audienceLabel,
  };
})(window.FS = window.FS || {});
