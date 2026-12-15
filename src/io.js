/* Flowchart Studio — IO
 * localStorage autosave (debounced), JSON file save/load,
 * CSV en XLS exports.
 */
(function (FS) {
  'use strict';

  const { escapeHtml: esc, debounce, normalize } = FS.utils;

  /* ------- Weergavestand (zichtbare maandrange + zoom) -------
   * De Gantt-weergave is werkstand, geen plandata, maar hoort wél bij een plan:
   * wie een jaarplan opent wil op dezelfde maanden en zoom uitkomen als waar
   * hij gebleven was. Daarom rijdt de stand mee in localStorage én in de JSON. */
  function viewSnapshot() {
    if (!FS.viewport || !FS.viewport.get) return null;
    const v = FS.viewport.get();
    const out = {
      startYear: v.startYear,
      startMonth: v.startMonth,
      monthCount: v.monthCount,
    };
    if (FS.ganttInteract && FS.ganttInteract.getZoom) out.zoom = FS.ganttInteract.getZoom();
    return out;
  }

  /** Zet een bewaarde weergavestand terug. Zonder (of met onbruikbare) stand
   *  valt de viewport terug op het volledige jaar en zoom 100%. */
  function applyViewSnapshot(view, fallbackYear) {
    const valid = view && typeof view === 'object' && Number.isFinite(Number(view.startYear));
    if (!FS.viewport) return;
    if (valid) {
      FS.viewport.set({
        startYear: view.startYear,
        startMonth: view.startMonth,
        monthCount: view.monthCount,
      });
    } else if (FS.viewport.resetToYear) {
      FS.viewport.resetToYear(fallbackYear);
    }
    if (FS.ganttInteract && FS.ganttInteract.setZoom) {
      FS.ganttInteract.setZoom(valid && Number.isFinite(Number(view.zoom)) ? view.zoom : 1);
    }
  }

  /** Werkelijk schrijven naar localStorage; aanroepen via debounced autoSave. */
  function writeLocal() {
    // Een klantversie bewaart niets: zo blijft de opslag van de ontvanger
    // (en die van een collega die het bestand opent) onaangeroerd.
    if (FS.readOnly) return;
    const s = FS.state;
    try {
      const clientInput = document.getElementById('clientIn');
      if (clientInput) s.client = clientInput.value;
      localStorage.setItem(FS.constants.STORAGE_KEY, JSON.stringify({
        bj: s.budgetJournal,
        cj: s.creatieJournal,
        tj: s.toolingJournal,
        uj: s.urenJournal,
        fn: s.funnelStages,
        D: s.campaigns,
        n: s.nextId,
        fees: s.fees,
        ft: s.feeTiers,
        yr: s.year,
        vw: viewSnapshot(),
        client: s.client,
        settings: s.settings,
      }));
      const status = document.getElementById('autoSaveStatus');
      if (status) {
        status.textContent = `✓ ${new Date().toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}`;
      }
      if (FS.history && FS.history.commit) FS.history.commit();
    } catch (_e) {
      // Quota of disabled storage — silently ignore.
    }
  }

  const autoSave = debounce(writeLocal, 250);

  function hasLocal() {
    try {
      const raw = localStorage.getItem(FS.constants.STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return !!(parsed && parsed.D && parsed.D.length > 0);
    } catch (_e) {
      return false;
    }
  }

  function loadLocal() {
    const s = FS.state;
    try {
      const raw = localStorage.getItem(FS.constants.STORAGE_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      s.budgetJournal = d.bj || { base: d.j || FS.constants.DEFAULT_BASE_BUDGET, mods: [] };
      FS.calc.calcJaar();
      s.creatieJournal = d.cj || { mods: d.c > 0 ? [{ a: d.c, n: 'Overig' }] : [] };
      s.toolingJournal = d.tj || { mods: d.t > 0 ? [{ a: d.t, n: 'Overig' }] : [] };
      s.urenJournal = d.uj || { mods: [] };
      s.funnelStages = FS.state.normalizeFunnelStages(d.fn);
      s.year = d.yr || FS.constants.DEFAULT_YEAR;
      s.client = d.client || '';
      s.campaigns = d.D || [];
      s.nextId = d.n || 100;
      s.fees = d.fees || {};
      s.feeTiers = FS.state.mergeFeeTiers(d.ft);
      s.settings = FS.state.mergeSettings(d.settings);
      applyViewSnapshot(d.vw, s.year);
      normalize(s.campaigns);
    } catch (_e) {
      // Corrupt storage — leave defaults.
    }
  }

  function makeFilenamePrefix() {
    if (!FS.state.client) return '';
    return FS.state.client.replace(/[^a-zA-Z0-9 ]/g, '').replace(/ +/g, '-').toLowerCase() + '-';
  }

  /** Lichte schemacontrole voor ingelezen JSON. Geeft een lijst met problemen
   *  terug (leeg = OK). Werpt geen exceptie; loadFile beslist zelf wat te doen. */
  function validateImport(d) {
    const probs = [];
    if (!d || typeof d !== 'object') { probs.push('Bestand is geen JSON-object'); return probs; }
    if (!Array.isArray(d.campaigns)) { probs.push('Veld "campaigns" ontbreekt of is geen lijst'); return probs; }
    d.campaigns.forEach((c, i) => {
      if (!c || typeof c !== 'object') { probs.push(`Campagne #${i + 1}: ongeldig`); return; }
      if (typeof c.label !== 'string' && typeof c.n !== 'string') probs.push(`Campagne #${i + 1}: ontbrekende naam`);
      if (!Array.isArray(c.segs)) probs.push(`Campagne #${i + 1} "${c.label || ''}": flights ("segs") ontbreekt`);
      else c.segs.forEach((f, j) => {
        if (!f || typeof f !== 'object') { probs.push(`Flight ${i + 1}.${j + 1}: ongeldig`); return; }
        if (typeof f.sd !== 'string' || typeof f.ed !== 'string') probs.push(`Flight ${i + 1}.${j + 1}: ontbrekende start/eind-datum`);
        if (f.tac && !Array.isArray(f.tac)) probs.push(`Flight ${i + 1}.${j + 1}: tactics ("tac") is geen lijst`);
      });
    });
    if (d.settings && typeof d.settings !== 'object') probs.push('settings is geen object');
    if (d.settings && d.settings.feeTiers != null && typeof d.settings.feeTiers !== 'object') {
      probs.push('settings.feeTiers is geen object');
    }
    return probs;
  }

  function dateStamp(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function downloadBlob(blob, filename) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(link.href);
  }

  /** Het plan in dezelfde vorm als een opgeslagen .json-bestand. Verwijst naar
   *  de live state; serialiseer of kopieer voordat je het aanpast. */
  function buildPayload() {
    const s = FS.state;
    const ci = document.getElementById('clientIn');
    if (ci) s.client = ci.value;
    const now = new Date();
    return {
      meta: {
        name: `${makeFilenamePrefix()}flowchart-${dateStamp(now)}`,
        modified: now.toISOString(),
        author: (FS.locks && FS.locks.getUserName && FS.locks.getUserName()) || '',
        client: s.client,
        version: FS.constants.FILE_VERSION,
      },
      settings: {
        budget: s.budgetJournal,
        creatie: s.creatieJournal,
        tooling: s.toolingJournal,
        uren: s.urenJournal,
        funnelStages: s.funnelStages,
        fees: s.fees,
        feeTiers: s.feeTiers,
        year: s.year,
        view: viewSnapshot(),
        user: s.settings,
      },
      campaigns: s.campaigns,
      nextId: s.nextId,
    };
  }

  function saveFile() {
    const payload = buildPayload();
    const name = payload.meta.name;
    if (FS.locks) FS.locks.stampPayload(payload);
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `${name}.json`);
    const s = FS.state;
    if (FS.locks) {
      FS.locks.setActiveFile({
        name: `${name}.json`,
        editedBy: payload.meta.editedBy,
        editedAt: payload.meta.editedAt,
      });
      FS.locks.pushRecent({
        name: `${name}.json`,
        label: s.client || name,
        ts: Date.now(),
        editedBy: payload.meta.editedBy,
        campaigns: s.campaigns.length,
      });
    }
  }

  function loadFile(file) {
    const reader = new FileReader();
    reader.addEventListener('load', (e) => {
      try {
        const d = JSON.parse(e.target.result);
        const probs = validateImport(d);
        if (probs.length) {
          throw new Error('Ongeldig bestand:\n• ' + probs.slice(0, 6).join('\n• '));
        }
        if (FS.locks) {
          FS.locks.checkLock(d, file && file.name, () => applyLoadedData(d, file));
        } else {
          applyLoadedData(d, file);
        }
      } catch (x) {
        if (FS.toast) FS.toast.show(`Fout: ${x.message}`, 'error', 5000);
        else alert(`Fout: ${x.message}`);
      }
    });
    reader.readAsText(file);
  }

  /** Zet een plan (zelfde vorm als een opgeslagen .json) in de state. Raakt
   *  geen opslag, geschiedenis, recente bestanden of meldingen aan. */
  function applyPlanData(d) {
    const s = FS.state;
    const settings = d.settings || {};
    s.budgetJournal = settings.budget && settings.budget.base !== undefined
      ? settings.budget
      : { base: settings.jaar || FS.constants.DEFAULT_BASE_BUDGET, mods: [] };
    FS.calc.calcJaar();
    if (settings.creatie && settings.creatie.mods !== undefined) {
      s.creatieJournal = settings.creatie;
    } else {
      const cv = settings.creatie || 0;
      s.creatieJournal = { mods: cv > 0 ? [{ a: cv, n: 'Overig' }] : [] };
    }
    if (settings.tooling && settings.tooling.mods !== undefined) {
      s.toolingJournal = settings.tooling;
    } else {
      const tv = settings.tooling || 0;
      s.toolingJournal = { mods: tv > 0 ? [{ a: tv, n: 'Overig' }] : [] };
    }
    if (settings.uren && settings.uren.mods !== undefined) {
      s.urenJournal = settings.uren;
    } else {
      s.urenJournal = { mods: [] };
    }
    s.funnelStages = FS.state.normalizeFunnelStages(settings.funnelStages);
    s.fees = settings.fees || {};
    s.feeTiers = FS.state.mergeFeeTiers(settings.feeTiers);
    s.year = settings.year || FS.constants.DEFAULT_YEAR;
    s.settings = FS.state.mergeSettings(settings.user);
    applyViewSnapshot(settings.view, s.year);
    s.client = (d.meta && d.meta.client) || '';
    s.campaigns = d.campaigns;
    s.nextId = d.nextId || 100;
    normalize(s.campaigns);
    const ciEl = document.getElementById('clientIn');
    if (ciEl) ciEl.value = s.client;
    s.selectedCamp = null;
    s.selectedFlight = null;
    s.selectedTactic = null;
  }

  function applyLoadedData(d, file) {
    try {
      const s = FS.state;
      applyPlanData(d);
      FS.modals.closeModal();
      FS.modals.closeSett();
      FS.events.showApp();
      autoSave.flush();
      if (FS.history && FS.history.reset) FS.history.reset();
      if (FS.locks) {
        FS.locks.setActiveFile({
          name: (file && file.name) || 'plan.json',
          editedBy: (d.meta && d.meta.editedBy) || null,
          editedAt: (d.meta && d.meta.editedAt) || null,
        });
        FS.locks.pushRecent({
          name: (file && file.name) || 'plan.json',
          label: s.client || (d.meta && d.meta.name) || 'Plan',
          ts: Date.now(),
          editedBy: (d.meta && d.meta.editedBy) || null,
          campaigns: s.campaigns.length,
        });
      }
      if (FS.toast) FS.toast.show(`${s.campaigns.length} campagnes geladen${s.client ? ' — ' + s.client : ''}`, 'success');
    } catch (x) {
      if (FS.toast) FS.toast.show(`Fout: ${x.message}`, 'error', 5000);
      else alert(`Fout: ${x.message}`);
    }
  }

  function exportCSV() {
    const s = FS.state;
    const ci = document.getElementById('clientIn');
    if (ci) s.client = ci.value;
    const csvSafe = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const rows = [['Klant', 'Merk', 'Campagne', 'Flight', 'Status', 'Budget', 'Creatie', 'Tooling', 'Uren',
      'Tactic', 'Tac.Budget', 'Start', 'Eind', 'Kanalen']];
    s.campaigns.forEach((c) => {
      c.segs.forEach((f) => {
        if (!f.tac || !f.tac.length) {
          rows.push([csvSafe(s.client), csvSafe(c.brand || ''), csvSafe(c.label), csvSafe(f.n || ''), f.st || '',
            FS.calc.flightBudget(f), f.cb || 0, f.tc || 0, f.ub || 0, '',
            FS.calc.flightBudget(f), f.sd, f.ed, '']);
        } else {
          f.tac.forEach((t) => {
            const chs = [];
            for (const k in t.ch) if (t.ch[k]) chs.push(`${k}:${t.ch[k]}`);
            rows.push([csvSafe(s.client), csvSafe(c.brand || ''), csvSafe(c.label), csvSafe(f.n || ''), f.st || '',
              FS.calc.flightBudget(f), f.cb || 0, f.tc || 0, f.ub || 0, csvSafe(t.n || ''),
              t.b, t.sd, t.ed, csvSafe(chs.join(';'))]);
          });
        }
      });
    });
    const csv = rows.map((r) => r.join(';')).join('\n');
    if (navigator.clipboard) {
      navigator.clipboard.writeText(csv).then(() => {
        if (FS.toast) FS.toast.show('CSV gekopieerd naar klembord', 'success');
        else alert('✅ CSV gekopieerd');
      });
    }
  }

  function exportXLS() {
    const s = FS.state;
    const ci = document.getElementById('clientIn');
    if (ci) s.client = ci.value;
    const channels = FS.constants.CHANNELS;
    let h = `<html><head><meta charset="UTF-8"><style>td,th{border:1px solid #999;padding:4px 6px;font-family:Calibri;font-size:10pt}th{background:#000050;color:#fff;font-weight:bold}.tot{background:#E0E7FF;font-weight:bold}.hdr{font-size:14pt;font-weight:bold;padding:8px}</style></head><body>`;
    if (s.client) h += `<div class="hdr">${esc(s.client)} — Flowchart ${esc(s.year)}</div>`;
    const ct = FS.calc.budgetBreakdown();
    const feeInfo = FS.calc.feeBreakdown();
    const ctcLine = ct.btwIncluded
      ? `${esc(FS.utils.formatCurrency(ct.ctcInclBtw))} (incl. ${ct.btwPct}% BTW)`
      : esc(FS.utils.formatCurrency(ct.ctc));
    const feeStatus = ct.feeStatus === 'actual' ? 'actual' : ct.feeStatus === 'forecast' ? 'prognose (actual + planned)' : 'planned prognose';
    const tierText = ct.feeTiersEnabled
      ? ` · Staffels: <b>per ${ct.feeScope === 'flight' ? 'flight' : 'campagne'} · ${feeStatus}</b> · Feegrondslag: <b>${esc(FS.utils.formatCurrency(ct.feeBase))}</b>`
      : '';
    const feeErrorText = ct.feeErrors && ct.feeErrors.length ? ` · <b style="color:#B91C1C">Fee-fout: ${esc(ct.feeErrors[0])}</b>` : '';
    h += `<div style="font-size:10pt;padding:0 8px 8px;color:#334155">Communicatie: <b>${ct.mode === 'excl' ? 'excl. CTC — handling fee erbovenop' : 'incl. CTC — handling fee in budget'}</b> · Netto media: <b>${esc(FS.utils.formatCurrency(ct.media))}</b> · Handling fee: <b>${esc(FS.utils.formatCurrency(ct.fee))}</b> · Totaal CTC: <b>${ctcLine}</b>${tierText}${feeErrorText}</div>`;
    h += `<table><tr><th>Merk</th><th>Campagne</th><th>Camp.Budget</th><th>Flight</th><th>Fl.Budget</th><th>Status</th><th>Creatie</th><th>Tooling</th><th>Uren</th><th>Tactic</th><th>Budget</th><th>Fee</th><th>Netto</th><th>Start</th><th>Eind</th>`;
    channels.forEach((ch) => { h += `<th>${esc(ch.name)}</th>`; });
    h += `</tr>`;
    let tB = 0, tFe = 0, tCb = 0, tTc = 0, tUb = 0;
    const tCh = {};
    channels.forEach((ch) => { tCh[ch.id] = 0; });
    const allocatedRows = (campIndex, flightIndex, tacticIndex) => feeInfo.components.filter((row) =>
      row.campIndex === campIndex && row.flightIndex === flightIndex && row.tacticIndex === tacticIndex);
    const rowAmount = (rows) => rows.reduce((sum, row) => sum + row.amount, 0);
    const rowFee = (rows) => rows.reduce((sum, row) => sum + row.fee, 0);
    const appendUnassigned = (c, campIndex, f, flightIndex, tactic, tacticIndex) => {
      const rows = allocatedRows(campIndex, flightIndex, tacticIndex).filter((row) => row.unassigned);
      if (!rows.length) return false;
      const amount = rowAmount(rows);
      const fee = rowFee(rows);
      const net = ct.mode === 'excl' ? amount : amount - fee;
      tB += amount; tFe += fee;
      const st = f ? `${f.st || ''}${f.actualized ? ' · actual' : ' · planned'}` : feeStatus;
      h += `<tr><td>${esc(c.brand || '')}</td><td>${esc(c.label)}</td><td>${c.budget || ''}</td>`
        + `<td>${f ? esc(f.n || '') : ''}</td><td>${f ? (f.b || '') : ''}</td><td>${esc(st)}</td>`
        + `<td>${f ? (f.cb || 0) : 0}</td><td>${f ? (f.tc || 0) : 0}</td><td>${f ? (f.ub || 0) : 0}</td>`
        + `<td><em>Niet toegewezen media${tactic && tactic.n ? ` — ${esc(tactic.n)}` : ''}</em></td><td>${amount.toFixed(2)}</td><td>${fee.toFixed(2)}</td><td>${net.toFixed(2)}</td>`
        + `<td>${tactic ? esc(tactic.sd) : f ? esc(f.sd) : ''}</td><td>${tactic ? esc(tactic.ed) : f ? esc(f.ed) : ''}</td>`;
      channels.forEach((ch) => {
        const value = rows.filter((row) => row.channelId === ch.id).reduce((sum, row) => sum + row.amount, 0);
        tCh[ch.id] += value;
        h += `<td>${value ? value.toFixed(2) : ''}</td>`;
      });
      h += `</tr>`;
      return true;
    };
    s.campaigns.forEach((c, campIndex) => {
      c.segs.forEach((f, flightIndex) => {
        const cb = f.cb || 0, tc = f.tc || 0, ub = f.ub || 0, st = f.st || '';
        tCb += cb; tTc += tc; tUb += ub;
        if (!f.tac || !f.tac.length) {
          const fb = FS.calc.flightBudget(f);
          if (!appendUnassigned(c, campIndex, f, flightIndex, null, null)) {
            tB += fb;
            h += `<tr><td>${esc(c.brand || '')}</td><td>${esc(c.label)}</td><td>${c.budget || ''}</td><td>${esc(f.n || '')}</td><td>${f.b || ''}</td><td>${esc(st)}</td><td>${cb}</td><td>${tc}</td><td>${ub}</td><td></td><td>${fb}</td><td>0</td><td>${fb}</td><td>${esc(f.sd)}</td><td>${esc(f.ed)}</td>`;
            channels.forEach(() => { h += `<td></td>`; });
            h += `</tr>`;
          }
        } else {
          f.tac.forEach((t, tacticIndex) => {
            const rows = feeInfo.enabled
              ? allocatedRows(campIndex, flightIndex, tacticIndex).filter((row) => !row.unassigned) : [];
            const amount = feeInfo.enabled ? rowAmount(rows) : (Number(t.b) || 0);
            const fe = feeInfo.enabled ? rowFee(rows) : FS.calc.tacticFee(t);
            const ne = ct.mode === 'excl' ? amount : amount - fe;
            tB += amount; tFe += fe;
            const status = `${st}${feeInfo.enabled ? (f.actualized ? ' · actual' : ' · planned') : ''}`;
            if (!feeInfo.enabled || rows.length) {
              h += `<tr><td>${esc(c.brand || '')}</td><td>${esc(c.label)}</td><td>${c.budget || ''}</td><td>${esc(f.n || '')}</td><td>${f.b || ''}</td><td>${esc(status)}</td><td>${cb}</td><td>${tc}</td><td>${ub}</td><td>${esc(t.n || '')}</td><td>${amount.toFixed(2)}</td><td>${fe.toFixed(2)}</td><td>${ne.toFixed(2)}</td><td>${esc(t.sd)}</td><td>${esc(t.ed)}</td>`;
              channels.forEach((ch) => {
                const v = feeInfo.enabled
                  ? rows.filter((row) => row.channelId === ch.id).reduce((sum, row) => sum + row.amount, 0)
                  : (t.ch && t.ch[ch.id]) || 0;
                tCh[ch.id] += v;
                h += `<td>${v ? v.toFixed(2) : ''}</td>`;
              });
              h += `</tr>`;
            }
            appendUnassigned(c, campIndex, f, flightIndex, t, tacticIndex);
          });
          appendUnassigned(c, campIndex, f, flightIndex, null, null);
        }
      });
      appendUnassigned(c, campIndex, null, null, null, null);
    });
    if (feeInfo.enabled) { tB = feeInfo.baseTotal; tFe = feeInfo.total; }
    const crT = FS.calc.calcCreatie();
    const tcT = FS.calc.calcTooling();
    const urT = FS.calc.calcUren();
    const totalNet = ct.mode === 'excl' ? tB : tB - tFe;
    h += `<tr><td class="tot" colspan="6">TOTAAL</td><td class="tot">${tCb + crT}</td><td class="tot">${tTc + tcT}</td><td class="tot">${tUb + urT}</td><td class="tot"></td><td class="tot">${tB}</td><td class="tot">${tFe.toFixed(2)}</td><td class="tot">${totalNet.toFixed(2)}</td><td class="tot"></td><td class="tot"></td>`;
    channels.forEach((ch) => { h += `<td class="tot">${tCh[ch.id] || ''}</td>`; });
    h += `</tr><tr><td colspan="5">Jaarbudget</td><td colspan="${10 + channels.length}">${s.jaarTotal}</td></tr></table>`;
    if (s.budgetJournal.mods.length) {
      h += `<br><table><tr><th colspan="3">Budget Journal</th></tr><tr><th>Type</th><th>Bedrag</th><th>Notitie</th></tr><tr><td>Basis</td><td>${s.budgetJournal.base}</td><td></td></tr>`;
      s.budgetJournal.mods.forEach((m) => {
        h += `<tr><td>Wijziging</td><td>${m.a}</td><td>${esc(m.n || '')}</td></tr>`;
      });
      h += `<tr class="tot"><td>Totaal</td><td>${s.jaarTotal}</td><td></td></tr></table>`;
    }
    h += `</body></html>`;
    downloadBlob(new Blob(['\ufeff' + h], { type: 'application/vnd.ms-excel' }), `${makeFilenamePrefix()}flowchart-export.xls`);
  }

  FS.io = {
    autoSave, writeLocal, hasLocal, loadLocal, saveFile, loadFile, exportCSV, exportXLS, validateImport,
    buildPayload, applyPlanData, downloadBlob, dateStamp, filenamePrefix: makeFilenamePrefix,
  };
})(window.FS = window.FS || {});
