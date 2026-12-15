/* Flowchart Studio — klantversie (alleen lezen)
 * Exporteert het huidige plan als één zelfstandig .html-bestand met de app,
 * de styling en de plandata erin. Dat bestand opent direct in alleen-lezen
 * modus (FS.readOnly): bekijken, in-/uitklappen, filteren en Inzichten werken;
 * wijzigen, opslaan en laden niet.
 */
(function (FS) {
  'use strict';

  const DATA_ID = 'fsShareData';
  const LIVE_URL = 'https://c-gunerwpp.github.io/Flowchart/';

  // De startpagina zoals hij geparsed is, vóór de app iets rendert. Alleen een
  // terugval voor builds waarin alle scripts inline staan en de pagina zelf
  // niet opnieuw op te halen is (bijv. een single-file versie via file://).
  let pristineHtml = '';
  if (!FS.readOnly) {
    document.addEventListener('DOMContentLoaded', () => {
      pristineHtml = `<!DOCTYPE html>\n${document.documentElement.outerHTML}`;
    });
  }

  /* ---------- Data voor de klant ---------- */

  /** Kopie van het plan zonder interne gegevens: notities, auteurs- en
   *  lockinformatie en (tenzij gekozen) de Finance-administratie. */
  function sanitizeForClient(payload, options) {
    const opts = options || {};
    const src = JSON.parse(JSON.stringify(payload || {}));
    const meta = src.meta || {};
    const out = {
      meta: { name: meta.name || '', client: meta.client || '', version: meta.version },
      settings: src.settings && typeof src.settings === 'object' ? src.settings : {},
      campaigns: Array.isArray(src.campaigns) ? src.campaigns : [],
    };
    ['budget', 'creatie', 'tooling', 'uren'].forEach((key) => {
      const journal = out.settings[key];
      if (journal && Array.isArray(journal.mods)) {
        journal.mods.forEach((mod) => { if (mod && typeof mod === 'object') delete mod.n; });
      }
    });
    out.campaigns.forEach((camp) => {
      if (!camp || typeof camp !== 'object') return;
      if (!opts.finance) {
        delete camp.finance;
        delete camp.financeStatus;
      }
      (camp.segs || []).forEach((flight) => {
        if (!flight || typeof flight !== 'object') return;
        delete flight.nt;
        if (!opts.finance) delete flight.finance;
        (flight.tac || []).forEach((tactic) => { if (tactic && typeof tactic === 'object') delete tactic.nt; });
      });
    });
    return out;
  }

  /** JSON voor een <script type="application/json">-blok. `<` wordt ge-escaped
   *  zodat bijv. "</script>" in een campagnenaam het blok niet kan afsluiten. */
  function jsonForHtml(value) {
    return JSON.stringify(value).replace(/</g, '\\u003c');
  }

  /** Bron die letterlijk in een <script>/<style> komt, mag die tag niet sluiten. */
  function rawTextForHtml(text, tag) {
    return String(text).replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1');
  }

  /* ---------- Bundelen ---------- */

  async function fetchText(url) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${url} gaf HTTP ${res.status}`);
    return res.text();
  }

  async function fetchDataUri(url) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${url} gaf HTTP ${res.status}`);
    const blob = await res.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  /** Haal de schone startpagina op; zo bevat de export precies de huidige
   *  versie van de app, zonder gerenderde toestand of browser-extensies. */
  async function loadBaseHtml() {
    const pageUrl = location.href.split('#')[0];
    try {
      return { html: await fetchText(pageUrl), baseUrl: pageUrl };
    } catch (err) {
      if (pristineHtml) return { html: pristineHtml, baseUrl: pageUrl };
      throw err;
    }
  }

  /** Relatieve url(...)-verwijzingen in CSS als data-URI insluiten. */
  async function inlineCssUrls(css, cssUrl) {
    const pattern = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
    const refs = new Set();
    let match;
    while ((match = pattern.exec(css))) {
      const ref = match[2].trim();
      if (!/^(data:|[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) refs.add(ref);
    }
    const uris = new Map();
    await Promise.all([...refs].map(async (ref) => {
      try {
        uris.set(ref, await fetchDataUri(new URL(ref, cssUrl).href));
      } catch (_e) {
        // Niet kritisch: de verwijzing blijft dan staan.
      }
    }));
    return css.replace(pattern, (whole, _quote, ref) => {
      const uri = uris.get(ref.trim());
      return uri ? `url("${uri}")` : whole;
    });
  }

  /** Vervang stylesheets, scripts en afbeeldingen door inline varianten. */
  async function inlineAssets(doc, baseUrl) {
    const resolve = (ref) => new URL(ref, baseUrl).href;
    const jobs = [];
    doc.querySelectorAll('link[rel~="stylesheet"][href]').forEach((link) => {
      jobs.push((async () => {
        const url = resolve(link.getAttribute('href'));
        const css = await inlineCssUrls(await fetchText(url), url);
        const style = doc.createElement('style');
        style.textContent = rawTextForHtml(css, 'style');
        link.replaceWith(style);
      })());
    });
    doc.querySelectorAll('script[src]').forEach((script) => {
      jobs.push((async () => {
        const js = await fetchText(resolve(script.getAttribute('src')));
        const inline = doc.createElement('script');
        inline.textContent = rawTextForHtml(js, 'script');
        script.replaceWith(inline);
      })());
    });
    doc.querySelectorAll('img[src], link[rel~="icon"][href]').forEach((el) => {
      const attr = el.hasAttribute('src') ? 'src' : 'href';
      const ref = el.getAttribute(attr);
      if (/^data:/i.test(ref)) return;
      jobs.push(fetchDataUri(resolve(ref)).then(
        (uri) => el.setAttribute(attr, uri),
        () => el.removeAttribute(attr),
      ));
    });
    await Promise.all(jobs);
  }

  function prepareViewerDocument(doc, data, options) {
    const root = doc.documentElement;
    root.removeAttribute('data-theme');
    root.classList.add('fs-readonly');
    if (!options.finance) root.classList.add('fs-no-finance');

    // Na het thema-script in de head: zet de alleen-lezen-vlag vóórdat de
    // app-scripts draaien en open in het thema van de maker, tenzij de
    // ontvanger zelf al een voorkeur heeft.
    const flag = doc.createElement('script');
    flag.textContent = 'window.FS=window.FS||{};window.FS.readOnly=true;'
      + `try{if(!localStorage.getItem('fs-theme'))document.documentElement.setAttribute('data-theme',${JSON.stringify(options.theme)})}catch(e){}`;
    doc.head.appendChild(flag);

    const dataEl = doc.createElement('script');
    dataEl.type = 'application/json';
    dataEl.id = DATA_ID;
    dataEl.textContent = jsonForHtml(data);
    doc.body.insertBefore(dataEl, doc.body.querySelector('script'));

    // Zichtbaar wanneer scripts uit staan, bijv. in een voorbeeldvenster van de mail.
    const noscript = doc.createElement('noscript');
    const msg = doc.createElement('div');
    msg.setAttribute('style', 'margin:auto;padding:40px 24px;max-width:520px;text-align:center;font:600 15px/1.5 system-ui,sans-serif;color:#0f172a;background:#fff');
    msg.textContent = 'Open dit bestand in een webbrowser (bijvoorbeeld Edge, Chrome of Firefox) om het mediaplan te bekijken.';
    noscript.appendChild(msg);
    doc.body.insertBefore(noscript, doc.body.firstChild);

    const client = data.meta && data.meta.client;
    const year = data.settings && data.settings.year;
    doc.title = `${client ? `${client} · ` : ''}Flowchart${year ? ` ${year}` : ''} (alleen lezen)`;
  }

  async function buildClientHtml(options) {
    const opts = options || {};
    const s = FS.state;
    const data = sanitizeForClient(FS.io.buildPayload(), opts);
    data.share = {
      exportedAt: new Date().toISOString(),
      finance: !!opts.finance,
      expanded: Object.assign({}, s.expanded),
      expandedFlight: Object.assign({}, s.expandedFlight),
    };
    const base = await loadBaseHtml();
    const doc = new DOMParser().parseFromString(base.html, 'text/html');
    if (!doc.getElementById('gantt')) throw new Error('De pagina van Flowchart Studio kon niet worden gelezen.');
    await inlineAssets(doc, base.baseUrl);
    const theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    prepareViewerDocument(doc, data, { finance: !!opts.finance, theme });
    return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
  }

  let busy = false;

  async function exportClientHtml(options) {
    if (busy || FS.readOnly) return;
    busy = true;
    if (FS.toast) FS.toast.show('Klantversie wordt gemaakt…', 'info', 1800);
    try {
      const html = await buildClientHtml(options);
      const name = `${FS.io.filenamePrefix()}flowchart-klantversie-${FS.io.dateStamp(new Date())}.html`;
      FS.io.downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), name);
      if (FS.toast) FS.toast.show(`Klantversie gedownload: ${name}`, 'success', 4500);
    } catch (err) {
      // Browsers blokkeren het ophalen van losse bestanden vanaf file://.
      const reason = location.protocol === 'file:'
        ? `Dit werkt niet vanuit een lokaal geopend bestand. Open Flowchart Studio online (${LIVE_URL}) en probeer het opnieuw.`
        : (err && err.message) || String(err);
      if (FS.toast) FS.toast.show(`Klantversie maken mislukt. ${reason}`, 'error', 9000);
    } finally {
      busy = false;
    }
  }

  function openExportDialog() {
    if (FS.readOnly) return;
    const yesBtn = document.getElementById('cfmYes');
    const prevYes = yesBtn ? yesBtn.textContent : '';
    if (yesBtn) yesBtn.textContent = 'Download';
    FS.modals.showConfirm(
      `<div class="share-dlg"><strong>Klantversie maken</strong>`
      + `<p>Eén HTML-bestand dat je klant in de browser opent. Alles is te bekijken (in- en uitklappen, zoomen, filters en Inzichten), maar niets te wijzigen.</p>`
      + `<label class="share-opt"><input type="checkbox" id="shareFinance">`
      + `<span>Finance meesturen<small>Facturen, credits en PO-nummers, alleen-lezen</small></span></label>`
      + `<p class="share-note">Notities bij tactics en interne gegevens, zoals je naam, gaan nooit mee.</p></div>`,
      (ok) => {
        if (yesBtn) yesBtn.textContent = prevYes;
        if (!ok) return;
        const finance = document.getElementById('shareFinance');
        exportClientHtml({ finance: !!(finance && finance.checked) });
      },
      '📤',
    );
  }

  /* ---------- Openen als klantversie ---------- */

  function readEmbeddedData() {
    const el = document.getElementById(DATA_ID);
    if (!el) return null;
    try {
      const data = JSON.parse(el.textContent);
      return data && Array.isArray(data.campaigns) ? data : null;
    } catch (_e) {
      return null;
    }
  }

  function plainMap(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? Object.assign({}, value) : {};
  }

  function renderBadge(exportedAt) {
    const badge = document.getElementById('roBadge');
    if (!badge) return;
    const date = exportedAt ? new Date(exportedAt) : null;
    const when = date && !Number.isNaN(date.getTime())
      ? date.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' })
      : '';
    badge.textContent = `👁 Alleen lezen${when ? ` · ${when}` : ''}`;
    badge.title = `${when ? `Klantversie van ${when}. ` : ''}Je kunt alles bekijken, maar niets wijzigen.`;
  }

  /** Start de app met de ingesloten plandata (alleen in een klantversie). */
  function boot() {
    const client = document.getElementById('clientIn');
    if (client) {
      client.readOnly = true;
      client.tabIndex = -1;
      client.placeholder = '';
    }
    const data = readEmbeddedData();
    if (!data) {
      FS.events.showApp();
      if (FS.toast) FS.toast.show('Dit bestand bevat geen leesbaar plan.', 'error', 8000);
      return;
    }
    const share = data.share || {};
    FS.io.applyPlanData(data);
    FS.state.expanded = plainMap(share.expanded);
    FS.state.expandedFlight = plainMap(share.expandedFlight);
    document.documentElement.classList.toggle('fs-no-finance', !share.finance);
    if (FS.finance) FS.finance.setView('planning');
    renderBadge(share.exportedAt);
    FS.events.showApp();
  }

  FS.share = { openExportDialog, exportClientHtml, buildClientHtml, sanitizeForClient, jsonForHtml, rawTextForHtml, boot };
})(window.FS = window.FS || {});
