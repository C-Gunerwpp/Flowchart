/* Flowchart Studio — modals
 * Detail-modals voor Campagne / Flight / Tactic + Settings + Bevestiging.
 * Tekstvelden hebben gerichte updates (geen volledige modal-rerender) zodat
 * de cursorpositie behouden blijft tijdens typen.
 */
(function (FS) {
  'use strict';

  const { escapeHtml: esc, escapeAttr: a, formatCurrency: fC, formatCurrency2: fC2,
    formatK: fK, pickColor, autoTextColor, statusColor, dateToWeek, weekRangeLabel, today } = FS.utils;
  const { palHTML } = FS.render;

  /* ------- Funnel-helpers (instelbaar model + cascade) ------- */
  function fnStages() { return FS.state.funnelStages || []; }
  function fnIds() { return fnStages().map((x) => x.id); }
  function fnInfo(id) { return fnStages().find((x) => x.id === id); }
  /** Toegestane funnelstappen op flight-niveau: campagne-selectie (indien
   *  ingevuld) beperkt, anders alle stappen. */
  function allowedFlightFunnels(camp) {
    const cf = (camp.funnels || []).filter((id) => fnInfo(id));
    return cf.length ? cf : fnIds();
  }
  /** Toegestane funnelstap op tactic-niveau: flight-selectie beperkt, anders
   *  campagne-selectie, anders alle stappen. */
  function allowedTacticFunnels(camp, flight) {
    const ff = (flight.funnels || []).filter((id) => fnInfo(id));
    if (ff.length) return ff;
    return allowedFlightFunnels(camp);
  }
  /** Houd flight- en tactic-funnels binnen hun ouder (en verwijder stappen die
   *  niet meer bestaan). Lege ouder = geen beperking. */
  function clampFunnelHierarchy(camp) {
    const ids = fnIds();
    camp.funnels = (camp.funnels || []).filter((id) => ids.includes(id));
    (camp.segs || []).forEach((f) => {
      const allowF = allowedFlightFunnels(camp);
      f.funnels = (f.funnels || []).filter((id) => allowF.includes(id));
      (f.tac || []).forEach((t) => {
        const allowT = allowedTacticFunnels(camp, f);
        if (t.funnel && !allowT.includes(t.funnel)) t.funnel = '';
      });
    });
  }
  /** Chips voor meervoudige funnelselectie (campagne + flight). */
  function funnelChips(selected, allowedIds, groupId) {
    const stages = fnStages().filter((st) => allowedIds.includes(st.id));
    if (!stages.length) return `<div class="fn-picker-empty">Geen funnelstappen beschikbaar — stel ze in via Instellingen › Funnelmodel.</div>`;
    const sel = new Set(selected || []);
    return `<div class="fn-picker" id="${groupId}">` + stages.map((st) => {
      const on = sel.has(st.id);
      return `<label class="fn-chip${on ? ' on' : ''}"${on ? ` style="background:${a(st.color)};color:${a(autoTextColor(st.color))}"` : ''}>`
        + `<input type="checkbox" data-fn="${a(st.id)}"${on ? ' checked' : ''}>`
        + `<span class="fn-chip-dot" style="background:${a(st.color)}"></span>${esc(st.name)}</label>`;
    }).join('') + `</div>`;
  }

  /* ------- Custom confirm dialog ------- */
  let confirmCallback = null;

  function showConfirm(msgHtml, callback, icon) {
    document.getElementById('cfmIcon').textContent = icon || '⚠️';
    // msgHtml may contain trusted <strong>/<br> from callers — keep innerHTML.
    document.getElementById('cfmMsg').innerHTML = msgHtml;
    document.getElementById('cfmBg').classList.add('open');
    confirmCallback = callback;
  }

  function answerConfirm(value) {
    document.getElementById('cfmBg').classList.remove('open');
    const cb = confirmCallback;
    confirmCallback = null;
    if (cb) cb(value);
  }

  /* ------- Modal open/close ------- */
  function openModal() { document.getElementById('modalBg').classList.add('open'); }
  function closeModal() {
    document.getElementById('modalBg').classList.remove('open');
    document.getElementById('modal').classList.remove('wide');
    FS.state.selectedCamp = null;
    FS.state.selectedFlight = null;
    FS.state.selectedTactic = null;
    FS.render.render();
  }
  function openSett(tab) {
    if (FS.readOnly) return;
    setSettingsTab(tab);
    renderSettings();
    document.getElementById('settBg').classList.add('open');
  }
  function closeSett() {
    document.getElementById('settBg').classList.remove('open');
    FS.render.render();
  }

  /** Vergrendelde of alleen-lezen modal: velden blijven leesbaar, maar zijn
   *  niet te wijzigen. In een klantversie geldt dat voor elke modal en tellen
   *  ook ontgrendel-/heropenknoppen (`allow-locked`) niet mee. */
  function setModalLocked(body, locked) {
    const readOnly = !!FS.readOnly;
    body.classList.toggle('mb-locked', !!locked && !readOnly);
    body.classList.toggle('mb-readonly', readOnly);
    if (!locked && !readOnly) return;
    body.querySelectorAll('input,select,textarea,button').forEach((control) => {
      if (readOnly) {
        // Tekst-, getal- en datumvelden: readonly houdt ze leesbaar en kopieerbaar.
        const textLike = control.tagName === 'TEXTAREA' || (control.tagName === 'INPUT'
          && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'color', 'range'].includes(control.type));
        if (textLike) control.readOnly = true;
        else control.disabled = true;
        return;
      }
      if (control.classList.contains('allow-locked') || control.closest('.allow-locked')) return;
      control.disabled = true;
    });
  }

  /* ------- Budget check (campagne overschrijdt of laat over) -------
   * Wordt aangeroepen na elke wijziging op flight/tactic niveau die het
   * totaal kan beïnvloeden: budget aanpassen, flight verwijderen, flight
   * dupliceren, tactic verwijderen, tactic budget aanpassen, etc.
   * Drempel is verlaagd naar €1 zodat het campagne-budget echt meeschuift
   * met flights die kleiner worden of verdwijnen.
   */
  function checkCampBudget(ci, afterFn) {
    const c = FS.state.campaigns[ci];
    if (!c || c.budget <= 0) { if (afterFn) afterFn(); return; }
    // Geen flights? Dan is er niets te synchroniseren — budget mag vrij ingevuld worden.
    if (!c.segs || !c.segs.length) { if (afterFn) afterFn(); return; }
    const flTotal = FS.calc.campaignFlightSum(c);
    // Flights bestaan maar staan allemaal op €0 — geen popup, geen aanpassing.
    if (flTotal <= 0) { if (afterFn) afterFn(); return; }
    const diff = c.budget - flTotal;
    if (flTotal > c.budget) {
      showConfirm(
        `De flights samen kosten <strong>${esc(fC(flTotal))}</strong>, `
        + `maar het campagne budget staat op <strong>${esc(fC(c.budget))}</strong>.<br><br>`
        + `Wil je het campagne budget ophogen naar <strong>${esc(fC(flTotal))}</strong> om te matchen?`,
        (ok) => { if (ok) c.budget = flTotal; if (afterFn) afterFn(); },
        '📈',
      );
    } else if (flTotal < c.budget && diff >= 1) {
      showConfirm(
        `De flights samen kosten <strong>${esc(fC(flTotal))}</strong>, `
        + `dat is <strong>${esc(fC(diff))}</strong> minder dan het campagne budget van ${esc(fC(c.budget))}.<br><br>`
        + `Wil je het campagne budget verlagen naar <strong>${esc(fC(flTotal))}</strong>?<br>`
        + `<span style="font-size:11px;color:#6B7280">Annuleer = budget blijft op ${esc(fC(c.budget))}.</span>`,
        (ok) => { if (ok) c.budget = flTotal; if (afterFn) afterFn(); },
        '📉',
      );
    } else if (afterFn) {
      afterFn();
    }
  }

  /* ------- Tactics buiten flight-periode -------
   * Wordt aangeroepen nadat de start- of einddatum van een flight wijzigt.
   * Detecteert tactics die nu buiten de flight-periode vallen en vraagt
   * via een popup of ze meegeschoven moeten worden. "Nee" zet de
   * flight-datums terug naar de oude waarden.
   */
  function clampFlightTactics(ci, fi, prevSd, prevEd, afterFn) {
    const camp = FS.state.campaigns[ci];
    if (!camp) { if (afterFn) afterFn(); return; }
    const f = camp.segs[fi];
    if (!f || !f.tac || !f.tac.length) { if (afterFn) afterFn(); return; }

    const outside = [];
    f.tac.forEach((t, ti) => {
      if (t.sd < f.sd || t.ed > f.ed || t.sd > f.ed || t.ed < f.sd) {
        outside.push({ ti, name: t.n || `Tactic ${ti + 1}`, sd: t.sd, ed: t.ed });
      }
    });
    if (!outside.length) { if (afterFn) afterFn(); return; }

    const list = outside.map((o) =>
      `<strong>${esc(o.name)}</strong> <span style="opacity:.6">(${esc(weekRangeLabel(o.sd, o.ed))})</span>`,
    ).join('<br>');

    showConfirm(
      `${outside.length} tactic${outside.length === 1 ? '' : 's'} ${outside.length === 1 ? 'valt' : 'vallen'} buiten de nieuwe flight-periode `
      + `(<strong>${esc(weekRangeLabel(f.sd, f.ed))}</strong>):<br><br>${list}<br><br>`
      + `Wilt u ${outside.length === 1 ? 'deze tactic' : 'deze tactics'} meeschuiven naar de flight-periode?<br>`
      + `<span style="opacity:.6;font-size:10px">"Nee" zet de flight-datums terug.</span>`,
      (ok) => {
        if (ok) {
          f.tac.forEach((t) => {
            if (t.sd < f.sd) t.sd = f.sd;
            if (t.sd > f.ed) t.sd = f.ed;
            if (t.ed > f.ed) t.ed = f.ed;
            if (t.ed < f.sd) t.ed = f.sd;
            if (t.ed < t.sd) t.ed = t.sd;
          });
        } else {
          f.sd = prevSd;
          f.ed = prevEd;
        }
        if (afterFn) afterFn();
      },
      '📅',
    );
  }

  function feePctLabel(rate) {
    const percent = Math.round((Number(rate) || 0) * 10000) / 100;
    return `${String(percent).replace('.', ',')}%`;
  }

  function entityFeePreviewHTML(camp, flight) {
    const preview = FS.calc.entityFeePreview(camp, flight);
    const isFlight = !!flight;
    const isExcl = preview.mode === 'excl';
    const status = preview.status === 'actual' ? 'Actual'
      : preview.status === 'forecast' ? 'Prognose' : 'Planned';
    const modeLabel = isExcl ? 'Budget is media' : 'Budget is CTC';
    const modeNote = isExcl ? 'fee komt erbovenop' : 'fee zit in het budget';

    let tiers = '';
    if (!preview.enabled) {
      tiers = `<div class="ef-tier ef-tier-flat"><span>Vaste fee</span><strong>Per kanaal</strong><small>Gebruikt het percentage van het gekozen of ingevulde kanaal</small></div>`;
    } else if (!preview.tiers.length) {
      tiers = `<div class="ef-tier ef-tier-empty"><span>Staffel</span><strong>Geen geldige staffel</strong></div>`;
    } else {
      tiers = preview.tiers.map((tier) => {
        const number = tier.index ? `Staffel ${tier.index}` : 'Staffel';
        const count = preview.scope === 'flight' && !isFlight
          ? ` · ${tier.count} ${tier.count === 1 ? 'flight' : 'flights'}` : '';
        const runOn = tier.isLast ? ' · loopt door' : '';
        const flags = (tier.hasOverrides ? `<em>Kanaalafwijking</em>` : '')
          + (tier.capApplied ? `<em>Maximum toegepast</em>` : '');
        return `<div class="ef-tier"><span>${esc(number)}${esc(count)}</span>`
          + `<strong>${esc(feePctLabel(tier.rate))} basis</strong>`
          + `<small>t/m ${esc(fC(tier.upTo))}${esc(runOn)}</small>${flags}</div>`;
      }).join('');
    }

    let context;
    if (!preview.enabled) {
      context = 'Berekend met de ingestelde kanaalpercentages.';
    } else if (preview.scope === 'campaign') {
      context = isFlight
        ? `Campagnestaffel bepaald op ${fC(preview.selectionBasis || 0)}; de fee hieronder is alleen voor deze flight.`
        : `Staffel bepaald op het campagnebudget van ${fC(preview.selectionBasis || 0)}.`;
    } else if (isFlight) {
      context = `Staffel bepaald op het flightbudget van ${fC(preview.selectionBasis || 0)}.`;
    } else {
      context = 'Staffel wordt per flight bepaald; hieronder staat het campagnetotaal.';
    }

    const ownPlaceholder = isFlight ? flight.feePlaceholderChannel || '' : camp.feePlaceholderChannel || '';
    const campaignPlaceholder = FS.constants.CHANNELS.find((channel) => channel.id === camp.feePlaceholderChannel);
    const emptyLabel = isFlight
      ? campaignPlaceholder
        ? `Campagne volgen — ${campaignPlaceholder.icon} ${campaignPlaceholder.name}`
        : `Campagne volgen — ${preview.enabled ? 'algemene staffelfee' : 'geen voorlopige fee'}`
      : preview.enabled ? 'Algemene staffelfee' : 'Geen voorlopige fee';
    const channelOptions = FS.constants.CHANNELS.map((channel) => {
      const rate = preview.channelRates[channel.id];
      const rateLabel = rate == null ? 'varieert per flight' : feePctLabel(rate);
      return `<option value="${a(channel.id)}"${ownPlaceholder === channel.id ? ' selected' : ''}>`
        + `${esc(channel.icon)} ${esc(channel.name)} — ${esc(rateLabel)}</option>`;
    }).join('');
    const effectiveChannel = FS.constants.CHANNELS.find((channel) => channel.id === preview.placeholderChannel);
    const effectiveRate = effectiveChannel ? preview.channelRates[effectiveChannel.id] : null;
    const effectiveLabel = effectiveChannel
      ? `${effectiveChannel.icon} ${effectiveChannel.name}${effectiveRate == null ? '' : ` · ${feePctLabel(effectiveRate)}`}`
      : preview.enabled ? 'Algemene staffelfee' : 'Geen voorlopige fee';
    const placeholder = `<div class="ef-placeholder"><label><span>Voorlopig kanaal</span>`
      + `<select id="${isFlight ? 'mFfeeChannel' : 'mCfeeChannel'}"><option value="">${esc(emptyLabel)}</option>${channelOptions}</select></label>`
      + `<small>Effectief: <strong>${esc(effectiveLabel)}</strong>. Alleen voor budget zonder tactic-kanaal; ingevulde tactics blijven leidend.</small></div>`;

    const error = preview.errors.length
      ? `<div class="ef-error">Fee niet berekend: ${esc(preview.errors[0])}</div>` : '';
    return `<section class="entity-fee-preview">`
      + `<details class="ef-details"><summary class="ef-head">`
      + `<span class="ef-head-main"><span class="ef-icon">%</span><span class="ef-title"><strong>Handling fee &amp; CTC</strong>`
      + `<small>${esc(status)} · ${preview.scope === 'campaign' ? 'campagnestaffel' : preview.scope === 'flight' ? 'flightstaffel' : 'kanaalfee'}</small></span></span>`
      + `<span class="ef-expand">${FS.readOnly ? 'Details' : 'Fee instellen'}</span></summary>`
      + `<div class="ef-detail-body"><span class="ef-mode ${isExcl ? 'excl' : 'incl'}"><strong>${esc(modeLabel)}</strong><small>${esc(modeNote)}</small></span>`
      + `<div class="ef-tiers">${tiers}</div>${placeholder}`
      + `<div class="ef-context">${esc(context)}</div></div></details>${error}`
      + `<div class="ef-totals">`
      + `<div><span>Netto media</span><strong>${esc(fC2(preview.media))}</strong></div>`
      + `<span class="ef-op">+</span>`
      + `<div><span>Handling fee</span><strong>${esc(fC2(preview.fee))}</strong></div>`
      + `<span class="ef-op">=</span>`
      + `<div class="ef-ctc"><span>Totaal CTC</span><strong>${esc(fC2(preview.ctc))}</strong></div>`
      + `</div></section>`;
  }

  /* ------- Campagne-modal ------- */
  function showCampModal(ci) {
    const camp = FS.state.campaigns[ci];
    FS.state.selectedCamp = camp.id;
    FS.state.selectedFlight = null;
    FS.state.selectedTactic = null;

    const nav = `<strong>${esc(camp.label)}</strong>`
      + `<span style="opacity:.5;margin-left:8px;font-size:9px">${camp.segs.length} flights</span>`;

    let h = '';
    if (camp.locked) {
      h += `<div class="act-banner act-lock"><span class="act-ic">🔒</span>`
        + `<span class="act-msg">Deze campagne is vergrendeld na actualisatie van alle flights.</span>`
        + `<button class="act-btn allow-locked" id="mCunlock">🔓 Ontgrendel</button></div>`;
    } else {
      const need = (camp.segs || []).filter((fl) => FS.calc.flightNeedsActuals(fl)).length;
      if (need > 0) {
        h += `<div class="act-banner act-warn"><span class="act-ic">⚠️</span>`
          + `<span class="act-msg">${need} ${need === 1 ? 'flight wacht' : 'flights wachten'} op actualisatie. Open de flight en vul de werkelijke bestedingen in.</span></div>`;
      }
    }

    h += `<div class="mf"><div class="mf-row">`
      + `<div class="mf-field" style="flex:2"><label>Campagnenaam</label>`
      + `<input id="mCname" type="text" value="${a(camp.label)}"></div>`
      + `<div class="mf-field"><label>Sectie</label><select id="mCsec">`
      + `<option value="losse"${camp.sec === 'losse' ? ' selected' : ''}>Campagnes</option>`
      + `<option value="ao"${camp.sec === 'ao' ? ' selected' : ''}>Always-On</option>`
      + `</select></div></div>`;
    h += `<div class="mf-row"><div class="mf-field"><label>Budget<span class="lbl-help" title="Laat op 0 staan om automatisch het totaal van de flights te gebruiken.">?</span></label>`
      + `<span class="cur-wrap"><span class="cur-sym">€</span><input id="mCbudget" type="number" value="${FS.readOnly ? FS.calc.campaignBudget(camp) : camp.budget || 0}" step="1000"></span></div>`
      + `<div class="mf-field"><label>Kleur</label>${palHTML(camp.col)}</div></div>`;
    h += `<div class="mf-row"><div class="mf-field" style="flex:1"><label>Funnelfases<span class="lbl-help" title="Kies één of meer funnelstappen. Flights en tactics kunnen alleen binnen deze selectie kiezen; leeg = geen beperking.">?</span></label>`
      + funnelChips(camp.funnels, fnIds(), 'mCfunnels') + `</div></div>`;
    h += entityFeePreviewHTML(camp);
    h += `<div class="mf-actions">`
      + `<button class="mbtn" id="mCup">▲</button>`
      + `<button class="mbtn" id="mCdn">▼</button>`
      + `<button class="mbtn grn" id="mCdup">📋 Dupliceer</button>`
      + `<button class="mbtn del" id="mCdel">🗑 Verwijder</button></div></div>`;
    h += `<div class="m-section"><h4>✈️ Flights</h4><button class="mbtn pri" id="mFadd">+ Flight</button></div>`;

    if (!camp.segs.length) {
      h += `<div style="text-align:center;padding:24px;color:#94A3B8;font-size:11px">Nog geen flights.</div>`;
    } else {
      camp.segs.forEach((f, fi) => {
        const stc = statusColor(f.st);
        const needAct = !FS.readOnly && FS.calc.flightNeedsActuals(f);
        h += `<div class="m-item" data-fi="${fi}">`
          + `<div class="m-item-dot" style="background:${a(pickColor(f, camp))}"></div>`
          + `<div class="m-item-info"><div class="m-item-name">${esc(f.n || `Flight ${fi + 1}`)}`
          + (needAct ? `<span class="g-need-act" title="Wacht op actualisatie">!</span>` : '')
          + (f.actualized ? `<span style="margin-left:6px;color:#059669;font-size:10px" title="Geactualiseerd">✓</span>` : '')
          + (stc ? `<span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:${a(stc)};margin-left:6px;vertical-align:middle"></span>` : '')
          + `</div><div class="m-item-meta">`
          + `<span>${esc(fK(FS.calc.flightBudget(f)))}</span>`
          + (f.actualized ? `<span style="color:#9A3412" title="Werkelijk besteed">💵${esc(fK(f.actualBudget || 0))}</span>` : '')
          + (f.cb ? `<span class="camp-crea">🎨${esc(fK(f.cb))}</span>` : '')
          + (f.tc ? `<span class="camp-tool">🔧${esc(fK(f.tc))}</span>` : '')
          + (f.ub ? `<span class="camp-uren">⏱️${esc(fK(f.ub))}</span>` : '')
          + `<span>${esc(weekRangeLabel(f.sd, f.ed))}</span>`
          + `<span>${f.tac ? f.tac.length : 0} tac</span></div></div>`
          + `<div class="m-item-chev">›</div></div>`;
      });
    }

    const flSum = FS.calc.campaignFlightSum(camp);
    if (camp.budget > 0) {
      const diff = camp.budget - flSum;
      h += `<div class="m-total"><span>Flights: ${esc(fC(flSum))} / Budget: ${esc(fC(camp.budget))}</span>`
        + `<span style="color:${diff >= 0 ? '#059669' : '#DC2626'}">`
        + (diff >= 0 ? `✓ ${esc(fC(diff))}` : `⚠ ${esc(fC(Math.abs(diff)))}`)
        + `</span></div>`;
    } else {
      h += `<div class="m-total"><span>Media: ${esc(fC(flSum))}</span></div>`;
    }

    document.getElementById('modalNav').innerHTML = nav;
    const cBody = document.getElementById('modalBody');
    cBody.innerHTML = h;
    setModalLocked(cBody, !!camp.locked);
    openModal();
    FS.render.render();
  }

  /* ------- Flight-modal ------- */
  function showFlightModal(ci, fi) {
    const camp = FS.state.campaigns[ci];
    const f = camp.segs[fi];
    FS.state.selectedCamp = camp.id;
    FS.state.selectedFlight = fi;
    FS.state.selectedTactic = null;

    const nav = `<span class="mnav-back" id="mBack">← ${esc(camp.label)}</span>`
      + `<span style="opacity:.4;margin:0 6px">›</span>`
      + `<strong>✈️ ${esc(f.n || `Flight ${fi + 1}`)}</strong>`;

    let h = '';
    if (camp.locked) {
      h += `<div class="act-banner act-lock"><span class="act-ic">🔒</span>`
        + `<span class="act-msg">Campagne is vergrendeld na actualisatie. Ontgrendel om wijzigingen te maken.</span>`
        + `<button class="act-btn allow-locked" id="mCunlockF">🔓 Ontgrendel</button></div>`;
    } else if (f.actualized) {
      h += `<div class="act-banner act-ok"><span class="act-ic">✅</span>`
        + `<span class="act-msg">Flight is geactualiseerd op ${esc(f.actualizedAt || '')}.</span>`
        + `<button class="act-btn allow-locked" id="mFreopen">↩ Heropenen</button></div>`;
    } else if (FS.calc.flightNeedsActuals(f)) {
      h += `<div class="act-banner act-warn"><span class="act-ic">⚠️</span>`
        + `<span class="act-msg">Deze flight is afgelopen. Vul de werkelijke bestedingen per tactic in en markeer als actual.</span>`
        + `<button class="act-btn" id="mFactual">📋 Maak actual</button></div>`;
    }

    h += `<div class="mf"><div class="mf-row">`
      + `<div class="mf-field" style="flex:2"><label>Flight naam</label>`
      + `<input id="mFname" type="text" value="${a(f.n || '')}"></div>`
      + `<div class="mf-field"><label>Status</label><select id="mFst">`;
    FS.constants.STATUSES.forEach((s) => {
      h += `<option value="${a(s.id)}"${f.st === s.id ? ' selected' : ''}>${esc(s.name)}</option>`;
    });
    h += `</select></div></div>`;

    const potCfg = (FS.state.settings && FS.state.settings.pots) || {};
    const potList = (potCfg.enabled && Array.isArray(potCfg.list)) ? potCfg.list : [];
    const potFieldHTML = potList.length
      ? `<div class="mf-field"><label>Budget uit potje<span class="lbl-help" title="Kies uit welk budget potje het budget van deze flight komt.">?</span></label>`
        + `<select id="mFpot">`
        + `<option value="">— Geen potje —</option>`
        + potList.map((p) => `<option value="${a(p.id)}"${f.pot === p.id ? ' selected' : ''}>${esc(p.name || 'Potje')}</option>`).join('')
        + `</select></div>`
      : '';

    h += `<div class="mf-row">`
      + `<div class="mf-field"><label>Start / Week</label><div style="display:flex;gap:4px">`
      + `<input id="mFsd" type="date" value="${a(f.sd)}" style="width:130px">`
      + `<input id="mFsw" class="mf-week" type="number" value="${dateToWeek(f.sd)}" min="1" max="53"></div></div>`
      + `<div class="mf-field"><label>Eind / Week</label><div style="display:flex;gap:4px">`
      + `<input id="mFed" type="date" value="${a(f.ed)}" style="width:130px">`
      + `<input id="mFew" class="mf-week" type="number" value="${dateToWeek(f.ed)}" min="1" max="53"></div></div>`
      + `<div class="mf-field"><label>Budget<span class="lbl-help" title="Laat op 0 staan om automatisch het totaal van de tactics te gebruiken.">?</span></label>`
      + `<span class="cur-wrap"><span class="cur-sym">€</span><input id="mFb" type="number" value="${FS.readOnly ? FS.calc.flightBudget(f) : f.b || 0}" step="1000"></span></div>`
      + potFieldHTML
      + `</div>`;

    h += entityFeePreviewHTML(camp, f);

    h += `<div class="mf-row">`
      + `<div class="mf-field"><label class="mf-lbl-crea">🎨 Creatie</label>`
      + `<span class="cur-wrap"><span class="cur-sym">€</span><input id="mFcb" class="mf-crea" type="number" value="${f.cb || 0}" step="100"></span></div>`
      + `<div class="mf-field"><label class="mf-lbl-tool">🔧 Tooling</label>`
      + `<span class="cur-wrap"><span class="cur-sym">€</span><input id="mFtc" class="mf-tool" type="number" value="${f.tc || 0}" step="100"></span></div>`
      + `<div class="mf-field"><label class="mf-lbl-uren">⏱️ Uren</label>`
      + `<span class="cur-wrap"><span class="cur-sym">€</span><input id="mFub" class="mf-uren" type="number" value="${f.ub || 0}" step="100"></span></div></div>`;

    const allowF = allowedFlightFunnels(camp);
    f.funnels = (f.funnels || []).filter((id) => allowF.includes(id));
    h += `<div class="mf-row"><div class="mf-field" style="flex:1"><label>Funnelfases<span class="lbl-help" title="Meerdere mogelijk, maar alleen binnen de funnelselectie van de campagne. Leeg = volgt de campagne.">?</span></label>`
      + funnelChips(f.funnels, allowF, 'mFfunnels') + `</div></div>`;

    const audEnabled = !!(FS.state.settings && FS.state.settings.audiences && FS.state.settings.audiences.enabled);
    if (audEnabled) {
      const aud = f.audience;
      h += `<div class="mf-row"><div class="mf-field" style="flex:1"><label>👥 Doelgroep<span class="lbl-help" title="Eén doelgroep per flight: geslacht + leeftijdsrange. Je ziet dit terug in Inzichten.">?</span></label>`;
      if (aud && aud.gender) {
        h += `<div class="mf-aud">`
          + `<select id="mFaudG" class="mf-aud-g">`
          + FS.constants.GENDERS.map((g) => `<option value="${a(g.id)}"${aud.gender === g.id ? ' selected' : ''}>${esc((g.icon ? g.icon + ' ' : '') + g.name)}</option>`).join('')
          + `</select>`
          + `<span class="mf-aud-age"><input id="mFaudMin" class="mf-aud-num" type="number" min="0" max="120" step="1" value="${Number.isFinite(aud.ageMin) ? aud.ageMin : ''}" placeholder="18">`
          + `<span class="mf-aud-dash">–</span>`
          + `<input id="mFaudMax" class="mf-aud-num" type="number" min="0" max="120" step="1" value="${Number.isFinite(aud.ageMax) ? aud.ageMax : ''}" placeholder="65"><span class="mf-aud-suf">jaar</span></span>`
          + `<button class="mf-aud-del" id="mFaudDel" title="Doelgroep verwijderen">✕</button>`
          + `</div>`;
      } else {
        h += `<button class="mbtn mf-aud-add" id="mFaudAdd">+ Doelgroep toevoegen</button>`;
      }
      h += `</div></div>`;
    }

    if (f.actualized) {
      const planned = f.plannedBudget != null ? f.plannedBudget : FS.calc.flightBudget(f);
      const act = f.actualBudget || 0;
      const dAct = act - planned;
      const dCol = dAct > 0 ? '#DC2626' : dAct < 0 ? '#059669' : '#6B7280';
      const dSign = dAct > 0 ? '+' : '';
      h += `<div class="mf-row act-compare">`
        + `<div class="mf-field"><label>📐 Planned budget</label>`
        + `<span class="cur-wrap"><span class="cur-sym">€</span><input class="act-planned" type="number" value="${planned}" disabled style="background:#F1F5F9;color:#475569"></span></div>`
        + `<div class="mf-field"><label>💵 Werkelijk besteed</label>`
        + `<span class="cur-wrap"><span class="cur-sym">€</span><input class="act-actual" type="number" value="${act}" disabled style="background:#FFF7ED;color:#9A3412;font-weight:700"></span></div>`
        + `<div class="mf-field"><label>Verschil</label>`
        + `<span class="cur-wrap"><span class="cur-sym" style="color:${dCol}">€</span><input value="${dSign}${esc(fC(dAct).replace(/^€\s?/, ''))}" disabled style="color:${dCol};font-weight:700"></span></div></div>`;
    }

    h += `<div class="mf-actions">`
      + `<button class="mbtn" id="mFshiftL4" title="4 weken naar links">«</button>`
      + `<button class="mbtn" id="mFshiftL1" title="1 week naar links">‹</button>`
      + `<span class="mf-shift-lbl">Verschuif flight</span>`
      + `<button class="mbtn" id="mFshiftR1" title="1 week naar rechts">›</button>`
      + `<button class="mbtn" id="mFshiftR4" title="4 weken naar rechts">»</button>`
      + `<span style="flex:1"></span>`
      + `<button class="mbtn grn" id="mFdup">📋 Dupliceer</button>`
      + `<button class="mbtn del" id="mFdel">🗑 Verwijder</button></div></div>`;

    h += `<div class="m-section"><h4>🎯 Tactics</h4><button class="mbtn pri" id="mTadd">+ Tactic</button></div>`;
    if (!f.tac || !f.tac.length) {
      h += `<div style="text-align:center;padding:24px;color:#94A3B8;font-size:11px">Geen tactics — budget op flight niveau.</div>`;
    } else {
      f.tac.forEach((t, ti) => {
        const chs = [];
        for (const k in t.ch) if (t.ch[k]) chs.push(k);
        h += `<div class="m-item" data-ti="${ti}">`
          + `<div class="m-item-dot" style="background:${a(pickColor(t, { col: pickColor(f, camp) }))}"></div>`
          + `<div class="m-item-info"><div class="m-item-name">${esc(t.n || `Tactic ${ti + 1}`)}</div>`
          + `<div class="m-item-meta"><span>${esc(fK(t.b))}</span>`
          + `<span>${esc(weekRangeLabel(t.sd, t.ed))}</span>`
          + `<span>${esc(chs.join(', ') || '–')}</span></div></div>`
          + `<div class="m-item-mv" title="Volgorde in de Gantt wijzigen">`
          + `<button type="button" class="m-mv" data-mv="up" data-ti="${ti}" title="Naar boven"${ti === 0 ? ' disabled' : ''}>▲</button>`
          + `<button type="button" class="m-mv" data-mv="down" data-ti="${ti}" title="Naar beneden"${ti === f.tac.length - 1 ? ' disabled' : ''}>▼</button>`
          + `</div>`
          + `<div class="m-item-chev">›</div></div>`;
      });
    }

    const tacSum = FS.calc.flightBudgetFromTactics(f);
    if (f.b > 0 && f.tac && f.tac.length) {
      const diff = f.b - tacSum;
      h += `<div class="m-total"><span>Tactics: ${esc(fC(tacSum))} / Budget: ${esc(fC(f.b))}</span>`
        + `<span style="color:${diff >= 0 ? '#059669' : '#DC2626'}">`
        + (diff >= 0 ? `✓ ${esc(fC(diff))}` : `⚠ ${esc(fC(Math.abs(diff)))}`)
        + `</span></div>`;
    } else {
      h += `<div class="m-total"><span>Totaal: ${esc(fC(FS.calc.flightBudget(f)))}</span>`
        + (f.cb ? `<span class="camp-crea">🎨${esc(fC(f.cb))}</span>` : '')
        + (f.tc ? `<span class="camp-tool">🔧${esc(fC(f.tc))}</span>` : '')
        + (f.ub ? `<span class="camp-uren">⏱️${esc(fC(f.ub))}</span>` : '')
        + `</div>`;
    }

    document.getElementById('modalNav').innerHTML = nav;
    const fBody = document.getElementById('modalBody');
    fBody.innerHTML = h;
    setModalLocked(fBody, !!camp.locked || !!f.actualized);
    openModal();
    FS.render.render();
  }

  /* ------- Tactic-modal ------- */
  function showTacticModal(ci, fi, ti) {
    const camp = FS.state.campaigns[ci];
    const f = camp.segs[fi];
    const t = f.tac[ti];
    FS.state.selectedCamp = camp.id;
    FS.state.selectedFlight = fi;
    FS.state.selectedTactic = ti;

    const nav = `<span class="mnav-back" id="mBack">← ${esc(f.n || 'Flight')}</span>`
      + `<span style="opacity:.4;margin:0 6px">›</span>`
      + `<strong>${esc(t.n || `Tactic ${ti + 1}`)}</strong>`;

    let h = '';
    if (camp.locked) {
      h += `<div class="act-banner act-lock"><span class="act-ic">🔒</span>`
        + `<span class="act-msg">Campagne is vergrendeld na actualisatie. Ontgrendel om wijzigingen te maken.</span>`
        + `<button class="act-btn allow-locked" id="mCunlockT">🔓 Ontgrendel</button></div>`;
    } else if (f.actualized) {
      h += `<div class="act-banner act-ok"><span class="act-ic">✅</span>`
        + `<span class="act-msg">Flight is geactualiseerd. Open de flight om te heropenen.</span></div>`;
    }
    const allowT = allowedTacticFunnels(camp, f);
    if (t.funnel && !allowT.includes(t.funnel)) t.funnel = '';
    h += `<div class="mf"><div class="mf-row">`
      + `<div class="mf-field" style="flex:2"><label>Tactic naam</label>`
      + `<input id="mTname" type="text" value="${a(t.n || '')}"></div>`
      + `<div class="mf-field"><label>Funnelstap<span class="lbl-help" title="Één stap, binnen de selectie van de flight/campagne. Leeg = volgt de flight/campagne.">?</span></label>`
      + `<select id="mTfunnel"><option value="">— geen —</option>`
      + fnStages().filter((st) => allowT.includes(st.id)).map((st) =>
        `<option value="${a(st.id)}"${t.funnel === st.id ? ' selected' : ''}>${esc(st.name)}</option>`).join('')
      + `</select></div></div>`;

    h += `<div class="mf-row">`
      + `<div class="mf-field"><label>Start / Week</label><div style="display:flex;gap:4px">`
      + `<input id="mTsd" type="date" value="${a(t.sd)}" min="${a(f.sd)}" max="${a(f.ed)}" style="width:130px">`
      + `<input id="mTsw" class="mf-week" type="number" value="${dateToWeek(t.sd)}"></div></div>`
      + `<div class="mf-field"><label>Eind / Week</label><div style="display:flex;gap:4px">`
      + `<input id="mTed" type="date" value="${a(t.ed)}" min="${a(f.sd)}" max="${a(f.ed)}" style="width:130px">`
      + `<input id="mTew" class="mf-week" type="number" value="${dateToWeek(t.ed)}"></div></div></div>`;

    const hasAct = Object.prototype.hasOwnProperty.call(t, 'actual');
    const act = hasAct ? (Number(t.actual) || 0) : 0;
    const dAct = act - t.b;
    const dCol = dAct > 0 ? '#DC2626' : dAct < 0 ? '#059669' : '#6B7280';
    const dSign = dAct > 0 ? '+' : '';
    const dHtml = hasAct
      ? `<span class="cur-wrap"><span class="cur-sym">€</span><input value="${dSign}${esc(fC(dAct).replace(/^€\s?/, ''))}" disabled style="color:${dCol};font-weight:700"></span>`
      : `<span class="cur-wrap"><span class="cur-sym" style="color:#CBD5E1">€</span><input value="–" disabled style="color:#94A3B8"></span>`;
    h += `<div class="mf-row">`
      + `<div class="mf-field"><label>💵 Werkelijk besteed${t.actualAuto ? ' <span class="act-auto-tag">automatisch verdeeld</span>' : ''}</label>`
      + `<span class="cur-wrap"><span class="cur-sym">€</span><input id="mTact" type="number" value="${hasAct ? a(act) : ''}" min="0" step="100" placeholder="Nog niet ingevuld" style="border-color:#FED7AA;background:#FFF7ED"></span></div>`
      + `<div class="mf-field"><label>Verschil</label>${dHtml}</div></div>`;

    h += `<div class="mf-row"><div class="mf-field"><label>Kleur</label>${palHTML(t.col || '')}</div></div>`;
    // Notities zijn intern en gaan niet mee in een klantversie.
    if (!FS.readOnly) {
      h += `<div class="mf-row"><div class="mf-field" style="flex:2"><label>Notities</label>`
        + `<textarea id="mTnt" style="width:100%;min-height:40px;resize:vertical">${esc(t.nt || '')}</textarea></div></div>`;
    }
    h += `<div class="mf-actions"><button class="mbtn del" id="mTdel">🗑 Verwijder</button></div></div>`;

    // Enkelvoudige kanaalkeuze: per tactic precies één kanaal. Het budget van dat
    // kanaal is meteen het tacticbudget — geen aparte budgetinvoer nodig.
    const selCh = Object.keys(t.ch || {})[0] || '';
    const chBudget = selCh ? (t.ch[selCh] || 0) : 0;
    const feeAllocation = selCh ? FS.calc.allocationForTactic(camp, f, t) : { amount: 0, fee: 0 };
    const chF = feeAllocation.fee;
    const feeNet = FS.calc.feeMode() === 'excl' ? feeAllocation.amount : feeAllocation.amount - chF;
    h += `<div class="m-section"><h4>📡 Kanaal & KPI's</h4></div><div class="mf tac-ch">`;
    h += `<div class="mf-row">`
      + `<div class="mf-field" style="flex:2"><label>Kanaal<span class="lbl-help" title="Kies één kanaal per tactic. Het budget hiernaast is meteen het tacticbudget.">?</span></label>`
      + `<select id="mTchannel"><option value="">— kies een kanaal —</option>`
      + FS.constants.CHANNELS.map((ch) =>
        `<option value="${a(ch.id)}"${selCh === ch.id ? ' selected' : ''}>${a(ch.icon)} ${esc(ch.name)}</option>`).join('')
      + `</select></div>`
      + `<div class="mf-field"><label>Budget</label>`
      + `<span class="cur-wrap"><span class="cur-sym">€</span><input id="mTchbudget" type="number" value="${chBudget}" step="100"${selCh ? '' : ' disabled'}></span></div>`
      + `</div>`;
    if (selCh) {
      const protos = FS.constants.CHANNEL_BUYING_PROTOCOLS[selCh] || ['IO'];
      const curBp = (t.bp && t.bp[selCh]) || '';
      h += `<div class="mf-row"><div class="mf-field" style="flex:1"><label>🛒 Inkoopprotocol</label>`
        + `<select class="bpv" data-ch="${a(selCh)}"><option value="">–</option>`
        + protos.map((p) => `<option value="${a(p)}"${curBp === p ? ' selected' : ''}>${esc(p)}</option>`).join('')
        + `</select></div></div>`;
      if (chF > 0.005) {
        h += `<div class="tac-fee-note">💰 ${FS.state.feeTiers && FS.state.feeTiers.enabled ? 'Staffelfee' : 'Fee'}: ${esc(fC2(chF))} · Netto media: ${esc(fC2(feeNet))}</div>`;
      }
      const mets = FS.constants.CHANNEL_METRICS[selCh] || ['Impressies'];
      const tm = (t.met && t.met[selCh]) || {};
      h += `<div class="tac-kpis"><label class="tac-kpis-lbl">📊 KPI's <span class="tac-kpis-opt">(optioneel)</span></label><div class="ch-det">`;
      mets.forEach((mk) => {
        const mkey = mk.toLowerCase().replace(/[^a-z0-9]/g, '');
        h += `<div class="ch-mf"><label>${esc(mk)}</label>`
          + `<input class="metv" data-ch="${a(selCh)}" data-mk="${a(mkey)}" value="${a(tm[mkey] || '')}" placeholder="–"></div>`;
      });
      h += `</div></div>`;
    }
    h += `</div>`;

    document.getElementById('modalNav').innerHTML = nav;
    const tBody = document.getElementById('modalBody');
    tBody.innerHTML = h;
    setModalLocked(tBody, !!camp.locked || !!f.actualized);
    document.getElementById('modal').classList.add('wide');
    openModal();
    FS.render.render();
  }

  /* ------- Settings ------- */
  // Actieve tab in de instellingen. 'personalisatie' = functies aan/uit +
  // funnelmodel + communicatie; 'budget' = budget & kosten (los gekoppeld).
  let activeSettingsTab = 'personalisatie';
  const openFeeTierChannels = new Set();

  function toggleFeeTierChannels(id) {
    if (openFeeTierChannels.has(id)) openFeeTierChannels.delete(id);
    else openFeeTierChannels.add(id);
  }

  function forgetFeeTierChannels(id) {
    openFeeTierChannels.delete(id);
  }

  function pctInputValue(rate, blank) {
    if (rate == null || rate === '' || !Number.isFinite(Number(rate))) return '';
    if (blank && rate == null) return '';
    return String(parseFloat((Number(rate) * 100).toPrecision(10)));
  }

  function feeTierValidation(tier, tiers) {
    const errors = [];
    const upTo = tier.upTo == null || tier.upTo === '' ? NaN : Number(tier.upTo);
    const rate = tier.rate == null || tier.rate === '' ? NaN : Number(tier.rate);
    if (!Number.isFinite(upTo) || upTo <= 0) errors.push('Vul een grensbedrag groter dan €0 in.');
    if (Number.isFinite(upTo) && tiers.filter((row) => Number(row.upTo) === upTo).length > 1) errors.push('Elke grens moet uniek zijn.');
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) errors.push('Algemene fee moet tussen 0% en 100% liggen.');
    const invalidChannels = Object.keys(tier.channelRates || {}).filter((ch) => {
      const raw = tier.channelRates[ch];
      const value = raw == null || raw === '' ? NaN : Number(raw);
      return !Number.isFinite(value) || value < 0 || value > 1;
    });
    if (invalidChannels.length) errors.push(`${invalidChannels.length} ongeldige kanaalafwijking(en).`);
    return errors;
  }
  function setSettingsTab(tab) {
    if (tab === 'budget' || tab === 'personalisatie') activeSettingsTab = tab;
  }

  function renderSettings() {
    const tabs = [
      { id: 'personalisatie', label: '⚙️ Personalisatie' },
      { id: 'budget', label: '💰 Budget & kosten' },
    ];
    let h = `<div class="set-tabs">` + tabs.map((t) =>
      `<button class="set-tab${activeSettingsTab === t.id ? ' on' : ''}" data-settab="${a(t.id)}">${esc(t.label)}</button>`,
    ).join('') + `</div><div class="set-pane">`;
    h += activeSettingsTab === 'budget' ? renderSettingsBudget() : renderSettingsPersonalisatie();
    h += `</div>`;
    document.getElementById('settBody').innerHTML = h;
  }

  function campaignCostRows(field) {
    return FS.state.campaigns.map((camp, campaignIndex) => {
      const flights = (camp.segs || []).filter((flight) => (Number(flight[field]) || 0) !== 0);
      const total = flights.reduce((sum, flight) => sum + (Number(flight[field]) || 0), 0);
      if (!total) return '';
      const name = camp.label || `Campagne ${campaignIndex + 1}`;
      const flightLabel = flights.length === 1 ? '1 flight' : `${flights.length} flights`;
      return `<div class="j-row j-row-auto">`
        + `<span class="j-sign ${total >= 0 ? 'j-pos' : 'j-neg'}">${total >= 0 ? '+' : '−'}</span>`
        + `<span class="j-auto-amt">${esc(fC(Math.abs(total)))}</span>`
        + `<span class="j-auto-name" title="${a(name)}"><strong>${esc(name)}</strong><small>${flightLabel}</small></span>`
        + `<span class="j-auto-source" title="Automatisch opgeteld uit flights">auto</span></div>`;
    }).join('');
  }

  /** Budget & kosten — losgekoppeld van de overige instellingen. Beheert het
   *  jaarbudget, creatie, tooling, uren en de handling fees. */
  function renderSettingsBudget() {
    const s = FS.state;
    const bj = s.budgetJournal;

    let h = `<p class="set-intro">Beheer het jaarbudget en de bijkomende kosten (creatie, tooling, uren en handling fees).</p>`;

    // -- Budget --
    h += `<section class="ss-card"><div class="ss-head"><span class="ss-ic ss-ic-bg">💰</span><h4>Budget</h4></div><div class="ss-body">`
      + `<div class="j-row j-row-base"><span class="j-lbl">Basisbudget</span>`
      + `<span class="cur-wrap cur-j" style="width:100%;display:inline-block"><span class="cur-sym">€</span><input type="number" class="j-amt" id="sjBase" value="${bj.base}" step="1000"></span></div>`;
    bj.mods.forEach((m, i) => { h += journalRow('bj', i, m, 1000); });
    h += `</div><div class="ss-foot"><button class="ss-add sjm-add" data-j="bj">+ Wijziging</button>`
      + `<span class="ss-tot">Totaal <strong>${esc(fC(s.jaarTotal))}</strong></span></div></section>`;

    // -- Creatie --
    const totCreatie = FS.calc.totalCreatieFlights();
    const creatieRows = campaignCostRows('cb');
    h += `<section class="ss-card"><div class="ss-head"><span class="ss-ic ss-ic-cr">🎨</span><h4>Creatie</h4>`
      + `<span class="ss-auto">${esc(fC(totCreatie))} <em>uit flights</em></span></div><div class="ss-body">`;
    h += creatieRows;
    s.creatieJournal.mods.forEach((m, i) => { h += journalRow('cj', i, m, 100); });
    if (!creatieRows && !s.creatieJournal.mods.length) h += `<div class="ss-empty">Nog geen creatiekosten</div>`;
    h += `</div><div class="ss-foot"><button class="ss-add sjm-add" data-j="cj">+ Overig creatie</button>`
      + `<span class="ss-tot">Totaal <strong>${esc(fC(totCreatie + FS.calc.calcCreatie()))}</strong></span></div></section>`;

    // -- Tooling --
    const totTooling = FS.calc.totalToolingFlights();
    const toolingRows = campaignCostRows('tc');
    h += `<section class="ss-card"><div class="ss-head"><span class="ss-ic ss-ic-tl">🔧</span><h4>Tooling</h4>`
      + `<span class="ss-auto">${esc(fC(totTooling))} <em>uit flights</em></span></div><div class="ss-body">`;
    h += toolingRows;
    s.toolingJournal.mods.forEach((m, i) => { h += journalRow('tj', i, m, 100); });
    if (!toolingRows && !s.toolingJournal.mods.length) h += `<div class="ss-empty">Nog geen toolingkosten</div>`;
    h += `</div><div class="ss-foot"><button class="ss-add sjm-add" data-j="tj">+ Overig tooling</button>`
      + `<span class="ss-tot">Totaal <strong>${esc(fC(totTooling + FS.calc.calcTooling()))}</strong></span></div></section>`;

    // -- Uren begroting (alternatief voor de handling fee: klanten zonder fee) --
    const totUren = FS.calc.totalUrenFlights();
    h += `<section class="ss-card"><div class="ss-head"><span class="ss-ic ss-ic-ur">⏱️</span><h4>Uren begroting</h4>`
      + `<span class="ss-auto">${esc(fC(totUren))} <em>uit flights</em></span></div><div class="ss-body">`;
    s.urenJournal.mods.forEach((m, i) => { h += journalRow('uj', i, m, 100); });
    if (!s.urenJournal.mods.length) h += `<div class="ss-empty">Nog geen overige uren</div>`;
    h += `</div><div class="ss-foot"><button class="ss-add sjm-add" data-j="uj">+ Overig uren</button>`
      + `<span class="ss-tot">Totaal <strong>${esc(fC(totUren + FS.calc.calcUren()))}</strong></span></div></section>`;

    // -- Fees + optionele staffels --
    const feeCfg = s.feeTiers || s.defaultFeeTiers();
    const tiers = Array.isArray(feeCfg.tiers) ? feeCfg.tiers : [];
    const bd = FS.calc.budgetBreakdown();
    const formula = bd.mode === 'excl' ? 'fee = media × %' : 'fee = CTC × % / (100 + %)';
    const feeStatus = bd.feeStatus === 'actual' ? 'actual' : bd.feeStatus === 'forecast' ? 'prognose (actual + planned)' : 'planned prognose';
    h += `<section class="ss-card fee-settings"><div class="ss-head"><span class="ss-ic ss-ic-fe">⚙️</span><h4>Handling Fee per kanaal</h4>`
      + `<span class="ss-hint">${esc(formula)}</span></div><div class="ss-body">`
      + `<div class="ss-toggle fee-tier-toggle"><label for="feeTiersEnable">Staffels gebruiken`
      + `<span class="ss-hint-sm">Selecteer één tarief op basis van het volledige campagne- of flightbudget.</span></label>`
      + `<div class="tg-sw${feeCfg.enabled ? ' on' : ''}" id="feeTiersEnable" role="switch" aria-label="Staffels gebruiken" aria-checked="${!!feeCfg.enabled}" tabindex="0"></div></div>`;

    if (!feeCfg.enabled) {
      h += `<div class="fee-flat-note">Vlakke fee per kanaal</div><div class="fee-grid">`;
      FS.constants.CHANNELS.forEach((ch) => {
        const rawPct = s.fees[ch.id] ? s.fees[ch.id] * 100 : 0;
        const dp = rawPct ? String(parseFloat(rawPct.toPrecision(10))) : '';
        h += `<div class="fee-item"><label><span class="fi-ic">${ch.icon}</span>${esc(ch.name)}</label>`
          + `<div class="fi-input"><input type="number" class="sf-in" data-ch="${a(ch.id)}" value="${a(dp)}" placeholder="0" min="0" max="100" step="any"><span class="fi-suf">%</span></div></div>`;
      });
      h += `</div>`;
    } else {
      const validCount = tiers.filter((tier) => feeTierValidation(tier, tiers).length === 0).length;
      h += `<div class="fee-scope"><div><strong>Berekenen per</strong><span>De staffel wordt voor ieder gekozen niveau apart bepaald.</span></div>`
        + `<div class="fee-scope-options" role="radiogroup" aria-label="Staffelniveau">`
        + `<button type="button" class="fee-scope-btn${feeCfg.scope !== 'flight' ? ' on' : ''}" data-ft-scope="campaign" role="radio" aria-checked="${feeCfg.scope !== 'flight'}">Campagne</button>`
        + `<button type="button" class="fee-scope-btn${feeCfg.scope === 'flight' ? ' on' : ''}" data-ft-scope="flight" role="radio" aria-checked="${feeCfg.scope === 'flight'}">Flight</button></div></div>`
        + `<div class="fee-tier-help">Het gevonden percentage geldt over het <strong>hele bedrag</strong>; staffels worden niet progressief opgeteld.</div>`
        + `<div class="fee-tier-list">`;
      tiers.forEach((tier, index) => {
        const errors = feeTierValidation(tier, tiers);
        const opened = openFeeTierChannels.has(tier.id);
        const overrides = tier.channelRates || {};
        const overrideCount = Object.keys(overrides).length;
        h += `<div class="fee-tier-row${errors.length ? ' invalid' : ''}" data-tier-id="${a(tier.id)}">`
          + `<div class="fee-tier-main"><span class="fee-tier-index">${index + 1}</span>`
          + `<label class="fee-tier-field"><span>Budget t/m</span><span class="cur-wrap"><span class="cur-sym">€</span>`
          + `<input type="number" class="ft-up-to" data-id="${a(tier.id)}" value="${a(tier.upTo != null && Number.isFinite(Number(tier.upTo)) ? tier.upTo : '')}" min="0" step="1000" placeholder="50.000"></span></label>`
          + `<label class="fee-tier-field fee-tier-pct"><span>Algemene fee</span><span class="fi-input">`
          + `<input type="number" class="ft-rate" data-id="${a(tier.id)}" value="${a(pctInputValue(tier.rate))}" min="0" max="100" step="any" placeholder="0"><span class="fi-suf">%</span></span></label>`
          + `<button type="button" class="ft-ch-toggle${opened ? ' on' : ''}" data-id="${a(tier.id)}" aria-expanded="${opened}">Kanalen${overrideCount ? ` <b>${overrideCount}</b>` : ''}<span>${opened ? '▴' : '▾'}</span></button>`
          + `<button type="button" class="ft-del" data-id="${a(tier.id)}" title="Staffel verwijderen" aria-label="Staffel ${index + 1} verwijderen">✕</button></div>`;
        if (errors.length) h += `<div class="fee-tier-error">⚠ ${esc(errors.join(' '))}</div>`;
        if (opened) {
          h += `<div class="fee-tier-channels"><div class="fee-tier-channels-head"><strong>Kanaalafwijkingen</strong>`
            + `<span>Leeg = algemene fee · 0 = geen fee</span></div><div class="fee-tier-channel-grid">`;
          FS.constants.CHANNELS.forEach((ch) => {
            const hasOverride = Object.prototype.hasOwnProperty.call(overrides, ch.id);
            h += `<label class="fee-tier-channel"><span>${ch.icon} ${esc(ch.name)}</span><span class="fi-input">`
              + `<input type="number" class="ft-ch-rate" data-id="${a(tier.id)}" data-ch="${a(ch.id)}" value="${hasOverride ? a(pctInputValue(overrides[ch.id])) : ''}" min="0" max="100" step="any" placeholder="${a(pctInputValue(tier.rate) || '0')}"><span class="fi-suf">%</span></span></label>`;
          });
          h += `</div></div>`;
        }
        h += `</div>`;
      });
      if (!tiers.length) h += `<div class="ss-empty fee-tier-empty">Nog geen staffels — voeg de eerste staffel toe.</div>`;
      h += `</div><div class="fee-tier-actions"><button type="button" class="ss-add ft-add">+ Staffel</button>`
        + `<span>${validCount}/${tiers.length} geldig</span></div>`;
      if (!validCount) h += `<div class="fee-tier-global-error">⚠ Zonder geldige staffel wordt tijdelijk €0 handling fee berekend.</div>`;

      const cap = feeCfg.cap || { enabled: false, above: 0, kind: 'amount', value: 0 };
      const capValue = cap.kind === 'rate' ? pctInputValue(cap.value) : (cap.value != null && Number.isFinite(Number(cap.value)) ? cap.value : '');
      const capInvalid = cap.enabled && (!(cap.above != null && Number(cap.above) > 0) || cap.value == null || !Number.isFinite(Number(cap.value)) || Number(cap.value) < 0
        || (cap.kind === 'rate' && Number(cap.value) > 1));
      h += `<div class="fee-cap${capInvalid ? ' invalid' : ''}"><div class="ss-toggle"><label for="feeCapEnable">Maximum fee`
        + `<span class="ss-hint-sm">Begrens boven een drempel de totale fee per ${feeCfg.scope === 'flight' ? 'flight' : 'campagne'}.</span></label>`
        + `<div class="tg-sw${cap.enabled ? ' on' : ''}" id="feeCapEnable" role="switch" aria-label="Maximum fee gebruiken" aria-checked="${!!cap.enabled}" tabindex="0"></div></div>`;
      if (cap.enabled) {
        h += `<div class="fee-cap-fields"><label><span>Boven budget</span><span class="cur-wrap"><span class="cur-sym">€</span>`
          + `<input type="number" id="feeCapAbove" value="${a(cap.above != null && Number.isFinite(Number(cap.above)) ? cap.above : '')}" min="0" step="1000"></span></label>`
          + `<label><span>Maximum als</span><select id="feeCapKind"><option value="amount"${cap.kind !== 'rate' ? ' selected' : ''}>Vast bedrag</option><option value="rate"${cap.kind === 'rate' ? ' selected' : ''}>Percentage</option></select></label>`
          + `<label><span>Maximum</span><span class="${cap.kind === 'rate' ? 'fi-input' : 'cur-wrap'}">`
          + (cap.kind === 'rate' ? '' : `<span class="cur-sym">€</span>`)
          + `<input type="number" id="feeCapValue" value="${a(capValue)}" min="0"${cap.kind === 'rate' ? ' max="100" step="any"' : ' step="100"'}>`
          + (cap.kind === 'rate' ? `<span class="fi-suf">%</span>` : '') + `</span></label></div>`;
        if (capInvalid) h += `<div class="fee-tier-error">⚠ Vul een geldige drempel en een maximum tussen ${cap.kind === 'rate' ? '0% en 100%' : '€0 en hoger'} in.</div>`;
      }
      h += `</div>`;
    }
    if (bd.feeErrors && bd.feeErrors.length) {
      h += `<div class="fee-tier-global-error">⚠ Fee niet berekend: ${esc(bd.feeErrors[0])}</div>`;
    }
    h += `<div class="fee-live-preview"><span>Huidige ${esc(feeStatus)}</span><strong>${esc(fC(bd.fee))}</strong>`
      + (feeCfg.enabled ? `<em>over ${esc(fC(bd.feeBase))} media · per ${feeCfg.scope === 'flight' ? 'flight' : 'campagne'}</em>` : '')
      + `</div></div></section>`;

    return h;
  }

  /** Personalisatie — zet functies aan die je nodig hebt en stel het funnelmodel
   *  en de klantcommunicatie in. Los van het budget. */
  function renderSettingsPersonalisatie() {
    const s = FS.state;

    let h = `<p class="set-intro">Personaliseer de tool: zet functies aan die je nodig hebt en stel het funnelmodel en de klantcommunicatie in.</p>`;

    // -- Funnelmodel (instelbaar) --
    const stages = s.funnelStages || [];
    h += `<section class="ss-card"><div class="ss-head"><span class="ss-ic ss-ic-fn">🪜</span><h4>Funnelmodel</h4>`
      + `<span class="ss-hint">Bepaalt de stappen die je per campagne, tactic en flight kunt kiezen</span></div><div class="ss-body"><div class="fn-edit">`;
    stages.forEach((st, i) => {
      h += `<div class="fn-edit-row" data-i="${i}">`
        + `<input type="color" class="fn-color" data-i="${i}" value="${a(st.color || '#3B82F6')}" title="Kleur">`
        + `<input type="text" class="fn-name" data-i="${i}" value="${a(st.name || '')}" placeholder="Naam funnelstap">`
        + `<button class="fn-mv fn-up" data-i="${i}" title="Omhoog"${i === 0 ? ' disabled' : ''}>▲</button>`
        + `<button class="fn-mv fn-dn" data-i="${i}" title="Omlaag"${i === stages.length - 1 ? ' disabled' : ''}>▼</button>`
        + `<button class="fn-del" data-i="${i}" title="Verwijderen">✕</button></div>`;
    });
    if (!stages.length) h += `<div class="ss-empty">Nog geen funnelstappen — voeg er een toe</div>`;
    h += `</div></div><div class="ss-foot"><button class="ss-add fn-add">+ Funnelstap</button>`
      + `<span class="ss-tot">${stages.length} ${stages.length === 1 ? 'stap' : 'stappen'}</span></div></section>`;

    // -- Budget potjes (instelbaar per klant) --
    const potCfg = (s.settings && s.settings.pots) || { enabled: false, list: [] };
    const potList = Array.isArray(potCfg.list) ? potCfg.list : [];
    const potsOn = !!potCfg.enabled;
    h += `<section class="ss-card"><div class="ss-head"><span class="ss-ic ss-ic-bg">🪙</span><h4>Budget potjes</h4>`
      + `<span class="ss-hint">Voor klanten die hun budget uit meerdere potjes verdelen</span></div><div class="ss-body">`
      + `<div class="ss-toggle"><label for="potEnable">Klant werkt met meerdere budget potjes`
      + `<span class="ss-hint-sm">Zet aan om per flight te kiezen uit welk potje het budget komt.</span></label>`
      + `<div class="tg-sw${potsOn ? ' on' : ''}" id="potEnable" role="switch" aria-checked="${potsOn}" tabindex="0"></div></div>`;
    if (potsOn) {
      h += `<div class="pot-edit">`;
      potList.forEach((p, i) => {
        h += `<div class="pot-edit-row" data-i="${i}">`
          + `<input type="text" class="pot-name" data-i="${i}" value="${a(p.name || '')}" placeholder="Naam potje (bijv. Merkbudget)">`
          + `<button class="pot-mv pot-up" data-i="${i}" title="Omhoog"${i === 0 ? ' disabled' : ''}>▲</button>`
          + `<button class="pot-mv pot-dn" data-i="${i}" title="Omlaag"${i === potList.length - 1 ? ' disabled' : ''}>▼</button>`
          + `<button class="pot-del" data-i="${i}" title="Verwijderen">✕</button></div>`;
      });
      if (!potList.length) h += `<div class="ss-empty">Nog geen potjes — voeg er een toe</div>`;
      h += `</div>`;
    }
    h += `</div>`;
    if (potsOn) {
      h += `<div class="ss-foot"><button class="ss-add pot-add">+ Potje</button>`
        + `<span class="ss-tot">${potList.length} ${potList.length === 1 ? 'potje' : 'potjes'}</span></div>`;
    }
    h += `</section>`;

    // -- Doelgroepen op flight-niveau (instelbaar per klant) --
    const audCfg = (s.settings && s.settings.audiences) || { enabled: false };
    const audOn = !!audCfg.enabled;
    h += `<section class="ss-card"><div class="ss-head"><span class="ss-ic ss-ic-au">👥</span><h4>Doelgroepen</h4>`
      + `<span class="ss-hint">Stel per flight een doelgroep in (geslacht + leeftijd)</span></div><div class="ss-body">`
      + `<div class="ss-toggle"><label for="audEnable">Doelgroepen op flight-niveau`
      + `<span class="ss-hint-sm">Zet aan om per flight een doelgroep (man/vrouw/beide + leeftijdsrange) te kiezen. Je ziet dit terug in Inzichten.</span></label>`
      + `<div class="tg-sw${audOn ? ' on' : ''}" id="audEnable" role="switch" aria-checked="${audOn}" tabindex="0"></div></div>`
      + `</div></section>`;

    // -- Notificaties --
    const notifyOn = !!(s.settings && s.settings.notifyActuals);
    h += `<section class="ss-card"><div class="ss-head"><span class="ss-ic ss-ic-fe">🔔</span><h4>Notificaties</h4></div><div class="ss-body">`
      + `<div class="ss-toggle"><label for="sjNotifyAct">Meld onafgewerkte flights bij openen`
      + `<span class="ss-hint-sm">Toont bij het laden een waarschuwing als flights nog niet geactualiseerd zijn.</span>`
      + `</label>`
      + `<div class="tg-sw${notifyOn ? ' on' : ''}" id="sjNotifyAct" role="switch" aria-checked="${notifyOn}" tabindex="0"></div>`
      + `</div></div></section>`;

    // -- Communicatie naar klant (incl./excl. CTC + BTW) --
    h += renderCommSection();

    return h;
  }

  /** Communicatie-instellingen: bepaalt of de handling fee IN de budgetten zit
   *  (CTC, fee eraf) of er bovenop komt (media-budget, fee erbij), plus optioneel
   *  BTW. Verschilt per klant en bepaalt hoe het budget over alle campagnes en
   *  flights wordt weergegeven. */
  function renderCommSection() {
    const comm = (FS.state.settings && FS.state.settings.comm) || {};
    const bd = FS.calc.budgetBreakdown();
    const btwVal = Number.isFinite(comm.btwPct) ? comm.btwPct : 21;
    const isExcl = bd.mode === 'excl';
    const feeStatus = bd.feeStatus === 'actual' ? 'actual'
      : bd.feeStatus === 'forecast' ? 'prognose: actual + planned' : 'planned prognose';
    return `<section class="ss-card"><div class="ss-head"><span class="ss-ic ss-ic-cm">🧾</span><h4>Communicatie naar klant</h4>`
      + `<span class="ss-hint">Bepaalt of de handling fee in of bovenop het budget valt</span></div><div class="ss-body">`
      + `<label class="ss-check"><input type="checkbox" class="ss-cb" id="cmInclCtc"${comm.inclCtc ? ' checked' : ''}>`
      + `<span class="ss-check-tx">Incl. CTC-budget <em>(budget is cost-to-client — handling fee wordt eraf gehaald)</em></span></label>`
      + `<label class="ss-check"><input type="checkbox" class="ss-cb" id="cmExclCtc"${comm.exclCtc ? ' checked' : ''}>`
      + `<span class="ss-check-tx">Excl. CTC-budget <em>(budget is netto media — handling fee komt erbovenop)</em></span></label>`
      + `<div class="ss-check"><label class="ss-check-main"><input type="checkbox" class="ss-cb" id="cmInclBtw"${comm.inclBtw ? ' checked' : ''}>`
      + `<span class="ss-check-tx">Incl. BTW</span></label>`
      + `<span class="ss-check-pct"><input type="number" id="cmBtwPct" value="${a(btwVal)}" min="0" max="100" step="any"><span class="fi-suf">%</span></span></div>`
      + `<div class="ss-comm-prev">`
      + `<div class="ss-comm-line"><span>Netto media</span><strong>${esc(fC(bd.media))}</strong></div>`
      + `<div class="ss-comm-line"><span>${isExcl ? '➕' : '➖'} Handling fee${bd.feeTiersEnabled ? ` <em>(${esc(feeStatus)})</em>` : ''}</span><strong>${esc(fC(bd.fee))}</strong></div>`
      + `<div class="ss-comm-line ss-comm-tot"><span>Totaal CTC${bd.btwIncluded ? ` (incl. ${esc(bd.btwPct)}% BTW)` : ''}</span><strong>${esc(fC(bd.btwIncluded ? bd.ctcInclBtw : bd.ctc))}</strong></div>`
      + `</div>`
      + `</div></section>`;
  }

  function journalRow(journalKey, index, mod, step) {
    return `<div class="j-row">`
      + `<span class="j-sign ${mod.a >= 0 ? 'j-pos' : 'j-neg'}">${mod.a >= 0 ? '+' : '−'}</span>`
      + `<span class="cur-wrap cur-j" style="width:100%;display:inline-block;flex:0 0 auto"><span class="cur-sym">€</span><input type="number" class="j-amt sjm-a" data-j="${a(journalKey)}" data-i="${index}" value="${mod.a}" step="${step}"></span>`
      + `<input type="text" class="j-nt sjm-n" data-j="${a(journalKey)}" data-i="${index}" value="${a(mod.n || '')}" placeholder="Notitie">`
      + `<button class="j-del sjm-d" data-j="${a(journalKey)}" data-i="${index}" title="Verwijderen">✕</button></div>`;
  }

  /* ------- Add new flight / tactic helpers ------- */
  function addFlight(ci) {
    FS.state.campaigns[ci].segs.push({
      n: '', sd: today(), ed: today(), b: 0, cb: 0, tc: 0, ub: 0, col: '', st: 'concept', nt: '', tac: [], funnels: [],
      finance: { poNumbers: [], entries: [] },
    });
    showCampModal(ci);
  }

  function addTactic(ci, fi) {
    const f = FS.state.campaigns[ci].segs[fi];
    f.tac.push({ n: '', sd: f.sd, ed: f.ed, b: 0, ch: {}, col: '', nt: '', met: {}, funnel: '', bp: {} });
    showFlightModal(ci, fi);
  }

  /* ------- Actualisatie / lock ------- */
  function actualizeFlight(ci, fi, attemptedTotal) {
    const camp = FS.state.campaigns[ci];
    const f = camp.segs[fi];
    if (!f) return;
    const planned = FS.calc.flightBudget(f);
    const preset = attemptedTotal != null ? attemptedTotal : f.actualBudget != null ? f.actualBudget : planned;
    const previewDistribution = FS.calc.planFlightActualDistribution(f, preset);
    const explicitCount = previewDistribution.rows.filter((row) => row.explicit).length;
    const autoCount = previewDistribution.rows.filter((row) => row.automatic).length;
    showConfirm(
      `<div style="text-align:left">`
      + `<strong>📋 Flight actual maken</strong>`
      + `<div style="font-size:11px;color:var(--text-2);margin-top:4px;line-height:1.5">Vul het werkelijk bestede budget in. Het planned budget `
      + `(<strong>${esc(fC(planned))}</strong>) blijft bewaard zodat je altijd kunt terugkijken. `
      + `De flight wordt automatisch op <strong>Afgerond</strong> gezet.</div>`
      + `<div class="act-dist-note"><strong>${explicitCount}</strong> tactic-actual${explicitCount === 1 ? '' : 's'} handmatig ingevuld. `
      + (autoCount
        ? `Het restant wordt bij bevestigen naar rato over <strong>${autoCount}</strong> tactic${autoCount === 1 ? '' : 's'} verdeeld.`
        : `Een eventueel restant blijft niet-toegewezen media.`)
      + `</div>`
      + `<div style="margin-top:12px"><label style="font-size:10px;font-weight:700;color:var(--heading);display:block;margin-bottom:4px">💵 Werkelijk besteed budget</label>`
      + `<span class="cur-wrap" style="width:100%;display:inline-block"><span class="cur-sym">€</span>`
      + `<input id="cfmActAmt" type="number" value="${preset}" step="100" style="width:100%"></span></div></div>`,
      (ok) => {
        if (!ok) return;
        const inp = document.getElementById('cfmActAmt');
        const val = inp ? Math.max(0, parseFloat(inp.value) || 0) : planned;
        const distribution = FS.calc.applyFlightActualDistribution(f, val);
        if (!distribution.ok) {
          if (FS.toast) FS.toast.show(distribution.error, 'error', 5500);
          setTimeout(() => actualizeFlight(ci, fi, val), 0);
          return;
        }
        const now = new Date();
        f.actualized = true;
        f.actualBudget = val;
        f.plannedBudget = planned; // snapshot ter referentie
        if (f.st !== 'afgerond') f._prevSt = f.st;
        f.st = 'afgerond';
        f.actualizedAt = `${String(now.getDate()).padStart(2, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${now.getFullYear()}`;
        // Als alle flights van de campagne geactualiseerd zijn → campagne vergrendelen
        const allDone = (camp.segs || []).length > 0
          && camp.segs.every((fl) => fl.actualized);
        if (allDone && !camp.locked) {
          camp.locked = true;
          if (FS.toast) FS.toast.show(`Campagne "${camp.label}" is vergrendeld na actualisatie.`, 'success', 4500);
        } else if (FS.toast) {
          FS.toast.show(`Flight op Afgerond gezet en geactualiseerd.`, 'success');
        }
        if (FS.io) FS.io.autoSave();
        showFlightModal(ci, fi);
      },
      '📋',
    );
    // Focus + selecteer het invoerveld zodra het dialoog open is.
    setTimeout(() => {
      const inp = document.getElementById('cfmActAmt');
      if (inp) { inp.focus(); inp.select(); }
    }, 50);
  }

  function reopenFlight(ci, fi) {
    const camp = FS.state.campaigns[ci];
    const f = camp.segs[fi];
    if (!f) return;
    showConfirm(
      `Weet je zeker dat je deze flight wilt heropenen?<br><span style="font-size:11px;color:#6B7280">De campagne wordt automatisch ontgrendeld en het planned budget wordt weer leidend.</span>`,
      (ok) => {
        if (!ok) return;
        delete f.actualized;
        delete f.actualizedAt;
        delete f.actualBudget;
        delete f.plannedBudget;
        if (f._prevSt) { f.st = f._prevSt; delete f._prevSt; }
        if (camp.locked) camp.locked = false;
        if (FS.io) FS.io.autoSave();
        showFlightModal(ci, fi);
      },
      '↩',
    );
  }

  function unlockCampaign(ci, redirect) {
    const camp = FS.state.campaigns[ci];
    if (!camp) return;
    showConfirm(
      `Campagne <strong>${esc(camp.label)}</strong> ontgrendelen?<br><span style="font-size:11px;color:#6B7280">Je kunt daarna weer wijzigingen maken aan flights en tactics.</span>`,
      (ok) => {
        if (!ok) return;
        camp.locked = false;
        if (FS.io) FS.io.autoSave();
        if (FS.toast) FS.toast.show('Campagne ontgrendeld.', 'info');
        if (redirect === 'flight' && FS.state.selectedFlight !== null) {
          showFlightModal(ci, FS.state.selectedFlight);
        } else if (redirect === 'tactic' && FS.state.selectedTactic !== null) {
          showTacticModal(ci, FS.state.selectedFlight, FS.state.selectedTactic);
        } else {
          showCampModal(ci);
        }
      },
      '🔓',
    );
  }

  /** Toon (indien notificaties aanstaan) een popup met flights die wachten op actualisatie. */
  function notifyPendingActuals() {
    if (!FS.state.settings || !FS.state.settings.notifyActuals) return;
    const list = FS.calc.listNeedActuals();
    if (!list.length) return;
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
    const items = list.slice(0, 8).map((x) => {
      const fname = (x.flight && x.flight.n) || `Flight ${x.fi + 1}`;
      const cname = (x.camp && x.camp.label) || 'Campagne';
      const end = (x.flight && x.flight.ed) || '';
      return `<li style="margin:4px 0"><strong>${esc(cname)}</strong> &mdash; ${esc(fname)}`
        + (end ? ` <span style="color:#6B7280;font-size:11px">(eindigde ${esc(end)})</span>` : '')
        + `</li>`;
    }).join('');
    const more = list.length > 8 ? `<div style="margin-top:6px;color:#6B7280;font-size:11px">+${list.length - 8} meer</div>` : '';
    const html = `<div style="text-align:left">`
      + `<div style="font-weight:700;margin-bottom:8px">${list.length} flight${list.length === 1 ? '' : 's'} wacht${list.length === 1 ? '' : 'en'} op actualisatie</div>`
      + `<ul style="margin:0;padding-left:18px;max-height:240px;overflow-y:auto">${items}</ul>${more}`
      + `<div style="margin-top:10px;color:#6B7280;font-size:11px">Klik <em>Open</em> om de eerste te actualiseren.</div>`
      + `</div>`;
    // Pas knop-labels aan voor deze popup
    const yesBtn = document.getElementById('cfmYes');
    const noBtn = document.getElementById('cfmNo');
    const prevYes = yesBtn ? yesBtn.textContent : '';
    const prevNo = noBtn ? noBtn.textContent : '';
    if (yesBtn) yesBtn.textContent = 'Open';
    if (noBtn) noBtn.textContent = 'Sluiten';
    showConfirm(html, (ok) => {
      if (yesBtn) yesBtn.textContent = prevYes;
      if (noBtn) noBtn.textContent = prevNo;
      if (ok && list[0]) {
        showFlightModal(list[0].ci, list[0].fi);
      }
    }, '🔔');
  }

  FS.modals = {
    showConfirm, answerConfirm, openModal, closeModal, openSett, closeSett,
    checkCampBudget, clampFlightTactics, showCampModal, showFlightModal, showTacticModal,
    renderSettings, addFlight, addTactic, clampFunnelHierarchy,
    actualizeFlight, reopenFlight, unlockCampaign, notifyPendingActuals,
    setSettingsTab, toggleFeeTierChannels, forgetFeeTierChannels,
  };
})(window.FS = window.FS || {});
