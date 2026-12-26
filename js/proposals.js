import { balanceDueDate, quoteTotals } from './commercial-calculations.js';
// ============================================================
// proposals.js — Proposal Management v2
// ============================================================

import { supabase, dbInsert, dbUpdate, dbDelete, logActivity } from './supabase.js';
import { getProfile, isAdmin } from './auth.js';

const GROUP_TYPES = ['Video', 'Audio', 'Lighting', 'Structure', 'Labor', 'Logistics', 'Other'];

const STATUS_LABELS = {
  draft:'Draft', sent:'Sent to Client', changes_requested:'Changes Requested',
  approved:'Approved', invoice:'Invoice', deposit_pending:'Deposit Pending',
  paid:'Paid', cancelled:'Cancelled',
};

const STATUS_COLORS = {
  draft:'tag-gray', sent:'tag-blue', changes_requested:'tag-yellow',
  approved:'tag-green', invoice:'tag-blue', deposit_pending:'tag-yellow',
  paid:'tag-green', cancelled:'tag-red',
};

const CONTRACTING_STAGES = [
  { key:'proposal',         label:'Proposal Sent',       icon:'📄' },
  { key:'verbal',           label:'Verbal Confirmed',     icon:'🤝' },
  { key:'coi_pending',      label:'Awaiting COI',         icon:'📋' },
  { key:'contract_sent',    label:'Contract Sent',        icon:'✉'  },
  { key:'contract_signed',  label:'Contract Signed',      icon:'✍'  },
  { key:'deposit_pending',  label:'Deposit Pending',      icon:'💰' },
  { key:'deposit_received', label:'Deposit covered',     icon:'✅' },
  { key:'active',           label:'Project Active',       icon:'🚀' },
];

// ============================================================
// MAIN RENDER
// ============================================================

export async function render(container) {
  container.innerHTML = `<div class="loading-state"><div class="spinner"></div><div>Loading proposals...</div></div>`;
  const proposals = await _fetchProposals();
  _renderList(container, proposals);

  const leadDataRaw = sessionStorage.getItem('proposal_from_lead');
  const clientId    = sessionStorage.getItem('proposal_client_id');
  sessionStorage.removeItem('proposal_from_lead');
  sessionStorage.removeItem('proposal_client_id');

  if (leadDataRaw) {
    try { const d = JSON.parse(leadDataRaw); if(d.actor_id===getProfile().id){_prefillFromLead(d); await openWizard();} }
    catch(e) { console.error(e); }
  } else if (clientId) {
    _wizardAnswers = { contact_id: clientId };
    openWizard();
  }
}

function _renderList(container, proposals) {
  const active   = proposals.filter(p => !p.archived_at && !['paid','cancelled'].includes(p.status));
  const archived = proposals.filter(p =>  p.archived_at || ['paid','cancelled'].includes(p.status));
  const needsAction = proposals.filter(p =>
    ['verbal','coi_pending','contract_sent','deposit_pending'].includes(p.contracting_stage));

  container.innerHTML = `
    <div class="section-header">
      <div>
        <div class="section-title">Proposals</div>
        <div class="section-sub">${active.length} active · ${archived.length} archived${needsAction.length?` · <span style="color:#d97706;font-weight:600">⚠ ${needsAction.length} need action</span>`:''} · Converted proposals live in Projects</div>
      </div>
      <button class="btn-add" onclick="window.Proposals.openWizard()">+ New Proposal</button>
    </div>

    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:20px">
      ${Object.entries(STATUS_LABELS).map(([key,label]) => {
        const count = proposals.filter(p => p.status === key).length;
        return count ? `<div style="background:#fff;border:1.5px solid var(--color-border-light);border-radius:8px;padding:7px 12px;box-shadow:var(--shadow-sm);display:flex;align-items:center;gap:7px">
          <span class="tag ${STATUS_COLORS[key]}" style="margin:0;font-size:10px">${label}</span>
          <span style="font-family:'Barlow',sans-serif;font-size:15px;font-weight:700;color:var(--color-accent)">${count}</span>
        </div>` : '';
      }).join('')}
    </div>

    ${!proposals.length ? `<div class="empty-state"><div class="empty-icon">📄</div><div class="empty-title">No proposals yet</div></div>` : ''}
    ${active.length ? `<div style="font-family:'Barlow',sans-serif;font-size:13px;font-weight:700;color:var(--color-muted);text-transform:uppercase;letter-spacing:1px;margin-bottom:10px">Active</div><div class="card-grid" style="margin-bottom:24px">${active.map(p => _proposalCard(p)).join('')}</div>` : ''}
    ${archived.length ? `<div style="font-family:'Barlow',sans-serif;font-size:13px;font-weight:700;color:var(--color-muted);text-transform:uppercase;letter-spacing:1px;margin-bottom:10px">Archived</div><div class="card-grid">${archived.map(p => _proposalCard(p)).join('')}</div>` : ''}

    ${wizardMarkup()}`;
}

function wizardMarkup() {
  return `    <div class="sheet-overlay" id="prop-wizard-overlay">
      <div class="sheet" style="max-width:760px">
        <div class="sheet-header">
          <div class="sheet-title">New Proposal</div>
          <button class="modal-close" onclick="window.Proposals.closeWizard()">✕</button>
        </div>
        <div class="wizard-progress" id="prop-wiz-prog"></div>
        <div id="prop-wiz-body"></div>
        <div class="wizard-nav" id="prop-wiz-nav"></div>
      </div>
    </div>`;
}

function _proposalCard(p) {
  const stage = CONTRACTING_STAGES.find(s => s.key === p.contracting_stage);
  const needsAction = ['verbal','coi_pending','contract_sent','deposit_pending'].includes(p.contracting_stage);
  const contact = p.contacts;
  return `<div class="pcard" style="border-color:${needsAction?'#fbbf24':'var(--color-border-light)'}">
    <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:8px">
      <span class="tag ${STATUS_COLORS[p.status]||'tag-gray'}">${STATUS_LABELS[p.status]||p.status}</span>
      ${stage&&stage.key!=='proposal'?`<span style="font-size:10px;background:#f0fdf4;color:#166534;padding:2px 7px;border-radius:4px;font-weight:600">${stage.icon} ${p.final_payment_paid_at && stage.key==='deposit_received'?'Paid in full':stage.label}</span>`:''}
    </div>
    <div style="font-family:'Barlow',sans-serif;font-size:16px;font-weight:700;margin-bottom:4px">${escH(p.title)}</div>
    <div class="text-small text-muted" style="line-height:1.7">
      ${contact?.company_name?`👥 ${escH(contact.company_name)}<br>`:''}
      ${new Date(p.created_at).toLocaleDateString()}
      ${p.total?`<br><strong style="font-size:14px;color:var(--color-accent)">$${Number(p.total).toLocaleString('en-US',{minimumFractionDigits:2})}</strong>`:''}
    </div>
    ${needsAction?`<div class="alert alert-warn" style="margin-top:8px;padding:6px 10px;font-size:11px">⚠ Action needed: ${stage?.label}</div>`:''}
    <div style="display:flex;gap:6px;margin-top:12px;padding-top:11px;border-top:1px solid var(--color-border-light);flex-wrap:wrap">
      <button class="btn btn-primary" style="font-size:12px;padding:6px 13px" onclick="window.Proposals.openProposal('${p.id}')">Open</button>
      <button class="btn btn-blue" style="font-size:12px;padding:6px 13px" onclick="window.Proposals.exportPDF('${p.id}')">⬇ PDF</button>
      <button class="btn btn-danger" style="font-size:12px;padding:6px 13px" onclick="window.Proposals.deleteProposal('${p.id}')">Archive</button>
    </div>
  </div>`;
}

// ============================================================
// DATA
// ============================================================

async function _fetchProposals() {
  const { data, error } = await supabase.from('proposals')
    .select('*,contacts(company_name),profiles!proposals_owner_id_fkey(first_name,last_name)')
    .is('project_id', null)  // proposals with a project_id live in Projects now
    .order('created_at', { ascending: false });
  if (error) { console.error('[Proposals]', error); return []; }
  return data || [];
}

async function _fetchProposal(id) {
  const { data, error } = await supabase.from('proposals')
    .select('*,contacts(*)')
    .eq('id', id).single();
  if (error) { console.error('[Proposals] fetch error:', error); return null; }
  return data;
}

async function _fetchInventory() {
  const { data } = await supabase.from('inventory_items').select('*').order('category').order('name');
  return data || [];
}

async function _fetchPackages() {
  const { data } = await supabase.from('equipment_packages').select('*').order('name');
  return data || [];
}

async function _fetchContacts() {
  const { data } = await supabase.from('contacts').select('id,company_name,contact_name,email').order('company_name');
  return data || [];
}

async function _fetchPayments(proposalId) {
  const { data,error } = await supabase.from('proposal_payments').select('*').eq('proposal_id', proposalId).order('created_at');
  return error || !Array.isArray(data) ? null : data;
}

// ============================================================
// WIZARD
// ============================================================

const WIZARD_STEPS = [
  { id:'contact',   q:'Who is this proposal for?',             type:'contact'   },
  { id:'title',     q:'Give this proposal a title.',           type:'text',     ph:'e.g. Main Stage LED Wall — ACME Conference 2025' },
  { id:'jobsite',   q:'What is the jobsite?',                  type:'jobsite'   },
  { id:'schedule',  q:'What are the event dates and times?',   type:'schedule'  },
  { id:'scope',     q:'What is the scope of work?',            type:'scope'     },
  { id:'lineitems', q:'Build your proposal line items.',       type:'lineitems' },
  { id:'labor',     q:'What labor positions are needed?',      type:'labor'     },
  { id:'terms',     q:'Set payment terms.',                    type:'terms'     },
];

let _wizStep = 0;
let _proposalSaveState = 'idle';
let _wizardAnswers = {};
let _wizardDrafts = {};
let _commercialPolicy=null;
let _wizContacts = [];
let _wizInventory = [];
let _wizPackages = [];
let _wizGroups = [];
let _wizLaborPositions = [];

function missingAnswers(p) {
 const q=p.qualification||{};
 return [
  [p.scope_notes?.trim?.(),'included scope'],
  [q.document?.full_terms_confirmed && Object.keys(documentFields).every(k=>q.document[k]),'full terms and document details'],
  [p.wall_specs?.length && p.wall_specs.every(w=>w.kind==='trailer'?w.qty>0 && w.configuration_ref?.trim():Object.keys(wallFields).every(k=>k==='configuration_ref'?w[k]?.trim?.():w[k]>0)),'verified wall configuration'],
  [q.screen_request?.trim?.(),'screen request'],[q.support_details?.trim?.(),'support'],
  [Number.isFinite(q.bottom_height_ft)&&q.bottom_height_ft>=0,'bottom height'],
  [q.power_plan?.trim?.(),'power'],[['operator','signal_only'].includes(q.content_mode),'content'],
  [q.timing?.trim?.(),'schedule'],[p.terms_notes?.trim?.(),'terms'],[Number(p.total)>0,'price']
 ].filter(([ok])=>!ok).map(([,name])=>name);
}

async function copyToDraft(id) {
 return _detailAction(id,async()=>{
  const editing=_currentProposal?.id===id && _currentProposal.status==='draft' && !_currentProposal.sent_at;
  const {data:p,error}=editing ? {data:await _fetchProposal(id)} : await supabase.rpc('create_proposal_revision',{p_id:id});
  if(error||!p?.id||p.archived_at||(editing?p.id!==id:p.revision_parent_id!==id))throw Error('Revision not confirmed');
  if(p.status!=='draft'){await openProposal(p.id);return;}
  _wizardDrafts={};
  _wizardAnswers=JSON.parse(JSON.stringify({...p,_draft_id:p.id,contact_id:p.contact_id||'',_lead_id:p.lead_id||'',_groups:p.proposal_groups||[],_labor:p.labor_positions||[]}));
  await openWizard();
 });
}
async function openWizard() {
  if (_proposalSaveState === 'saving') return;
  try {
    if(!_commercialPolicy){const response=await fetch('./config/commercial-policy-v1.json');if(!response.ok)throw Error('Unavailable');_commercialPolicy=await response.json();}
    if(!_commercialPolicy.version || typeof _commercialPolicy.proposalTerms!=='string')throw Error('Invalid policy');
    const {data:settings,error}=await supabase.from('settings').select('default_deposit_pct,default_tax_rate').eq('id',1).maybeSingle();
    if(error)throw Error('Settings unavailable');
    if(!_wizardAnswers._draft_id && _wizardAnswers.terms_notes===undefined){
      const {data:terms,error:termsError}=await supabase.rpc('get_approved_proposal_terms');
      if(termsError||!terms?.text||!terms.terms_snapshot_id)throw Error('Approved agreement unavailable');
      const {text,...snapshot}=terms;
      _wizardAnswers.terms_notes=text;
      _wizardAnswers.deposit_pct=_commercialPolicy.depositPercent;
      _wizardAnswers.qualification={..._wizardAnswers.qualification,document:{
        ...snapshot,terms_version:snapshot.terms_snapshot_id,terms_source:'approved-terms:'+snapshot.terms_snapshot_id
      }};
    }
    if(_wizardAnswers.deposit_pct===undefined && settings?.default_deposit_pct!=null)_wizardAnswers.deposit_pct=Number(settings.default_deposit_pct);
    if(_wizardAnswers.tax_rate===undefined && settings?.default_tax_rate!=null)_wizardAnswers.tax_rate=Number(settings.default_tax_rate);
  }catch{showToast('Proposal payment terms could not be loaded. No draft has been saved.','error');return;}
  document.querySelector('#prop-wizard-overlay .sheet-title').textContent=_wizardAnswers._draft_id?'Edit draft':'New proposal';
  _proposalSaveState = 'idle';
  _wizStep = 0;
  if (!Object.keys(_wizardAnswers).length) _wizardAnswers = {};
  if(_wizardAnswers.terms_notes===undefined)_wizardAnswers.terms_notes=_commercialPolicy.proposalTerms;
  if(_wizardAnswers.deposit_pct===undefined)_wizardAnswers.deposit_pct=_commercialPolicy.depositPercent;
  _wizGroups = _wizardAnswers._groups || [];
  _wizLaborPositions = _wizardAnswers._labor || [];
  [_wizContacts, _wizInventory, _wizPackages] = await Promise.all([
    _fetchContacts(), _fetchInventory(), _fetchPackages(),
  ]);
  _renderWizStep();
  document.getElementById('prop-wizard-overlay').classList.add('open');
}

function closeWizard() {
  if (_proposalSaveState === 'saving') return;
  document.getElementById('prop-wizard-overlay').classList.remove('open');
  _wizardAnswers={}; _wizardDrafts={};
}

function _prefillFromLead(data) {
  _wizardDrafts={};
  _wizardAnswers = {
    contact_id: data.client_id || '',
    title: data.title || '',
    _autoEquipmentTitle: data.autoEquipmentTitle ? data.title : null,
    jobsite_city: data.jobsite_city || '',
    jobsite_state: data.jobsite_state || '',
    jobsite_address: data.jobsite_address || '',
    schedule: data.schedule || {},
    wall_specs: data.wall_specs || [],
    qualification: data.wall_specs?.length===1 ? {screen_request:`${data.wall_specs[0].width} × ${data.wall_specs[0].height} ft`} : {},
    environment: data.environment || 'indoor',
    support_method: data.support_method || '',
    rigging_responsibility: data.rigging_responsibility || '',
    additional_services: data.additional_services || [],
    scope_notes: data.scope_notes || '',
    _lead_id: data.lead_id || '',
  };
  _wizGroups = [];
  _wizLaborPositions = [];
}

const documentFields={issue_date:'Issue date',content_deadline:'Content deadline',client_power:'Client power responsibilities',client_access:'Site access arrangements',terms_version:'Terms version',terms_source:'Internal source of terms'};
function _renderWizStep() {
  const st = WIZARD_STEPS[_wizStep], total = WIZARD_STEPS.length;
  document.getElementById('prop-wiz-prog').innerHTML =
    WIZARD_STEPS.map((_,i) => `<div class="wizard-dot ${i<_wizStep?'done':i===_wizStep?'active':''}"></div>`).join('');

  let inp = '';

  if (st.type === 'text') {
    inp = `<input class="form-input" id="wi" placeholder="${st.ph||''}" value="${escH(_wizardAnswers[st.id]||'')}" style="margin-top:10px;width:100%">`;

  } else if (st.type === 'contact') {
    const sel = _wizardAnswers.contact_id || '';
    const selContact = _wizContacts.find(c => c.id === sel);
    inp = `<div style="margin-top:10px">
      <div style="position:relative;margin-bottom:10px">
        <input class="form-input" id="contact-search" placeholder="Search contacts..."
          value="${selContact ? escH(selContact.company_name) : ''}"
          oninput="window.Proposals._filterContacts(this.value)">
      </div>
      <div id="contact-results" style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto">
        ${_wizContacts.map(c => `<button class="option-btn ${sel===c.id?'selected':''}" data-contact-id="${c.id}"
          onclick="window.Proposals._selContact(this)" style="text-align:left;padding:10px 14px">
          <strong>${escH(c.company_name)}</strong>
          <div class="option-sub">${escH(c.contact_name||'')}${c.email?` · ${escH(c.email)}`:''}</div>
        </button>`).join('')}
      </div>
      <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--color-border-light)">
        <button class="option-btn ${sel==='new'?'selected':''}" data-contact-id="new"
          onclick="window.Proposals._selContact(this)" style="text-align:left;padding:10px 14px;width:100%">
          <strong>+ Create New Contact</strong>
        </button>
      </div>
      ${sel==='new'?`<div style="margin-top:10px;padding:14px;background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px">
        <div class="form-grid form-grid-2" style="gap:10px">
          <div class="form-field"><label class="form-label">Company *</label><input class="form-input" id="nc-company" placeholder="Acme Events"></div>
          <div class="form-field"><label class="form-label">Contact Name</label><input class="form-input" id="nc-contact"></div>
          <div class="form-field"><label class="form-label">Email</label><input class="form-input" id="nc-email" type="email"></div>
          <div class="form-field"><label class="form-label">Phone</label><input class="form-input" id="nc-phone" type="tel"></div>
        </div>
      </div>`:''}
    </div>`;

  } else if (st.type === 'jobsite') {
    inp = `<div style="margin-top:10px;display:flex;flex-direction:column;gap:10px">
      <div class="form-field"><label class="form-label">Street Address</label><input class="form-input" id="js-addr" value="${escH(_wizardAnswers.jobsite_address||'')}"></div>
      <div class="form-grid form-grid-3" style="gap:10px">
        <div class="form-field"><label class="form-label">City</label><input class="form-input" id="js-city" value="${escH(_wizardAnswers.jobsite_city||'')}"></div>
        <div class="form-field"><label class="form-label">State</label><input class="form-input" id="js-state" value="${escH(_wizardAnswers.jobsite_state||'')}"></div>
        <div class="form-field"><label class="form-label">ZIP</label><input class="form-input" id="js-zip" value="${escH(_wizardAnswers.jobsite_zip||'')}"></div>
      </div>
      <div class="form-grid form-grid-2" style="gap:10px">
        <div class="form-field"><label class="form-label">Environment</label>
          <select class="form-select" id="js-env">
            <option value="indoor" ${(_wizardAnswers.environment||'indoor')==='indoor'?'selected':''}>Indoor</option>
            <option value="outdoor" ${_wizardAnswers.environment==='outdoor'?'selected':''}>Outdoor</option>
          </select></div>
        <div class="form-field"><label class="form-label">Distance from Warehouse (miles)</label>
          <input class="form-input" id="js-miles" type="number" min="0" value="${_wizardAnswers.distance_miles||''}"></div>
      </div>
    </div>`;

  } else if (st.type === 'schedule') {
    const s = _wizardAnswers.schedule || {};
    const li = s.loadIn||{}, lo = s.loadOut||{};
    const days = s.showDays||[{date:'',startTime:'',endTime:''}];
    inp = `<div style="margin-top:10px;display:flex;flex-direction:column;gap:12px">
      <div style="background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px;padding:14px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--color-muted);margin-bottom:8px">🚛 Load In</div>
        <div class="form-grid form-grid-2" style="gap:10px">
          <div class="form-field"><label class="form-label">Date</label><input class="form-input" id="s-lidate" type="date" value="${escH(li.date||'')}"></div>
          <div class="form-field"><label class="form-label">Time</label><input class="form-input" id="s-litime" type="time" value="${escH(li.time||'')}"></div>
        </div>
      </div>
      <div style="background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px;padding:14px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--color-muted);margin-bottom:8px">🎬 Show Days</div>
        <div id="wiz-show-days">${days.map((sd,i)=>_sdRow(sd,i)).join('')}</div>
        <button class="btn" style="margin-top:8px;font-size:12px" onclick="window.Proposals._addSD()">+ Add Show Day</button>
      </div>
      <div style="background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px;padding:14px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--color-muted);margin-bottom:8px">🚛 Load Out</div>
        <div class="form-grid form-grid-2" style="gap:10px">
          <div class="form-field"><label class="form-label">Date</label><input class="form-input" id="s-lodate" type="date" value="${escH(lo.date||'')}"></div>
          <div class="form-field"><label class="form-label">Time</label><input class="form-input" id="s-lotime" type="time" value="${escH(lo.time||'')}"></div>
        </div>
      </div>
    </div>`;

  } else if (st.type === 'scope') {
    const trailer=_wizardAnswers.wall_specs?.find(w=>w.kind==='trailer');
    inp = `<div style="margin-top:10px;display:flex;flex-direction:column;gap:12px">
      <div class="form-grid form-grid-2" style="gap:12px">
        <div class="form-field"><label class="form-label">Support Method</label>
          <select class="form-select" id="sc-support" onchange="window.Proposals._showEquipment()">
            ${['','Flown','Ground Stacked','Riser Stacked','Custom Rigging','LED Trailer'].map(m=>`<option value="${m}" ${_wizardAnswers.support_method===m?'selected':''}>${m||'— Select —'}</option>`).join('')}
          </select></div>
        <div class="form-field"><label class="form-label">Rigging Responsibility</label>
          <select class="form-select" id="sc-rigging">
            ${['','Visual Affect Supplies All Rigging','Client / Venue Responsible','Split — Discuss Per Item'].map(r=>`<option value="${r}" ${_wizardAnswers.rigging_responsibility===r?'selected':''}>${r||'— Select —'}</option>`).join('')}
          </select></div>
      </div>
      <fieldset id="trailer-options" style="min-width:0">
        <legend>LED trailer rental</legend>
        <p>${usd(_commercialPolicy.trailerBase)} per trailer includes ${_commercialPolicy.trailerIncludedTechHours} technician hours. Additional hours are ${usd(_commercialPolicy.trailerExtraTechHourly)} each.</p>
        <label>Trailers<input class="form-input" id="trailer-count" type="number" min="1" step="1" value="${escH(trailer?.qty??1)}"></label>
        <label>Technician hours per trailer<input class="form-input" id="trailer-hours" type="number" min="0" step="0.5" value="${escH(trailer?.tech_hours??_commercialPolicy.trailerIncludedTechHours)}"></label>
        <label>Verified trailer model or unit reference (internal)<input class="form-input" id="trailer-ref" value="${escH(trailer?.configuration_ref||'')}"></label>
        <p class="text-small">Enter screen size and access requirements below. Review rental and extra hours on the pricing step. Add a generator or graphics operator there if needed.</p>
      </fieldset>
      <div class="form-field" id="modular-options"><label class="form-label">Wall Specifications</label>
        <div id="wiz-walls">${(!trailer && _wizardAnswers.wall_specs?.length?_wizardAnswers.wall_specs:[{width:'',height:'',qty:1}]).map((w,i)=>_wallRow(w,i)).join('')}</div>
        <button class="btn" style="margin-top:8px;font-size:12px" onclick="window.Proposals._addWall()">+ Add Wall</button>
      </div>
      <div class="form-field"><label class="form-label">Scope Notes</label>
        <textarea class="form-input form-textarea" id="sc-notes" rows="4">${escH(_wizardAnswers.scope_notes||'')}</textarea></div>
      <fieldset style="margin-top:16px"><legend>Firm quote qualification (required before administrator approval)</legend>
        <label>Requested screen / audience and venue<input class="form-input" id="q-screen" value="${escH(_wizardAnswers.qualification?.screen_request||'')}"></label>
        <label>Existing rigging / ground support available<input class="form-input" id="q-support" value="${escH(_wizardAnswers.qualification?.support_details||'')}"></label>
        <label>Bottom of screen height (feet)<input class="form-input" type="number" min="0" step="any" id="q-bottom" value="${escH(_wizardAnswers.qualification?.bottom_height_ft??'')}"></label>
        <label>Available power / generator plan<input class="form-input" id="q-power" value="${escH(_wizardAnswers.qualification?.power_plan||'')}"></label>
        <label>Content operation<select class="form-select" id="q-content"><option value="">Select</option><option value="operator" ${_wizardAnswers.qualification?.content_mode==='operator'?'selected':''}>Our operator</option><option value="signal_only" ${_wizardAnswers.qualification?.content_mode==='signal_only'?'selected':''}>Client signal only</option></select></label>
        <label>Load-in window and show start/end<input class="form-input" id="q-timing" value="${escH(_wizardAnswers.qualification?.timing||'')}"></label>
      </fieldset>
    </div>`;

  } else if (st.type === 'lineitems') {
    inp = _lineItemsStep();

  } else if (st.type === 'labor') {
    inp = _laborStep();

  } else if (st.type === 'terms') {
    if(_commercialPolicy && !_wizardAnswers.final_payment_due_date)_wizardAnswers.final_payment_due_date=balanceDueDate(_wizardAnswers.schedule?.loadIn?.date,_commercialPolicy)||null;
    inp = `<div style="margin-top:10px;display:flex;flex-direction:column;gap:12px">
      <div class="form-grid form-grid-2" style="gap:12px">
        <div class="form-field"><label class="form-label">Tax Rate (%)</label>
          <input class="form-input" id="t-tax" type="number" step="0.01" value="${_wizardAnswers.tax_rate||0}" onchange="window.Proposals._updateTermsTotals()"></div>
        <div class="form-field"><label class="form-label">Deposit (%)</label>
          <input class="form-input" id="t-dep" type="number" step="5" value="${_wizardAnswers.deposit_pct??50}" onchange="window.Proposals._updateTermsTotals()"></div>
        <div class="form-field"><label class="form-label">Deposit Due</label>
          <input class="form-input" id="t-depdue" type="date" value="${_wizardAnswers.deposit_due_date||new Date().toISOString().split('T')[0]}"></div>
        <div class="form-field"><label class="form-label">Final Payment Due</label>
          <input class="form-input" id="t-findue" type="date" value="${_wizardAnswers.final_payment_due_date||''}"></div>
      </div>
      ${Object.entries(documentFields).map(([key,label])=>`<label class="form-label">${label}<input class="form-input" id="doc-${key}" ${key.startsWith('terms_')&&_wizardAnswers.qualification?.document?.terms_snapshot_id?'readonly':''} type="${['issue_date','content_deadline'].includes(key)?'date':'text'}" value="${escH(_wizardAnswers.qualification?.document?.[key]??(key==='issue_date'?new Date().toISOString().slice(0,10):''))}"></label>`).join('')}
      <div class="form-field"><label class="form-label">Full terms and conditions · valid for 30 days from issue</label>
        <textarea class="form-input form-textarea" id="t-notes" ${_wizardAnswers.qualification?.document?.terms_snapshot_id?'readonly':''} rows="4">${escH(_wizardAnswers.terms_notes||'')}</textarea></div>
      <p class="text-small">Quoted prices already include the 3% cash, check or ACH discount. Do not deduct it twice.</p>
      <label><input type="checkbox" id="doc-confirm"> I verified the full agreement text against its source. A payment summary alone is insufficient.</label>
      <fieldset style="min-width:0"><legend>Taxable lines</legend>
        <p class="text-small">Check each charge subject to tax. A checked discount reduces the taxable amount.</p>
        ${quoteEntries().map(({line},i)=>`<label style="display:flex;gap:8px;align-items:center;min-height:44px"><input type="checkbox" class="line-tax" ${line.taxable!==false?'checked':''} onchange="window.Proposals._setTaxable(${i},this.checked)"><span style="flex:1;overflow-wrap:anywhere">${escH(line.name||line.description||'Line '+(i+1))}</span>${displayLine(line)}</label>`).join('')}
      </fieldset>
      <div class="totals-box" id="wiz-totals">${_totalsHTML(_wizardAnswers.tax_rate||0, _wizardAnswers.deposit_pct??50)}</div>
    </div>`;
  }

  document.getElementById('prop-wiz-body').innerHTML = `
    <div style="display:flex;flex-direction:column;gap:14px">
      <div class="question-bubble">
        <div class="question-label">Step ${_wizStep+1} of ${total}</div>
        ${st.q}
      </div>
      <div>${inp}</div>
    </div>`;

  let nav = _wizStep > 0 ? `<button class="btn-wizard-back" onclick="window.Proposals._wBack()">← Back</button>` : '';
  nav += _wizStep < total-1
    ? `<button class="btn-wizard-next" onclick="window.Proposals._wNext()">Continue →</button>`
    : `<button class="btn-wizard-finish" onclick="window.Proposals._wFinish()">${_wizardAnswers._draft_id?'Save changes':'Save draft'}</button>`;
  document.getElementById('prop-wiz-nav').innerHTML = nav;
  setTimeout(() => document.getElementById('wi')?.focus(), 80);
  const draft=_wizardDrafts[_wizStep];
  if(draft)document.querySelectorAll('#prop-wiz-body input:not(.line-tax),#prop-wiz-body select,#prop-wiz-body textarea').forEach((el,i)=>{if(draft[i]){el.value=draft[i].value;el.checked=draft[i].checked;}});
  if(st.type==='scope')_showEquipment();
  if(draft && st.type==='terms')_updateTermsTotals();
}

function _showEquipment(){
  const trailer=_v('sc-support')==='LED Trailer';
  document.getElementById('trailer-options').hidden=!trailer;
  document.getElementById('modular-options').style.display=trailer?'none':'';
  document.getElementById('sc-rigging').disabled=trailer;
}
function collectEquipment(){
  const isTrailer=_wizardAnswers.support_method==='LED Trailer';
  const qty=Number(_v('trailer-count')),hours=Number(_v('trailer-hours'));
  if(isTrailer && (!Number.isSafeInteger(qty)||qty<1||!_v('trailer-hours')||!Number.isSafeInteger(hours*2)||hours<0)){
    showToast('Enter whole trailers and nonnegative hours in half-hour steps.','error');return false;
  }
  const extra=qty*Math.max(0,hours-_commercialPolicy.trailerIncludedTechHours);
  if(isTrailer && (!_v('trailer-ref') || !Number.isSafeInteger(extra*2))){
    showToast('Enter the verified trailer reference and check technician hours.','error');return false;
  }
  // Only adjust the untouched lead default. Preserve custom titles and saved drafts.
  if(_wizardAnswers._autoEquipmentTitle && _wizardAnswers.title===_wizardAnswers._autoEquipmentTitle){
    const title=_wizardAnswers.title.replace(/LED (Wall|Trailer) Proposal$/,isTrailer?'LED Trailer Proposal':'LED Wall Proposal');
    _wizardAnswers.title=title;
    _wizardAnswers._autoEquipmentTitle=title;
  }
  let group=_wizGroups.find(g=>g.trailer);
  if(isTrailer && !group){
    group={id:Date.now(),name:'LED trailer',type:'Video',trailer:true,items:[],packages:[]};
    _wizGroups.unshift(group);
  }
  if(group){
    // Retain manually edited rates and additional customer lines across Back and draft edits.
    const upsert=(code,name,count,price)=>{
      const existing=group.items.find(i=>i.trailer_charge===code);
      if(!isTrailer || !count)group.items=group.items.filter(i=>i.trailer_charge!==code);
      else if(existing)existing.qty=count;
      else group.items.push({name,qty:count,unit_price:price,trailer_charge:code});
    };
    upsert('rental','LED trailer rental',qty,_commercialPolicy.trailerBase);
    upsert('hours','Additional technician hours',extra,_commercialPolicy.trailerExtraTechHourly);
    if(!isTrailer && !group.items.length && !group.packages?.length)_wizGroups.splice(_wizGroups.indexOf(group),1);
  }
  if(isTrailer){
    _wizardAnswers.rigging_responsibility='';
    _wizardAnswers.wall_specs=[{kind:'trailer',product_name:'LED trailer',qty,tech_hours:hours,configuration_ref:_v('trailer-ref')}];
  }else _wizardAnswers.wall_specs=readWalls().filter(w=>w.width||w.height);
  return true;
}

function _sdRow(sd, i) {
  return `<div class="sd-row rg" style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:8px;align-items:end;margin-bottom:8px">
    <div><label class="form-label">Date</label><input class="form-input sd-date" type="date" value="${escH(sd.date||'')}"></div>
    <div><label class="form-label">Start</label><input class="form-input sd-start" type="time" value="${escH(sd.startTime||'')}"></div>
    <div><label class="form-label">End</label><input class="form-input sd-end" type="time" value="${escH(sd.endTime||'')}"></div>
    <div style="padding-top:18px"><button class="btn btn-danger" style="padding:7px 9px" onclick="window.Proposals._removeSD(${i})">✕</button></div>
  </div>`;
}

function previewWall(button) {
  const width=button.parentElement.querySelector('.wall-w').valueAsNumber;
  const height=button.parentElement.querySelector('.wall-h').valueAsNumber;
  if(!(width>0 && height>0))return showToast('Enter positive dimensions first.','error');
  window.open('ballpark.html?'+new URLSearchParams({width,height}),'_blank','noopener');
}

const wallFields={built_width_mm:'Built width (mm)',built_height_mm:'Built height (mm)',pixel_width:'Pixel width',pixel_height:'Pixel height',configuration_ref:'Verified configuration reference'};
function readWalls(){
 return Array.from(document.querySelectorAll('#wiz-walls > div'),el=>{
  const read=k=>el.querySelector('.wall-'+k)?.value.trim()||'';
  const wall={width:Number(read('w')),height:Number(read('h')),qty:Number(read('qty'))};
  for(const k of Object.keys(wallFields))wall[k]=k==='configuration_ref'?read(k):Number(read(k));
  return wall;
 });
}
function _wallRow(w, i) {
  return `<div class="rg" style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:8px;align-items:end;margin-bottom:8px">
    <div><label class="form-label">Width (ft)</label><input class="form-input wall-w" type="number" step="0.5" value="${escH(w.width||'')}"></div>
    <div><label class="form-label">Height (ft)</label><input class="form-input wall-h" type="number" step="0.5" value="${escH(w.height||'')}"></div>
    <div><label class="form-label">Qty</label><input class="form-input wall-qty" type="number" min="1" value="${escH(w.qty||1)}"></div>
    ${Object.entries(wallFields).map(([key,label])=>`<label class="form-label">${label}<input class="form-input wall-${key}" type="${key==='configuration_ref'?'text':'number'}" value="${escH(w[key])}"></label>`).join('')}
    <button class="btn" onclick="window.Proposals.previewWall(this)">Ballpark per screen ↗</button>
    ${i>0?`<div style="padding-top:18px"><button class="btn btn-danger" style="padding:7px 9px" onclick="window.Proposals._removeWall(${i})">✕</button></div>`:'<div></div>'}
  </div>`;
}

// ── LINE ITEMS ────────────────────────────────────────────────

function _lineItemsStep() {
  return `<div style="margin-top:10px">
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      <button class="btn btn-primary" onclick="window.Proposals._addGroup()">+ Add Group</button>
      <button class="btn" onclick="window.Proposals._openPackageLibrary()">📦 Package Library</button>
      <button class="btn" onclick="window.Proposals._openInventorySearch()">🔍 Search Inventory</button>
    </div>
    <div id="wiz-groups">${!_wizGroups.length
      ? `<div style="text-align:center;padding:30px;color:var(--color-muted);font-size:13px;background:#f9fafb;border:1.5px dashed var(--color-border-light);border-radius:8px">Click <strong>+ Add Group</strong> to start building your proposal.</div>`
      : _wizGroups.map((g,gi)=>_groupBlock(g,gi)).join('')}</div>
    <div class="modal-overlay" id="inv-search-modal">
      <div class="modal" style="max-width:600px">
        <div class="modal-header"><div class="modal-title">Add from Inventory</div>
          <button class="modal-close" onclick="document.getElementById('inv-search-modal').classList.remove('open')">✕</button></div>
        <div class="form-field" style="margin-bottom:10px">
          <input class="form-input" id="inv-search-input" placeholder="Search inventory..." oninput="window.Proposals._filterInvSearch(this.value)"></div>
        <div style="font-size:12px;color:var(--color-muted);margin-bottom:8px">Add to group:
          <select class="form-select" id="inv-target-group" style="font-size:12px;padding:4px 8px;max-width:200px">
            ${_wizGroups.map((g,i)=>`<option value="${i}">${escH(g.name)}</option>`).join('')}
          </select></div>
        <div id="inv-search-results" style="max-height:300px;overflow-y:auto;display:flex;flex-direction:column;gap:6px">
          ${_wizInventory.map(item=>`<div class="inv-search-item" data-name="${escH(item.name.toLowerCase())}"
            style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px">
            <div><div class="inv-name" style="font-weight:600;font-size:13px">${escH(item.name)}</div>
            <div class="text-small text-muted">${escH(item.category||'')} · ${item.rate_project?'$'+item.rate_project+'/project':item.rate_day?'$'+item.rate_day+'/day':'No price'}</div></div>
            <button class="btn btn-primary" style="font-size:11px;padding:5px 10px"
              data-inv-id="${item.id}" data-inv-price="${item.rate_project||item.rate_day||0}"
              onclick="window.Proposals._addInvItem(this.dataset.invId,this.closest('.inv-search-item').querySelector('.inv-name').textContent,parseFloat(this.dataset.invPrice)||0)">+ Add</button>
          </div>`).join('')}
        </div>
      </div>
    </div>
    <div class="modal-overlay" id="pkg-library-modal">
      <div class="modal" style="max-width:520px">
        <div class="modal-header"><div class="modal-title">Package Library</div>
          <button class="modal-close" onclick="document.getElementById('pkg-library-modal').classList.remove('open')">✕</button></div>
        ${!_wizPackages.length
          ? `<div class="empty-state" style="padding:30px"><div class="empty-title">No saved packages yet</div></div>`
          : `<div style="display:flex;flex-direction:column;gap:8px">${_wizPackages.map(pkg=>`
              <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px">
                <div><div style="font-weight:600;font-size:13px">${escH(pkg.name)}</div>
                <div class="text-small text-muted">${escH(pkg.group_type||'')} · ${(pkg.items||[]).length} items</div></div>
                <button class="btn btn-primary" style="font-size:11px;padding:5px 10px"
                  onclick="window.Proposals._addPackageToProposal('${pkg.id}')">Add</button>
              </div>`).join('')}</div>`}
      </div>
    </div>
  </div>`;
}

function _groupBlock(group, gi) {
  const sub = _groupSubtotal(group);
  return `<div style="background:#fff;border:1.5px solid var(--color-border-light);border-radius:10px;margin-bottom:12px;overflow:hidden">
    <div style="background:#f9fafb;padding:12px 14px;display:flex;flex-wrap:wrap;align-items:center;gap:10px;border-bottom:1px solid var(--color-border-light)">
      <select class="form-select" style="font-size:12px;padding:5px 8px;max-width:120px" onchange="window.Proposals._updateGroupType(${gi},this.value)">
        ${GROUP_TYPES.map(t=>`<option value="${t}" ${group.type===t?'selected':''}>${t}</option>`).join('')}
      </select>
      <input class="form-input" style="font-size:13px;font-weight:600;flex:1" value="${escH(group.name)}" onchange="window.Proposals._updateGroupName(${gi},this.value)">
      <button class="btn" style="font-size:11px;padding:4px 9px" onclick="window.Proposals._addPackageToGroup(${gi})">+ Package</button>
      <button class="btn" style="font-size:11px;padding:4px 9px" onclick="window.Proposals._addLineToGroup(${gi})">+ Item</button>
      <button class="btn btn-danger" style="font-size:11px;padding:4px 9px" ${group.trailer && group.items?.some(it=>it.trailer_charge)?'disabled title="Change trailer settings in the scope step"':''} onclick="window.Proposals._removeGroup(${gi})">✕</button>
    </div>
    <div style="padding:10px 14px">
      ${!(group.packages?.length||group.items?.length)?`<div style="text-align:center;padding:12px;color:var(--color-muted);font-size:12px">Use <strong>+ Package</strong> or <strong>+ Item</strong> to add content.</div>`:''}
      ${(group.packages||[]).map((pkg,pi)=>`
        <div style="background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px;margin-bottom:8px;overflow:hidden">
          <div style="padding:8px 12px;display:flex;align-items:center;gap:8px;background:#f1f5f9;border-bottom:1px solid var(--color-border-light)">
            <span>📦</span>
            <input class="form-input" style="font-size:12px;font-weight:600;flex:1;padding:4px 8px" value="${escH(pkg.name)}" onchange="window.Proposals._updatePkgName(${gi},${pi},this.value)">
            <button class="btn" style="font-size:11px;padding:3px 8px" onclick="window.Proposals._addLineToPkg(${gi},${pi})">+ Item</button>
            <button class="btn" style="font-size:11px;padding:3px 8px" onclick="window.Proposals._savePkgAsTemplate(${gi},${pi})">💾</button>
            <button class="btn btn-danger" style="font-size:11px;padding:3px 8px" onclick="window.Proposals._removePkg(${gi},${pi})">✕</button>
          </div>
          ${(pkg.items||[]).map((item,ii)=>`<div class="rg" style="display:grid;grid-template-columns:1fr 60px 70px 70px 80px auto;gap:6px;align-items:center;padding:5px 12px;border-bottom:1px solid #f3f4f6">
            <input class="form-input" style="padding:3px 6px;font-size:12px" value="${escH(item.name||'')}" onchange="window.Proposals._updatePkgItem(${gi},${pi},${ii},'name',this.value)">
            <input class="form-input" style="padding:3px 6px;font-size:12px;text-align:center" type="number" min="1" value="${item.qty??1}" onchange="window.Proposals._updatePkgItem(${gi},${pi},${ii},'qty',this.value)">
            <input class="form-input" style="padding:3px 6px;font-size:12px" value="${escH(item.unit||'ea')}" onchange="window.Proposals._updatePkgItem(${gi},${pi},${ii},'unit',this.value)">
            <input class="form-input" style="padding:3px 6px;font-size:12px;text-align:right" type="number" step="0.01" value="${item.unit_price||0}" onchange="window.Proposals._updatePkgItem(${gi},${pi},${ii},'unit_price',this.value)">
            <div style="font-size:12px;font-weight:600;text-align:right">${displayLine(item)}</div>
            <button class="btn btn-danger" style="padding:2px 6px;font-size:11px" onclick="window.Proposals._removePkgItem(${gi},${pi},${ii})">✕</button>
          </div>`).join('')}
        </div>`).join('')}
      ${(group.items||[]).map((item,ii)=>`<div class="rg" style="display:grid;grid-template-columns:1fr 60px 70px 70px 80px auto;gap:6px;align-items:center;padding:5px 0;border-bottom:1px solid #f3f4f6">
        <input class="form-input" style="padding:3px 6px;font-size:12px" value="${escH(item.name||'')}" onchange="window.Proposals._updateGroupItem(${gi},${ii},'name',this.value)">
        <input class="form-input" style="padding:3px 6px;font-size:12px;text-align:center" type="number" min="1" ${item.trailer_charge?'readonly title="Change quantity in the scope step"':''} value="${item.qty??1}" onchange="window.Proposals._updateGroupItem(${gi},${ii},'qty',this.value)">
        <input class="form-input" style="padding:3px 6px;font-size:12px" value="${escH(item.unit||'ea')}" onchange="window.Proposals._updateGroupItem(${gi},${ii},'unit',this.value)">
        <input class="form-input" style="padding:3px 6px;font-size:12px;text-align:right" type="number" step="0.01" value="${item.unit_price||0}" onchange="window.Proposals._updateGroupItem(${gi},${ii},'unit_price',this.value)">
        <div style="font-size:12px;font-weight:600;text-align:right">${displayLine(item)}</div>
        <button class="btn btn-danger" style="padding:2px 6px;font-size:11px" ${item.trailer_charge?'disabled title="Change trailer settings in the scope step"':''} onclick="window.Proposals._removeGroupItem(${gi},${ii})">✕</button>
      </div>`).join('')}
    </div>
    <div style="padding:8px 14px;background:#f9fafb;border-top:1px solid var(--color-border-light);display:flex;justify-content:flex-end">
      <span style="font-size:12px;color:var(--color-muted)">Group subtotal: </span>
      <span style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;color:var(--color-accent);margin-left:8px">$${sub.toLocaleString('en-US',{minimumFractionDigits:2})}</span>
    </div>
  </div>`;
}

// ── LABOR STEP ────────────────────────────────────────────────

function _laborStep() {
  return `<div style="margin-top:10px">
    <div style="margin-bottom:14px"><button class="btn btn-primary" onclick="window.Proposals._addLaborPosition()">+ Add Position</button></div>
    <div id="wiz-labor">${!_wizLaborPositions.length
      ? `<div style="text-align:center;padding:30px;color:var(--color-muted);font-size:13px;background:#f9fafb;border:1.5px dashed var(--color-border-light);border-radius:8px">Add crew positions needed for this job.</div>`
      : _wizLaborPositions.map((pos,i)=>_laborRow(pos,i)).join('')}</div>
  </div>`;
}

function _laborRow(pos, i) {
  return `<div style="background:#fff;border:1.5px solid var(--color-border-light);border-radius:8px;padding:12px;margin-bottom:8px">
    <div class="rg" style="display:grid;grid-template-columns:1fr 90px 70px 70px auto;gap:10px;align-items:end">
      <div class="form-field"><label class="form-label">Role / Position</label>
        <input class="form-input" value="${escH(pos.role||'')}" placeholder="Lead LED Tech, A2, Driver"
          onchange="window.Proposals._updateLabor(${i},'role',this.value)"></div>
      <div class="form-field"><label class="form-label">$/hr</label>
        <input class="form-input" type="number" step="0.01" value="${pos.rate||0}" onchange="window.Proposals._updateLabor(${i},'rate',this.value)"></div>
      <div class="form-field"><label class="form-label">Hours</label>
        <input class="form-input" type="number" step="0.5" value="${pos.hours||0}" onchange="window.Proposals._updateLabor(${i},'hours',this.value)"></div>
      <div class="form-field"><label class="form-label">Qty</label>
        <input class="form-input" type="number" min="1" value="${pos.qty??1}" onchange="window.Proposals._updateLabor(${i},'qty',this.value)"></div>
      <div style="padding-top:18px"><button class="btn btn-danger" style="padding:7px 10px" onclick="window.Proposals._removeLabor(${i})">✕</button></div>
    </div>
    <div style="margin-top:8px;display:flex;align-items:center;justify-content:space-between">
      <input class="form-input" style="flex:1;font-size:12px;padding:5px 9px;margin-right:12px" value="${escH(pos.notes||'')}"
        placeholder="Notes..." onchange="window.Proposals._updateLabor(${i},'notes',this.value)">
      <div style="font-family:'Barlow',sans-serif;font-size:15px;font-weight:700;color:var(--color-accent);white-space:nowrap">
        $${((pos.rate||0)*(pos.hours||0)*(pos.qty??1)).toLocaleString('en-US',{minimumFractionDigits:2})}
      </div>
    </div>
  </div>`;
}

// ── GROUP/PACKAGE MUTATIONS ───────────────────────────────────

function _addGroup() { _wizGroups.push({id:Date.now(),name:'Video',type:'Video',packages:[],items:[]}); _refreshGroupsUI(); }
function _removeGroup(gi) { _wizGroups.splice(gi,1); _refreshGroupsUI(); }
function _updateGroupName(gi,name) { _wizGroups[gi].name=name; }
function _updateGroupType(gi,type) { _wizGroups[gi].type=type; }
function _addPackageToGroup(gi) { if(!_wizGroups[gi].packages)_wizGroups[gi].packages=[]; _wizGroups[gi].packages.push({id:Date.now(),name:'New Package',items:[]}); _refreshGroupsUI(); }
function _removePkg(gi,pi) { _wizGroups[gi].packages.splice(pi,1); _refreshGroupsUI(); }
function _updatePkgName(gi,pi,name) { _wizGroups[gi].packages[pi].name=name; }
function _addLineToPkg(gi,pi) { _wizGroups[gi].packages[pi].items.push({name:'',qty:1,unit:'ea',unit_price:0}); _refreshGroupsUI(); }
function _removePkgItem(gi,pi,ii) { _wizGroups[gi].packages[pi].items.splice(ii,1); _refreshGroupsUI(); }
function _updatePkgItem(gi,pi,ii,field,val) { const item=_wizGroups[gi]?.packages?.[pi]?.items?.[ii]; if(!item)return; item[field]=['qty','unit_price'].includes(field)?parseFloat(val)||0:val; _refreshGroupsUI(); }
function _addLineToGroup(gi) { if(!_wizGroups[gi].items)_wizGroups[gi].items=[]; _wizGroups[gi].items.push({name:'',qty:1,unit:'ea',unit_price:0}); _refreshGroupsUI(); }
function _removeGroupItem(gi,ii) { _wizGroups[gi].items.splice(ii,1); _refreshGroupsUI(); }
function _updateGroupItem(gi,ii,field,val) { const item=_wizGroups[gi]?.items?.[ii]; if(!item)return; item[field]=['qty','unit_price'].includes(field)?parseFloat(val)||0:val; _refreshGroupsUI(); }

function _refreshGroupsUI() {
  const el=document.getElementById('wiz-groups'); if(!el)return;
  el.innerHTML=!_wizGroups.length
    ?`<div style="text-align:center;padding:30px;color:var(--color-muted);font-size:13px;background:#f9fafb;border:1.5px dashed var(--color-border-light);border-radius:8px">Click <strong>+ Add Group</strong> to start.</div>`
    :_wizGroups.map((g,gi)=>_groupBlock(g,gi)).join('');
}

function _groupSubtotal(group) {
  const lines=[...(group.items||[]),...(group.packages||[]).flatMap(pkg=>pkg.items||[])];
  try{return quoteTotals(lines,0,0).subtotal;}catch{return NaN;}
}

function _openInventorySearch() { document.getElementById('inv-search-modal').classList.add('open'); }
function _openPackageLibrary() { document.getElementById('pkg-library-modal').classList.add('open'); }

function _filterContacts(q) {
  const query=q.toLowerCase();
  document.querySelectorAll('#contact-results .option-btn').forEach(btn=>{
    btn.style.display=!query||btn.textContent.toLowerCase().includes(query)?'':'none';
  });
}

function _filterInvSearch(q) {
  const query=q.toLowerCase();
  document.querySelectorAll('.inv-search-item').forEach(el=>{
    el.style.display=!query||el.dataset.name.includes(query)?'':'none';
  });
}

function _selContact(btn) {
  btn.closest('div').querySelectorAll('.option-btn').forEach(b=>b.classList.remove('selected'));
  btn.classList.add('selected');
  _wizardAnswers.contact_id=btn.dataset.contactId;
  if(btn.dataset.contactId==='new')_renderWizStep();
}

async function _addPackageToProposal(pkgId) {
  const pkg=_wizPackages.find(p=>p.id===pkgId); if(!pkg)return;
  _wizGroups.push({id:Date.now(),name:pkg.name,type:pkg.group_type||'Video',packages:[{id:Date.now(),name:pkg.name,items:[...(pkg.items||[])]}],items:[]});
  document.getElementById('pkg-library-modal').classList.remove('open');
  _refreshGroupsUI();
  showToast(`Package "${pkg.name}" added!`,'success');
}

function _addInvItem(invId,name,price) {
  const gi=parseInt(document.getElementById('inv-target-group')?.value);
  const idx=isNaN(gi)?0:gi;
  if(!_wizGroups[idx])return;
  if(!_wizGroups[idx].items)_wizGroups[idx].items=[];
  _wizGroups[idx].items.push({name,qty:1,unit:'ea',unit_price:price,inventory_id:invId});
  document.getElementById('inv-search-modal').classList.remove('open');
  _refreshGroupsUI();
  showToast(`"${name}" added!`,'success');
}

async function _savePkgAsTemplate(gi,pi) {
  const pkg=_wizGroups[gi]?.packages?.[pi]; if(!pkg)return;
  const name=prompt('Save as template with name:',pkg.name); if(!name)return;
  await dbInsert('equipment_packages',{name,group_type:_wizGroups[gi].type||'Video',items:pkg.items,created_by:getProfile().id});
  showToast('Package saved!','success');
  _wizPackages=await _fetchPackages();
}

// ── LABOR MUTATIONS ───────────────────────────────────────────

function _addLaborPosition() { _wizLaborPositions.push({role:'',rate:0,hours:8,qty:1,notes:''}); _refreshLaborUI(); }
function _removeLabor(i) { _wizLaborPositions.splice(i,1); _refreshLaborUI(); }
function _updateLabor(i,field,val) { if(!_wizLaborPositions[i])return; _wizLaborPositions[i][field]=['rate','hours','qty'].includes(field)?parseFloat(val)||0:val; _refreshLaborUI(); }
function _refreshLaborUI() { const el=document.getElementById('wiz-labor'); if(!el)return; el.innerHTML=!_wizLaborPositions.length?`<div style="text-align:center;padding:30px;color:var(--color-muted);font-size:13px;background:#f9fafb;border:1.5px dashed var(--color-border-light);border-radius:8px">Add crew positions.</div>`:_wizLaborPositions.map((pos,i)=>_laborRow(pos,i)).join(''); }

// ── SCHEDULE / WALL HELPERS ───────────────────────────────────

function _addSD() { const rows=document.querySelectorAll('.sd-row'); const days=[...rows].map(r=>({date:r.querySelector('.sd-date')?.value||'',startTime:r.querySelector('.sd-start')?.value||'',endTime:r.querySelector('.sd-end')?.value||''})); days.push({date:'',startTime:'',endTime:''}); document.getElementById('wiz-show-days').innerHTML=days.map((sd,i)=>_sdRow(sd,i)).join(''); }
function _removeSD(i) { const rows=document.querySelectorAll('.sd-row'); let days=[...rows].map(r=>({date:r.querySelector('.sd-date')?.value||'',startTime:r.querySelector('.sd-start')?.value||'',endTime:r.querySelector('.sd-end')?.value||''})); if(days.length<=1)return; days.splice(i,1); document.getElementById('wiz-show-days').innerHTML=days.map((sd,idx)=>_sdRow(sd,idx)).join(''); }
function _addWall(i) { const walls=readWalls(); walls.push({qty:1}); document.getElementById('wiz-walls').innerHTML=walls.map(_wallRow).join(''); }
function _removeWall(i) { const walls=readWalls(); if(walls.length<=1)return; walls.splice(i,1); document.getElementById('wiz-walls').innerHTML=walls.map(_wallRow).join(''); }

// ── TOTALS ────────────────────────────────────────────────────

function _calcSubtotal() {
  let t=_wizGroups.reduce((a,g)=>a+_groupSubtotal(g),0);
  t+=_wizLaborPositions.reduce((a,p)=>a+(p.rate||0)*(p.hours||0)*(p.qty??1),0);
  return t;
}

function displayLine(item){
  try{return usd(quoteTotals([item],0,0).subtotal);}catch{return 'Invalid amount';}
}
function quoteEntries(){
  const rows=[];
  for(const group of _wizGroups){
    for(const pkg of group.packages||[])for(const item of pkg.items||[])rows.push({source:item,line:{...item,group:group.name,package:pkg.name}});
    for(const item of group.items||[])rows.push({source:item,line:{...item,group:group.name}});
  }
  for(const pos of _wizLaborPositions)rows.push({source:pos,line:{name:pos.role,qty:pos.hours*(pos.qty??1),unit:'hr',unit_price:pos.rate,group:'Labor',taxable:pos.taxable!==false,is_labor_position:true,labor_qty:pos.qty,labor_hours:pos.hours,labor_notes:pos.notes}});
  return rows;
}
function _setTaxable(index,checked){
  quoteEntries()[index].source.taxable=checked;
  _updateTermsTotals();
}
const usd=value=>Number(value).toLocaleString('en-US',{style:'currency',currency:'USD'});
function _totalsHTML(taxRate,depositPct) {
  try{
    const amounts=quoteTotals(quoteEntries().map(entry=>entry.line),taxRate,depositPct);
    return [['Subtotal',amounts.subtotal],['Taxable amount',amounts.taxable],['Tax ('+taxRate+'%)',amounts.taxAmount],['TOTAL',amounts.total],['Deposit ('+depositPct+'%)',amounts.depositAmount]]
      .map(([label,n])=>`<div class="total-row ${label==='TOTAL'?'grand':''}"><span>${label}</span><span>${usd(n)}</span></div>`).join('');
  }catch(e){return `<div role="alert">${escH(e.message)}</div>`;}
}
function _updateTermsTotals() {
  const tax=parseFloat(document.getElementById('t-tax')?.value)||0;
  const dep=Number(_v('t-dep') || '50');
  const el=document.getElementById('wiz-totals');
  if(el)el.innerHTML=_totalsHTML(tax,dep);
}

// ── WIZARD NAV ────────────────────────────────────────────────

function _collectCurrentStep() {
  const st=WIZARD_STEPS[_wizStep];
  if(st.type==='text'){const v=document.getElementById('wi')?.value.trim();if(!v){showToast('Please fill in this field.','error');return false;}_wizardAnswers[st.id]=v;}
  else if(st.type==='contact'){if(!_wizardAnswers.contact_id){showToast('Please select a contact.','error');return false;}if(_wizardAnswers.contact_id==='new'){const company=document.getElementById('nc-company')?.value.trim();if(!company){showToast('Company name required.','error');return false;}_wizardAnswers._newContact={company_name:company,contact_name:document.getElementById('nc-contact')?.value.trim()||'',email:document.getElementById('nc-email')?.value.trim()||'',phone:document.getElementById('nc-phone')?.value.trim()||''};}}
  else if(st.type==='jobsite'){_wizardAnswers.jobsite_address=_v('js-addr');_wizardAnswers.jobsite_city=_v('js-city');_wizardAnswers.jobsite_state=_v('js-state');_wizardAnswers.jobsite_zip=_v('js-zip');_wizardAnswers.environment=document.getElementById('js-env')?.value||'indoor';_wizardAnswers.distance_miles=parseFloat(_v('js-miles'))||null;}
  else if(st.type==='schedule'){const rows=document.querySelectorAll('.sd-row');const showDays=[...rows].map(r=>({date:r.querySelector('.sd-date')?.value||'',startTime:r.querySelector('.sd-start')?.value||'',endTime:r.querySelector('.sd-end')?.value||''}));_wizardAnswers.schedule={loadIn:{date:_v('s-lidate'),time:_v('s-litime')},showDays,loadOut:{date:_v('s-lodate'),time:_v('s-lotime')}};}
  else if(st.type==='scope'){const bottom=_v('q-bottom');_wizardAnswers.qualification={document:_wizardAnswers.qualification?.document,screen_request:_v('q-screen'),support_details:_v('q-support'),bottom_height_ft:bottom!==''&&Number.isFinite(Number(bottom))?Number(bottom):null,power_plan:_v('q-power'),content_mode:_v('q-content'),timing:_v('q-timing')};_wizardAnswers.support_method=document.getElementById('sc-support')?.value||'';_wizardAnswers.rigging_responsibility=document.getElementById('sc-rigging')?.value||'';_wizardAnswers.scope_notes=_v('sc-notes');return collectEquipment();}
  else if(st.type==='lineitems'){_wizardAnswers._groups=_wizGroups;}
  else if(st.type==='labor'){_wizardAnswers._labor=_wizLaborPositions;}
  else if(st.type==='terms'){
    const tax=Number(_v('t-tax') || '0'), deposit=Number(_v('t-dep') || '50');
    if (!Number.isFinite(tax) || tax<0 || tax>100 || !Number.isFinite(deposit) || deposit<0 || deposit>100) {
      showToast('Enter a valid tax rate and a deposit percentage from 0 to 100.', 'error'); return false;
    }
    const doc=Object.fromEntries(Object.keys(documentFields).map(key=>[key,_v('doc-'+key)]));
    const saved=_wizardAnswers.qualification?.document;
    if(saved?.terms_snapshot_id){
      if(doc.terms_version!==saved.terms_snapshot_id || doc.terms_source!=='approved-terms:'+saved.terms_snapshot_id ||
         document.getElementById('t-notes').value!==_wizardAnswers.terms_notes){
        showToast('Approved terms are fixed. Restore the original agreement before continuing.','error');return false;
      }
      for(const key of ['terms_snapshot_id','terms_sha256','terms_approved_on','terms_source_modified_at'])doc[key]=saved[key];
    }
    const issued=Date.parse(doc.issue_date);
    doc.valid_until=Number.isFinite(issued)?new Date(issued+30*86400000).toISOString().slice(0,10):'';
    doc.validity_days=30;doc.document_policy_version='outline-2026-10-30-v1';
    doc.full_terms_confirmed=document.getElementById('doc-confirm')?.checked===true;
    _wizardAnswers.qualification={..._wizardAnswers.qualification,document:doc};
    _wizardAnswers.tax_rate=tax;_wizardAnswers.deposit_pct=deposit;_wizardAnswers.deposit_due_date=_v('t-depdue')||null;_wizardAnswers.final_payment_due_date=_v('t-findue')||null;if(!doc.terms_snapshot_id)_wizardAnswers.terms_notes=_v('t-notes');}
  return true;
}

function _wNext() { if(_proposalSaveState!=='idle')return; if(_collectCurrentStep()){delete _wizardDrafts[_wizStep];_wizStep++;_renderWizStep();} }
function _wBack() { if(_proposalSaveState!=='idle')return; if(_wizStep>0){_wizardDrafts[_wizStep]=Array.from(document.querySelectorAll('#prop-wiz-body input:not(.line-tax),#prop-wiz-body select,#prop-wiz-body textarea'),el=>({value:el.value,checked:el.checked}));_wizStep--;_renderWizStep();} }

async function _wFinish() {
  if(_proposalSaveState!=='idle' || !_collectCurrentStep())return;
  const items=_wizGroups.flatMap(g=>[...(g.items||[]),...(g.packages||[]).flatMap(p=>p.items||[])]);
  const validNumber=n=>typeof n==='number' && Number.isFinite(n);
  const lineItems=quoteEntries().map(entry=>entry.line);
  let totals;
  try{totals=quoteTotals(lineItems,_wizardAnswers.tax_rate??0,_wizardAnswers.deposit_pct??50);}
  catch(e){showToast(e.message,'error');return;}
  const {subtotal,taxAmount,total,depositAmount}=totals;
  if(subtotal<0){showToast('Discounts cannot exceed the quote subtotal.','error');return;}
  if (items.some(i=>!validNumber(i.qty??1) || (i.qty??1)<0 || !validNumber(i.unit_price??0)) ||
      _wizLaborPositions.some(p=>!validNumber(p.qty??1) || (p.qty??1)<0 || !validNumber(p.hours??0) || (p.hours??0)<0 || !validNumber(p.rate??0)) ||
      ![subtotal,taxAmount,total,depositAmount].every(Number.isFinite)) {
    showToast('Check line quantities, prices and labor values before saving.', 'error'); return;
  }
  _proposalSaveState='saving';
  let contactSaved=false;
  try {
    let contactId=_wizardAnswers.contact_id;
    // Validate the generated quantities too: hours*crew can overflow even when
    // a zero rate keeps the subtotal finite. JSON would otherwise turn it null.
    if(lineItems.some(item=>!validNumber(item.qty??1) || !validNumber(item.unit_price??0))) {
      _proposalSaveState='idle';
      showToast('Generated line quantities or prices are outside the supported numeric range.', 'error');
      return;
    }
    const proposalData={
      title:_wizardAnswers.title||'Untitled Proposal',
      contact_id:contactId||null,
      owner_id:_wizardAnswers._draft_id?_wizardAnswers.owner_id:getProfile().id,status:'draft',
      lead_id:_wizardAnswers._lead_id||null,qualification:_wizardAnswers.qualification||{},
      proposal_groups:_wizGroups,line_items:lineItems,
      labor_positions:_wizLaborPositions,
      tax_rate:_wizardAnswers.tax_rate||0,tax_amount:taxAmount,
      subtotal,total,deposit_pct:_wizardAnswers.deposit_pct??50,
      deposit_amount:depositAmount,
      deposit_due_date:_wizardAnswers.deposit_due_date||null,
      final_payment_due_date:_wizardAnswers.final_payment_due_date||null,
      jobsite_address:[_wizardAnswers.jobsite_address,_wizardAnswers.jobsite_city,_wizardAnswers.jobsite_state,_wizardAnswers.jobsite_zip].filter(Boolean).join(', '),
      distance_miles:_wizardAnswers.distance_miles||null,
      environment:_wizardAnswers.environment||'indoor',
      support_method:_wizardAnswers.support_method||'',
      rigging_responsibility:_wizardAnswers.rigging_responsibility||'',
      wall_specs:_wizardAnswers.wall_specs||[],
      schedule:_wizardAnswers.schedule||{},
      scope_notes:_wizardAnswers.scope_notes||'',
      terms_notes:_wizardAnswers.terms_notes||'',
      contracting_stage:'proposal',
    };
    const saveData=JSON.parse(JSON.stringify(proposalData));
    if(contactId==='new'&&_wizardAnswers._newContact){
      const{data:nc,error:contactError}=await supabase.from('contacts').insert({..._wizardAnswers._newContact,types:['client'],created_by:getProfile().id}).select().single();
      if(contactError || !nc?.id)throw new Error('Unconfirmed contact save');
      contactId=nc.id;contactSaved=true;
    }
    saveData.contact_id=contactId||null;
    const editing=_wizardAnswers._draft_id;
    const mutation=editing ? supabase.from('proposals').update(saveData).eq('id',editing)
      .eq('status','draft').eq('quote_revision',_wizardAnswers.quote_revision) : supabase.from('proposals').insert(saveData);
    const {data:proposal,error}=await mutation.select().single();
    if(editing && proposal?.id!==editing)throw Error('Draft changed');
    if(error || !proposal?.id)throw new Error('Unconfirmed proposal save');
    _proposalSaveState='finished';
    _wizardAnswers={};_wizardDrafts={};_wizGroups=[];_wizLaborPositions=[];
    try { await logActivity('proposal',proposal.id,editing?'updated':'created',{title:proposal.title}); }
    catch { showToast('Proposal saved, but activity logging could not be confirmed.', 'error'); }
    closeWizard();
    showToast(editing?'Draft updated.':'Proposal created!','success');
    try { await openProposal(proposal.id); }
    catch { showToast('Could not open the saved proposal. Refresh the proposal list.', 'error'); }
  } catch {
    _proposalSaveState='uncertain';
    showToast(contactSaved
      ? 'Contact saved, but proposal save was not confirmed. Close this wizard and check Proposals before starting again.'
      : 'Save was not confirmed. Close this wizard and check Contacts and Proposals before starting again.', 'error');
  } finally {
    if(_proposalSaveState==='saving')_proposalSaveState='idle';
  }
}

// ============================================================
// PROPOSAL DETAIL
// ============================================================

let _currentProposal=null;

async function openProposal(id) {
  const mc=document.getElementById('main-content');
  mc.innerHTML=`<div class="loading-state"><div class="spinner"></div><div>Loading...</div></div>`;
  document.querySelectorAll('.sb-item').forEach(i=>i.classList.remove('active'));
  if (!id) { mc.innerHTML=`<div class="empty-state"><div class="empty-title">Invalid proposal ID</div></div>`; return; }
  const proposal=await _fetchProposal(id);
  if(!proposal){
    // Try navigating to proposals list and let user find it
    console.error('[Proposals] Could not load proposal', id);
    window.navigateTo('proposals');
    return;
  }
  _currentProposal=proposal;
  _renderProposalDetail(mc);
}

function _renderProposalDetail(mc) {
  const p=_currentProposal;
  const contact=p.contacts;
  const stage=CONTRACTING_STAGES.find(s=>s.key===p.contracting_stage);
  mc.innerHTML=`
    <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:16px;flex-wrap:wrap;gap:10px">
      <div>
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px;flex-wrap:wrap">
          <button class="btn" onclick="window.navigateTo('proposals')" style="font-size:12px;padding:5px 11px">← Proposals</button>
          <span class="tag ${STATUS_COLORS[p.status]||'tag-gray'}">${STATUS_LABELS[p.status]||p.status}</span>
          ${stage?`<span style="font-size:11px;background:#f0fdf4;color:#166534;padding:3px 8px;border-radius:4px;font-weight:600">${stage.icon} ${p.final_payment_paid_at && stage.key==='deposit_received'?'Paid in full':stage.label}</span>`:''}
        </div>
        <div style="font-family:'Barlow',sans-serif;font-size:24px;font-weight:800">${escH(p.title)}</div>
        <div class="text-small text-muted" style="margin-top:3px">
          ${contact?.company_name?`👥 ${escH(contact.company_name)} · `:''}${new Date(p.created_at).toLocaleDateString()}
          ${p.jobsite_address?` · 📍 ${escH(p.jobsite_address)}`:''}
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <select class="form-select" style="font-size:12px;padding:6px 10px" onchange="window.Proposals.updateStatus('${p.id}',this.value)">
          ${Object.entries(STATUS_LABELS).filter(([k])=>k===p.status || ['invoice','deposit_pending'].includes(k) && p.client_signature && !p.paid_at || k==='cancelled' && !p.client_signature).map(([k,v])=>`<option value="${k}" ${p.status===k?'selected':''}>${v}</option>`).join('')}
        </select>
        ${!p.client_signature && !p.archived_at ? `<button class="btn" onclick="window.Proposals.copyToDraft('${p.id}')">${p.status==='draft'?'Edit draft':'Revise quote'}</button>`:''}
        ${isAdmin() && !p.archived_at && !p.superseded_by ? `<button class="btn" onclick="window.Proposals.copyApprovalLink('${p.id}')">${p.internal_approved_at?'🔗 Client link':'Approve & copy client link'}</button>`:''}
        <button class="btn btn-blue" onclick="window.Proposals.exportPDF('${p.id}')">⬇ PDF</button>
        ${!p.client_signature?'':!p.project_id && p.deposit_amount>0 && !p.deposit_paid_at ? '<span>Deposit required before project creation</span>' :!p.project_id
          ?`<button class="btn btn-primary" onclick="window.Proposals.convertToProject('${p.id}')">→ Create Project</button>`
          :`<button class="btn btn-blue" onclick="window.navigateTo('projects');setTimeout(()=>window.Projects?.openProject?.('${p.project_id}'),300)">View Project →</button>`}
      </div>
    </div>

    ${wizardMarkup()}
    ${isAdmin() && p.internal_approved_at && !p.client_signature && !p.archived_at && !p.superseded_by ? `
    <form id="signed-document" class="card" style="padding:16px;margin-bottom:16px" onsubmit="event.preventDefault();window.Proposals.recordSignature(this)">
      <h3>Record signed agreement · Revision ${p.quote_revision}</h3>
      <p>Use the signed document received from the client.</p>
      <label>Signer name<input name="signer" class="form-input" minlength="2" maxlength="200" required></label>
      <label>Date signed<input name="signed" class="form-input" type="date" required></label>
      <label>Signed document reference<input name="reference" class="form-input" maxlength="500" required></label>
      <button class="btn btn-primary" type="submit">Record signature</button>
    </form>`:''}
    ${p.status==='draft' ? `<div class="card" style="padding:14px;margin-bottom:12px">Draft · Revision ${p.quote_revision} · ${missingAnswers(p).length?'Complete before approval — '+missingAnswers(p).join(', '):'Qualification complete'}</div>`:''}
    <!-- Contracting stages -->
    <div class="card" style="margin-bottom:16px;padding:16px">
      <div style="font-family:'Barlow',sans-serif;font-size:13px;font-weight:700;margin-bottom:12px">Contracting Progress</div>
      <div style="display:flex;gap:4px;flex-wrap:wrap">
        ${CONTRACTING_STAGES.map((s,i)=>{
          const idx=CONTRACTING_STAGES.findIndex(x=>x.key===p.contracting_stage);
          const current=i===idx;
          return `<button ${['deposit_received','active'].includes(s.key)||p.deposit_paid_at||p.project_id?'disabled':''} onclick="window.Proposals.setContractingStage('${p.id}','${s.key}')"
            style="padding:6px 10px;border-radius:6px;border:1.5px solid ${current?'#2563eb':'var(--color-border-light)'};background:${current?'#dbeafe':'#f9fafb'};cursor:pointer;font-size:11px;font-weight:${current?'700':'500'};color:${current?'#1d4ed8':'var(--color-muted)'}">
            ${s.icon} ${s.key==='deposit_received' && p.final_payment_paid_at?'Paid in full':s.label}
          </button>`;
        }).join('')}
      </div>
    </div>

    <!-- Summary cards -->
    <div class="summary-grid" style="margin-bottom:20px">
      <div class="summary-card"><div class="summary-card-label">Total</div><div class="summary-card-value">$${Number(p.total||0).toLocaleString('en-US',{minimumFractionDigits:2})}</div></div>
      ${p.final_payment_paid_at?`<div class="summary-card"><div class="summary-card-label">Total paid</div><div class="summary-card-value">${usd(p.total)}</div><div class="summary-card-sub">✓ Paid in full</div></div>
      <div class="summary-card"><div class="summary-card-label">Balance due</div><div class="summary-card-value">$0.00</div></div>`:`<div class="summary-card"><div class="summary-card-label">Deposit requirement (${p.deposit_pct??50}%)</div>
        <div class="summary-card-value">$${Number(p.deposit_amount||0).toLocaleString('en-US',{minimumFractionDigits:2})}</div>
        <div class="summary-card-sub">${p.deposit_due_date?`Due ${fmtDate(p.deposit_due_date)}`:'Due immediately'}${p.deposit_paid_at?' · Covered':''}</div></div>
      <div class="summary-card"><div class="summary-card-label">Scheduled balance</div>
        <div class="summary-card-value">$${Number((p.total||0)-(p.deposit_amount||0)).toLocaleString('en-US',{minimumFractionDigits:2})}</div>
        <div class="summary-card-sub">${p.final_payment_due_date?`Due ${fmtDate(p.final_payment_due_date)}`:'10 days before load-in'}</div></div>
      `}<div class="summary-card"><div class="summary-card-label">Environment</div><div class="summary-card-value" style="font-size:15px">${escH(p.environment||'Indoor')}</div><div class="summary-card-sub">${escH(p.support_method||'')}</div></div>
    </div>

    <!-- Tabs -->
    <div class="tab-bar">
      <button class="tab-btn active" id="pt-items" onclick="window.Proposals.showPTab('items')">Line Items</button>
      <button class="tab-btn" id="pt-labor" onclick="window.Proposals.showPTab('labor')">Labor</button>
      <button class="tab-btn" id="pt-details" onclick="window.Proposals.showPTab('details')">Job Details</button>
      <button class="tab-btn" id="pt-payments" onclick="window.Proposals.showPTab('payments')">Payments</button>
      <button class="tab-btn" id="pt-tasks" onclick="window.Proposals.showPTab('tasks')">Tasks</button>
      <button class="tab-btn" id="pt-activity" onclick="window.Proposals.showPTab('activity')">Activity</button>
    </div>
    <div class="tab-panel active" id="pp-items">${_itemsTab(p)}</div>
    <div class="tab-panel" id="pp-labor">${_laborTab(p)}</div>
    <div class="tab-panel" id="pp-details">${_detailsTab(p)}</div>
    <div class="tab-panel" id="pp-payments"><div id="payments-body"><div class="loading-state" style="padding:20px"><div class="spinner"></div></div></div></div>
    <div class="tab-panel" id="pp-tasks">${_propTasksShell()}</div>
    <div class="tab-panel" id="pp-activity"><div id="activity-body"><div class="loading-state" style="padding:20px"><div class="spinner"></div></div></div></div>`;
}

// ── LINE ITEMS TAB ────────────────────────────────────────────

function _itemsTab(p) {
  const groups=Array.isArray(p.proposal_groups)?p.proposal_groups:[];
  const subtotal=Number(p.subtotal||0),taxAmount=Number(p.tax_amount||0),total=Number(p.total||0),deposit=Number(p.deposit_amount||0);
  return `<div style="margin-bottom:14px">
    ${groups.map(g=>`<div style="background:#fff;border:1.5px solid var(--color-border-light);border-radius:10px;margin-bottom:12px;overflow:hidden">
      <div style="background:#f9fafb;padding:10px 14px;border-bottom:1px solid var(--color-border-light);display:flex;align-items:center;justify-content:space-between">
        <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700">${escH(g.name)}</div>
        <span class="tag tag-gray" style="font-size:10px">${escH(g.type||'')}</span>
      </div>
      ${(g.packages||[]).map(pkg=>`<div>
        <div style="padding:8px 14px;background:#f8fafc;border-bottom:1px solid #f1f5f9;font-size:12px;font-weight:600;color:var(--color-muted)">📦 ${escH(pkg.name)}</div>
        <table style="width:100%;border-collapse:collapse"><tbody>
          ${(pkg.items||[]).map(item=>`<tr style="border-bottom:1px solid #f3f4f6">
            <td style="padding:7px 14px;font-size:13px">${escH(item.name)}${p.tax_rate && item.taxable===false?' (not taxed)':''}</td>
            <td style="padding:7px 6px;text-align:center;font-size:13px">${item.qty}</td>
            <td style="padding:7px 6px;font-size:13px">${escH(item.unit||'ea')}</td>
            <td style="padding:7px 6px;text-align:right;font-size:13px">$${Number(item.unit_price||0).toFixed(2)}</td>
            <td style="padding:7px 14px;text-align:right;font-weight:600;font-size:13px">${displayLine(item)}</td>
          </tr>`).join('')}
        </tbody></table>
      </div>`).join('')}
      ${(g.items||[]).length?`<table style="width:100%;border-collapse:collapse"><tbody>
        ${(g.items||[]).map(item=>`<tr style="border-bottom:1px solid #f3f4f6">
          <td style="padding:7px 14px;font-size:13px">${escH(item.name)}${p.tax_rate && item.taxable===false?' (not taxed)':''}</td>
          <td style="padding:7px 6px;text-align:center;font-size:13px">${item.qty}</td>
          <td style="padding:7px 6px;font-size:13px">${escH(item.unit||'ea')}</td>
          <td style="padding:7px 6px;text-align:right;font-size:13px">$${Number(item.unit_price||0).toFixed(2)}</td>
          <td style="padding:7px 14px;text-align:right;font-weight:600;font-size:13px">${displayLine(item)}</td>
        </tr>`).join('')}
      </tbody></table>`:''}
      <div style="padding:8px 14px;background:#f9fafb;border-top:1px solid var(--color-border-light);text-align:right;font-family:'Barlow',sans-serif;font-size:13px;font-weight:700;color:var(--color-accent)">
        $${_groupSubtotal(g).toLocaleString('en-US',{minimumFractionDigits:2})}
      </div>
    </div>`).join('')}
    ${!groups.length?`<div class="empty-state" style="padding:40px"><div class="empty-title">No line items yet</div></div>`:''}
    <div class="totals-box" style="max-width:380px;margin-left:auto">
      <div class="total-row"><span>Subtotal</span><span>$${subtotal.toLocaleString('en-US',{minimumFractionDigits:2})}</span></div>
      ${p.tax_rate?`<div class="total-row"><span>Taxable amount</span><span>${usd(quoteTotals(p.line_items||[],0,0).taxable)}</span></div>`:''}
      <div class="total-row"><span>Tax (${p.tax_rate||0}%)</span><span>$${taxAmount.toLocaleString('en-US',{minimumFractionDigits:2})}</span></div>
      <div class="total-row grand"><span>TOTAL</span><span>$${total.toLocaleString('en-US',{minimumFractionDigits:2})}</span></div>
      <div class="total-row" style="font-size:12px;color:var(--color-muted)"><span>Deposit (${p.deposit_pct??50}%)</span><span>$${deposit.toLocaleString('en-US',{minimumFractionDigits:2})}</span></div>
    </div>
    ${p.terms_notes?`<div style="margin-top:14px"><div class="form-label" style="margin-bottom:6px">Terms</div><div style="background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px;padding:14px;font-size:13px;line-height:1.7;white-space:pre-wrap">${escH(p.terms_notes)}</div></div>`:''}
  </div>`;
}

// ── LABOR TAB ─────────────────────────────────────────────────

function _laborTab(p) {
  const positions=Array.isArray(p.labor_positions)?p.labor_positions:[];
  const total=positions.reduce((a,pos)=>a+(pos.rate||0)*(pos.hours||0)*(pos.qty??1),0);
  return `<div>
    ${!positions.length?`<div class="empty-state" style="padding:40px"><div class="empty-title">No labor positions</div></div>`:`
    <div class="table-wrap"><table class="data-table">
      <thead><tr><th>Position</th><th>Qty</th><th>Hours</th><th>Rate</th><th>Total</th><th>Notes</th></tr></thead>
      <tbody>${positions.map(pos=>`<tr>
        <td><strong>${escH(pos.role||'—')}</strong></td>
        <td>${pos.qty??1}</td><td>${pos.hours||0}</td>
        <td>$${Number(pos.rate||0).toFixed(2)}/hr</td>
        <td style="font-weight:600;color:var(--color-accent)">$${((pos.rate||0)*(pos.hours||0)*(pos.qty??1)).toLocaleString('en-US',{minimumFractionDigits:2})}</td>
        <td class="text-small text-muted">${escH(pos.notes||'')}</td>
      </tr>`).join('')}</tbody>
    </table></div>
    <div style="text-align:right;margin-top:10px;font-family:'Barlow',sans-serif;font-size:16px;font-weight:700;color:var(--color-accent)">
      Labor Total: $${total.toLocaleString('en-US',{minimumFractionDigits:2})}
    </div>`}
    <div style="margin-top:12px;font-size:12px;color:var(--color-muted);padding:10px;background:#f0f9ff;border-radius:6px">
      💡 These positions appear in the Labor module as bookable slots when this proposal converts to a project.
    </div>
  </div>`;
}

// ── JOB DETAILS TAB ───────────────────────────────────────────

function _detailsTab(p) {
  const s=p.schedule||{};
  return `<div style="display:flex;flex-direction:column;gap:14px">
    <div class="card">
      <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;margin-bottom:12px">Job Specifications</div>
      <div class="form-grid form-grid-2" style="gap:10px">
        <div><div class="form-label">Jobsite</div><div style="margin-top:4px;font-size:13px">${escH(p.jobsite_address||'Not set')}</div></div>
        <div><div class="form-label">Environment</div><div style="margin-top:4px;font-size:13px">${escH(p.environment||'Indoor')}</div></div>
        <div><div class="form-label">Support Method</div><div style="margin-top:4px;font-size:13px">${escH(p.support_method||'Not set')}</div></div>
        <div><div class="form-label">Rigging</div><div style="margin-top:4px;font-size:13px">${escH(p.rigging_responsibility||'Not set')}</div></div>
        ${p.distance_miles?`<div><div class="form-label">Distance</div><div style="margin-top:4px;font-size:13px">${p.distance_miles} miles</div></div>`:''}
      </div>
    </div>
    ${(p.wall_specs||[]).length?`<div class="card">
      <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;margin-bottom:12px">Wall Specifications</div>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>Wall</th><th>Width</th><th>Height</th><th>Qty</th></tr></thead>
        <tbody>${(p.wall_specs||[]).map((w,i)=>w.kind==='trailer'?`<tr><td colspan="4">${escH(w.qty)} × LED trailer · ${escH(w.tech_hours)} technician hours each</td></tr>`:`<tr><td>Wall ${i+1}</td><td>${escH(w.width)}ft</td><td>${escH(w.height)}ft</td><td>${escH(w.qty)}</td></tr>`).join('')}</tbody>
      </table></div>
    </div>`:''}
    ${s.loadIn?.date||s.showDays?.length?`<div class="card">
      <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;margin-bottom:12px">Schedule</div>
      ${s.loadIn?.date?`<div style="margin-bottom:6px"><strong>Load In:</strong> ${fmtDate(s.loadIn.date)}${s.loadIn.time?' at '+fmtTime(s.loadIn.time):''}</div>`:''}
      ${(s.showDays||[]).filter(sd=>sd.date).map((sd,i)=>`<div style="margin-bottom:6px"><strong>Show Day ${i+1}:</strong> ${fmtDate(sd.date)}${sd.startTime?' · '+fmtTime(sd.startTime):''}${sd.endTime?' — '+fmtTime(sd.endTime):''}</div>`).join('')}
      ${s.loadOut?.date?`<div><strong>Load Out:</strong> ${fmtDate(s.loadOut.date)}${s.loadOut.time?' at '+fmtTime(s.loadOut.time):''}</div>`:''}
    </div>`:''}
    ${p.scope_notes?`<div class="card">
      <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;margin-bottom:10px">Scope of Work</div>
      <div style="font-size:13px;line-height:1.7;white-space:pre-wrap">${escH(p.scope_notes)}</div>
    </div>`:''}
  </div>`;
}

// ── PAYMENTS TAB ──────────────────────────────────────────────

async function _loadPayments() {
  const el=document.getElementById('payments-body'); if(!el)return;
  const p=_currentProposal;
  const payments=await _fetchPayments(p.id);
  if(!payments){el.textContent='Could not confirm payment history. Refresh before recording receipts.';return;}
  const canRecord=isAdmin() && p.client_signature && !p.archived_at && !p.superseded_by && !p.final_payment_paid_at;
  const totalPaid=payments.reduce((a,pmt)=>a+Number(pmt.amount||0),0);
  const balance=Number((Number(p.total||0)-totalPaid).toFixed(2));
  const deposits=payments.filter(r=>r.type==='deposit');
  const depositReceipts=deposits.reduce((sum,r)=>sum+Number(r.amount),0);
  const coverage=p.final_payment_paid_at?'Paid in full':Number(p.deposit_amount)===0?'No deposit required':p.deposit_paid_at?'Deposit covered':'Deposit outstanding';
  el.innerHTML=`
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px">
      <div style="font-family:'Barlow',sans-serif;font-size:15px;font-weight:700">Payment Log</div>
      ${canRecord?`<button class="btn-add" onclick="window.Proposals.openLogPayment()">+ Log Payment</button>`:p.final_payment_paid_at?'<span class="tag tag-green">Paid in full</span>':'<span>Only the owner can record receipts after signature.</span>'}
    </div>
    <div class="summary-grid" style="margin-bottom:16px">
      <div class="summary-card"><div class="summary-card-label">Quote total</div><div class="summary-card-value">$${Number(p.total||0).toLocaleString('en-US',{minimumFractionDigits:2})}</div></div>
      <div class="summary-card"><div class="summary-card-label">Total Paid</div><div class="summary-card-value" style="color:var(--color-ok)">$${totalPaid.toLocaleString('en-US',{minimumFractionDigits:2})}</div></div>
      <div class="summary-card"><div class="summary-card-label">Balance</div><div class="summary-card-value" style="color:${balance>0?'#dc2626':'#166534'}">$${balance.toLocaleString('en-US',{minimumFractionDigits:2})}</div></div>
    </div>
    <div class="card" style="margin-bottom:14px;padding:14px">
      <div style="font-family:'Barlow',sans-serif;font-size:13px;font-weight:700;margin-bottom:10px">Payment schedule</div>
      <div id="receipt-summary" role="status"><strong>${coverage}</strong> · ${deposits.length?'Receipts marked as deposits: '+usd(depositReceipts):'No separate deposit receipt'}</div>
      ${p.final_payment_paid_at?'':`<div style="padding:10px 0;border-bottom:1px solid #f3f4f6;display:flex;align-items:center;justify-content:space-between">
        <div><div style="font-weight:600;font-size:13px">Deposit requirement (${p.deposit_pct??50}%)</div>
          <div class="text-small text-muted">${p.deposit_due_date?`Due ${fmtDate(p.deposit_due_date)}`:'Due immediately'}</div></div>
        <div style="text-align:right">
          <div style="font-family:'Barlow',sans-serif;font-size:16px;font-weight:700">$${Number(p.deposit_amount||0).toLocaleString('en-US',{minimumFractionDigits:2})}</div>
          ${p.deposit_paid_at?`<div style="font-size:11px;color:#166534;font-weight:600">✓ Covered</div>`:!canRecord||!Number(p.deposit_amount)?'':`<button class="btn btn-green" style="font-size:11px;padding:4px 9px" onclick="window.Proposals.markDepositPaid('${p.id}')">Record payment</button>`}
        </div>
      </div>
      <div style="padding:10px 0;display:flex;align-items:center;justify-content:space-between">
        <div><div style="font-weight:600;font-size:13px">Scheduled balance</div>
          <div class="text-small text-muted">${p.final_payment_due_date?`Due ${fmtDate(p.final_payment_due_date)}`:'10 days before load-in'}</div></div>
        <div style="text-align:right">
          <div style="font-family:'Barlow',sans-serif;font-size:16px;font-weight:700">$${Number((p.total||0)-(p.deposit_amount||0)).toLocaleString('en-US',{minimumFractionDigits:2})}</div>
          ${!canRecord?'':`<button class="btn btn-green" style="font-size:11px;padding:4px 9px" onclick="window.Proposals.markFinalPaid('${p.id}')">Record payment</button>`}
        </div>
      </div>`}
    </div>
    ${!payments.length?`<div class="empty-state" style="padding:30px"><div class="empty-title">No payments logged yet</div></div>`:`<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Type</th><th>Amount</th><th>Date</th><th>Notes</th></tr></thead>
      <tbody>${payments.map(pmt=>`<tr>
        <td><span class="tag tag-blue" style="font-size:10px">${pmt.type==='final'&&Number(pmt.amount)===Number(p.total)?'Full payment':escH(pmt.type)}</span></td>
        <td style="font-weight:600;color:var(--color-ok)">$${Number(pmt.amount).toLocaleString('en-US',{minimumFractionDigits:2})}</td>
        <td class="text-small">${pmt.paid_at?fmtDate(pmt.paid_at):'—'}</td>
        <td class="text-small">${escH(pmt.notes||'')}</td>
      </tr>`).join('')}</tbody>
    </table></div>`}
    <div class="modal-overlay" id="log-payment-modal">
      <div class="modal" style="max-width:420px">
        <div class="modal-header"><div class="modal-title">Record a payment received elsewhere</div>
          <button class="modal-close" onclick="document.getElementById('log-payment-modal').classList.remove('open')">✕</button></div>
        <div class="form-grid form-grid-2" style="gap:10px;margin-bottom:14px">
          <div class="form-field"><label class="form-label">Type</label>
            <select class="form-select" id="pay-type"><option value="deposit">Deposit</option><option value="final">Full or final payment</option><option value="partial">Partial</option><option value="other">Other</option></select></div>
          <div class="form-field"><label class="form-label">Amount</label>
            <input class="form-input" id="pay-amount" type="number" step="0.01" placeholder="0.00"></div>
          <div class="form-field"><label class="form-label">Date Received</label>
            <input class="form-input" id="pay-date" type="date" value="${new Date().toISOString().split('T')[0]}"></div>
          <div class="form-field" style="grid-column:1/-1"><label class="form-label">Notes</label>
            <input class="form-input" id="pay-notes" placeholder="Check #, wire ref..."></div>
        </div>
        <div style="display:flex;gap:10px;justify-content:flex-end">
          <button class="btn" onclick="document.getElementById('log-payment-modal').classList.remove('open')">Cancel</button>
          <button class="btn btn-primary" onclick="window.Proposals.savePayment('${p.id}')">Log Payment</button>
        </div>
      </div>
    </div>`;
}

// ── TASKS TAB ─────────────────────────────────────────────────

function _propTasksShell() {
  return `<div style="margin-bottom:12px"><button class="btn-add" onclick="window.Proposals.addPropTask()">+ Add Task</button></div>
    <div id="prop-tasks-wrap"><div class="loading-state" style="padding:20px"><div class="spinner"></div></div></div>`;
}

async function _loadPropTasks() {
  const el=document.getElementById('prop-tasks-wrap'); if(!el)return;
  const{data:tasks}=await supabase.from('tasks')
    .select('*,profiles!tasks_assigned_to_fkey(first_name,last_name)')
    .ilike('description',`%proposal:${_currentProposal.id}%`)
    .order('due_date',{ascending:true,nullsFirst:false});
  const pc={low:'#6b7280',medium:'#2563eb',high:'#d97706',urgent:'#dc2626'};
  el.innerHTML=!tasks?.length
    ?`<div class="empty-state" style="padding:30px"><div class="empty-title">No tasks yet</div></div>`
    :`<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Task</th><th>Priority</th><th>Status</th><th>Assigned</th><th>Due</th></tr></thead>
      <tbody>${tasks.map(t=>`<tr>
        <td><strong>${escH(t.title)}</strong></td>
        <td><span style="color:${pc[t.priority]||'#6b7280'};font-weight:600;font-size:11px;text-transform:uppercase">${t.priority}</span></td>
        <td><span class="tag ${t.status==='done'?'tag-green':t.status==='in_progress'?'tag-blue':'tag-gray'}">${t.status.replace('_',' ')}</span></td>
        <td class="text-small">${t.profiles?escH(`${t.profiles.first_name} ${t.profiles.last_name}`):'—'}</td>
        <td class="text-small">${t.due_date?fmtDate(t.due_date):'—'}</td>
      </tr>`).join('')}</tbody>
    </table></div>`;
}

async function addPropTask() {
  const title=prompt('Task title:'); if(!title)return;
  await supabase.from('tasks').insert({title,description:`proposal:${_currentProposal.id}`,status:'todo',priority:'medium',assigned_to:getProfile().id,created_by:getProfile().id});
  showToast('Task added!','success'); _loadPropTasks();
}

// ── ACTIVITY TAB ──────────────────────────────────────────────

async function _loadPropActivity() {
  const el=document.getElementById('activity-body'); if(!el)return;
  const{data:acts}=await supabase.from('activity_log')
    .select('*,profiles!activity_log_performed_by_fkey(first_name,last_name)')
    .eq('entity_id',_currentProposal.id).order('created_at',{ascending:false});
  el.innerHTML=!acts?.length
    ?`<div class="empty-state" style="padding:30px"><div class="empty-title">No activity yet</div></div>`
    :`<div style="display:flex;flex-direction:column;gap:8px">${acts.map(a=>`<div style="background:#fff;border:1.5px solid var(--color-border-light);border-radius:8px;padding:12px 14px">
      <div style="font-size:13px"><strong>${a.profiles?escH(a.profiles.first_name+' '+a.profiles.last_name):'System'}</strong> ${escH(a.action.replace(/_/g,' '))}</div>
      <div class="text-small text-muted">${new Date(a.created_at).toLocaleString()}</div>
    </div>`).join('')}</div>`;
}

// ── TAB SWITCHING ─────────────────────────────────────────────

function showPTab(name) {
  ['items','labor','details','payments','tasks','activity'].forEach(t=>{
    document.getElementById('pt-'+t)?.classList.toggle('active',t===name);
    document.getElementById('pp-'+t)?.classList.toggle('active',t===name);
  });
  if(name==='payments')_loadPayments();
  if(name==='tasks')_loadPropTasks();
  if(name==='activity')_loadPropActivity();
}

// ── STATUS / CONTRACTING ──────────────────────────────────────

// One pending detail action per proposal prevents conflicting repeated clicks.
const _detailActions = new Set();
const _paymentDrafts = new Map();
async function _detailAction(id, action) {
  if (!id || _detailActions.has(id)) return;
  _detailActions.add(id);
  try { await action(); }
  catch { showToast('Change was not confirmed. Refresh this proposal and check its state before retrying.', 'error'); }
  finally { _detailActions.delete(id); }
}
async function _confirmedProposalUpdate(id, changes) {
  const result=await supabase.from('proposals').update(changes).eq('id',id).select('id,'+Object.keys(changes).join(','));
  const rows=result?.data;
  if(result?.error || !Array.isArray(rows) || rows.length!==1 || rows[0].id!==id ||
    Object.entries(changes).some(([key,value])=>key.endsWith('_at') && value
      ? Date.parse(rows[0][key])!==Date.parse(value) : rows[0][key]!==value)) throw new Error('Unconfirmed proposal update');
  if(_currentProposal?.id===id) Object.assign(_currentProposal,rows[0]);
  return rows[0];
}
function _refreshCurrentProposal(id) {
  if(_currentProposal?.id===id) _renderProposalDetail(document.getElementById('main-content'));
}
async function updateStatus(id,status) {
  if(status==='sent')return copyApprovalLink(id);
  if(!Object.hasOwn(STATUS_LABELS,status)){showToast('Invalid proposal status.','error');return;}
  return _detailAction(id,async()=>{
    await _confirmedProposalUpdate(id,{status});
    try { await logActivity('proposal',id,'status_changed',{status}); }
    catch { showToast('Status saved, but activity logging was not confirmed.','error'); }
    showToast(`Status: ${STATUS_LABELS[status]}`,'success');_refreshCurrentProposal(id);
  });
}
async function setContractingStage(id,stage) {
  const entry=CONTRACTING_STAGES.find(s=>s.key===stage);
  if(!entry){showToast('Invalid contracting stage.','error');return;}
  return _detailAction(id,async()=>{await _confirmedProposalUpdate(id,{contracting_stage:stage});showToast(`Stage: ${entry.label}`,'success');_refreshCurrentProposal(id);});
}
async function markDepositPaid(id) { return openLogPayment('deposit'); }
async function markFinalPaid(id) { return openLogPayment('final'); }
async function _paymentDraft(proposalId,newEditor=false) {
  if(!navigator.locks)throw new Error('This browser does not support safe payment draft coordination');
  const key=`va_payment_draft:${getProfile().id}:${proposalId}`;
  return navigator.locks.request(key,async()=>{
    let draft=JSON.parse(localStorage.getItem(key)||'null');
    if(!draft || (newEditor && draft.state==='complete')){
      draft={requestId:crypto.randomUUID(),state:'new'};localStorage.setItem(key,JSON.stringify(draft));
    }
    return {key,...draft};
  });
}
async function openLogPayment(type='deposit') {
  if(!isAdmin() || !_currentProposal?.client_signature)return showToast('A signed proposal and administrator access are required.','error');
  try {
    const id=_currentProposal?.id;if(!id)return;
    _paymentDrafts.set(id,await _paymentDraft(id,true));
    document.getElementById('pay-type').value=type==='deposit'&&(_currentProposal.deposit_paid_at||Number(_currentProposal.deposit_amount)===0)?'final':type;
    document.getElementById('log-payment-modal')?.classList.add('open');
  } catch {showToast('Payment draft could not be stored safely in this browser. No payment was recorded.','error');}
}
async function savePayment(proposalId) {
  if(!isAdmin() || !_currentProposal?.client_signature || _currentProposal.id!==proposalId)return showToast('A signed proposal and administrator access are required.','error');
  const amount=Number(document.getElementById('pay-amount')?.value);
  if(!Number.isFinite(amount) || amount<=0){showToast('Enter a positive finite payment amount.','error');return;}
  const data={proposal_id:proposalId,type:document.getElementById('pay-type')?.value||'deposit',amount,paid_at:document.getElementById('pay-date')?.value||null,notes:document.getElementById('pay-notes')?.value||''};
  return _detailAction(proposalId,async()=>{
    const draft=_paymentDrafts.get(proposalId)||await _paymentDraft(proposalId);
    _paymentDrafts.set(proposalId,draft);
    // Keep this request ID after network loss or reload. A retry asks the server
    // for the same record, never a second financial insert.
    const {data:row,error}=await supabase.rpc('record_proposal_payment',{
      p_proposal_id:proposalId,p_request_id:draft.requestId,p_amount:data.amount,p_type:data.type,p_paid_at:data.paid_at,p_notes:data.notes,
    });
    if(error || !row?.id || row.proposal_id!==proposalId || Number(row.amount)!==amount || row.request_id!==draft.requestId)throw new Error('Unconfirmed payment');
    // Do not overwrite a new editor's newer draft while this response was in flight.
    await navigator.locks.request(draft.key,async()=>{
      const stored=JSON.parse(localStorage.getItem(draft.key)||'null');
      if(stored?.requestId===draft.requestId)localStorage.setItem(draft.key,JSON.stringify({...stored,state:'complete'}));
    });
    document.getElementById('log-payment-modal')?.classList.remove('open');showToast('Payment logged!','success');
    try {await openProposal(proposalId);}catch{showToast('Payment saved; refresh to reload payment history.','error');}
  });
}

// ── APPROVAL LINK ─────────────────────────────────────────────
async function recordSignature(form){
 const p=_currentProposal;
 if(!p || !isAdmin() || p.client_signature || !p.internal_approved_at)return;
 return _detailAction(p.id,async()=>{
  const {data,error}=await supabase.rpc('record_manual_proposal_signature',{
    p_id:p.id,p_expected_revision:p.quote_revision,p_signer_name:form.elements.signer.value.trim(),
    p_signed_on:form.elements.signed.value,p_reference:form.elements.reference.value.trim()
  });
  if(error||data?.id!==p.id||data.quote_revision!==p.quote_revision||data.signature_recorded!==true||data.signature_method!=='manual')throw Error('Signature unconfirmed');
  await openProposal(p.id);
  showToast('Signed agreement recorded.','success');
 });
}
async function copyApprovalLink(proposalId) {
  return _detailAction(proposalId,async()=>{
    const p=_currentProposal?.id===proposalId?_currentProposal:await _fetchProposal(proposalId);
    if(!p)throw new Error('Proposal unavailable');
    if(!isAdmin() || p.archived_at || p.superseded_by){showToast('Only the administrator can share a current quote.','error');return;}
    if(!p.internal_approved_at){
      const missing=missingAnswers(p);
      if(missing.length)return showToast('Edit the draft to complete '+missing.join(', ')+'.','error');
      if(!confirm('Approve this exact quote and its terms for client sharing?'))return;
      const {data,error}=await supabase.rpc('approve_proposal_for_sharing',{p_id:proposalId,p_expected_revision:p.quote_revision});
      if(error || !data || data.id!==proposalId || data.status!=='sent' || data.quote_revision!==p.quote_revision || !data.approval_token || !data.internal_approved_at)throw new Error('Approval not confirmed');
      const {approval_token,...approved}=data;
      Object.assign(p,approved);
      _refreshCurrentProposal(proposalId);
    }
    const {data:shared,error}=await supabase.rpc('get_proposal_share_link',{p_id:proposalId});
    if(shared?.id!==proposalId || shared.quote_revision!==p.quote_revision || shared.internal_approved_revision!==p.quote_revision)throw Error('Link revision mismatch');
    const token=shared.approval_token;
    if(error || typeof token!=='string' || !token)throw new Error('Share token unavailable');
    const url=`${window.location.origin}/client.html?token=${encodeURIComponent(token)}`;
    try{await navigator.clipboard.writeText(url);showToast('Approval link copied!','success');}
    catch{prompt('Copy this link:',url);}
  });
}

// ── PDF EXPORT ────────────────────────────────────────────────

async function exportPDF(id) {
  const p=_currentProposal?.id===id?_currentProposal:await _fetchProposal(id); if(!p)return;
  if(!window.jspdf){await new Promise((res,rej)=>{const s=document.createElement('script');s.src='/js/jspdf.umd.min.js';s.onload=res;s.onerror=rej;document.head.appendChild(s);});}
  const{jsPDF}=window.jspdf; if(!jsPDF){alert('PDF library not loaded.');return;}
  const doc=new jsPDF({orientation:'p',unit:'mm',format:'letter'});
  const{width}=doc.internal.pageSize; let y=20; const lm=18,rm=width-18;
  const d=p.qualification?.document||{}, schedule=p.schedule||{};
  const money=value=>Number(value).toLocaleString('en-US',{style:'currency',currency:'USD'});
  const approved=p.internal_approved_at && p.internal_approved_revision===p.quote_revision
    && !p.archived_at && !p.superseded_by && p.status!=='cancelled';
  function pageHeader(){
    doc.setFillColor(13,27,62);doc.rect(0,0,width,30,'F');
    doc.setTextColor(255);doc.setFont('helvetica','bold');doc.setFontSize(16);
    doc.text('VISUAL AFFECT',lm,14);
    doc.setFontSize(10);doc.text('LED VIDEO WALLS',lm,22);
    doc.text(approved?'PROPOSAL':'DRAFT / NOT FOR ISSUE',rm,14,{align:'right'});
    doc.text('Revision '+(p.quote_revision??1)+'    /    Page '+doc.getNumberOfPages(),rm,22,{align:'right'});
    y=42;
  }
  function line(value,{bold=false,amount='',size=10}={}){
    doc.setFont('helvetica',bold?'bold':'normal');doc.setFontSize(size);
    const lines=doc.splitTextToSize(String(value),rm-lm-(amount?50:0));
    lines.forEach((text,i)=>{
      if(y>(bold?247:259)){doc.addPage();pageHeader();}
      doc.setFont('helvetica',bold?'bold':'normal');doc.setFontSize(size);
      doc.setTextColor(13,27,62);doc.text(text,lm,y);
      if(i===0 && amount)doc.text(amount,rm,y,{align:'right'});
      y+=size*.56;
    });
  }
  function heading(text){y+=4;line(text,{bold:true,size:12});}
  pageHeader();
  line(p.title||'Proposal',{bold:true,size:15});
  if(p.contacts?.company_name)line('Prepared for '+p.contacts.company_name);
  line('Issued '+(d.issue_date||'pending')+'     /     Valid through '+(d.valid_until||'pending'));
  if(p.jobsite_address)line('Jobsite: '+p.jobsite_address);
  heading('Included scope');
  line(p.scope_notes||'Pending');
  for(const w of p.wall_specs||[]){
    if(w.kind==='trailer'){line(w.qty+' x LED trailer / '+w.tech_hours+' technician hours per trailer');continue;}
    line((w.qty??1)+' x '+(w.product_name||'LED wall')+'   /   '+(w.built_width_mm??'?')+' x '+(w.built_height_mm??'?')+' mm   /   '+(w.pixel_width??'?')+' x '+(w.pixel_height??'?')+' px');
  }
  heading('Schedule');
  line('Load-in '+(schedule.loadIn?.date||'')+' '+(schedule.loadIn?.time||''));
  for(const day of schedule.showDays||[])line('Show '+day.date+'   '+day.startTime+' - '+day.endTime);
  line('Load-out '+(schedule.loadOut?.date||'')+' '+(schedule.loadOut?.time||''));
  heading('Client responsibilities');
  line('Power: '+(d.client_power||'Pending'));
  line('Access: '+(d.client_access||'Pending'));
  line('Content due '+(d.content_deadline||'Pending'));
  heading('Pricing');
  for(const item of p.line_items||[]){
    line(item.qty+' x '+(item.name||item.description||'')+(p.tax_rate && item.taxable===false?' (not taxed)':''),{amount:displayLine(item)});
  }
  if(y>214){doc.addPage();pageHeader();}
  y+=3;doc.setDrawColor(200,200,200);doc.line(lm,y,rm,y);y+=7;
  line('Subtotal',{amount:money(p.subtotal)});
  if(p.tax_rate)line('Taxable amount',{amount:money(quoteTotals(p.line_items||[],0,0).taxable)});
  line('Tax ('+(p.tax_rate||0)+'%)',{amount:money(p.tax_amount)});
  line('Total',{amount:money(p.total),bold:true,size:12});
  line('Deposit ('+(p.deposit_pct??50)+'%) due '+(p.deposit_due_date||'on agreement'),{amount:money(p.deposit_amount)});
  line('Balance due '+(p.final_payment_due_date||'pending'),{amount:money(p.total-p.deposit_amount)});
  heading('Terms and conditions');
  line(p.terms_notes||'Pending',{size:9});
  doc.save(`${(p.title||'proposal').replace(/[^a-z0-9]/gi,'_')}.pdf`);
  showToast('PDF downloaded!','success');
}

// ── CONVERT TO PROJECT ────────────────────────────────────────

const _conversionAttempts = new Map();
function _conversionRows(p) {
  const wallSpecs=Array.isArray(p.wall_specs)?p.wall_specs:[];
  const positions=Array.isArray(p.labor_positions)?p.labor_positions:[];
  const walls=wallSpecs.filter(w=>w.kind!=='trailer').map((w,i)=>{
    const width=Number(w.width),height=Number(w.height),qty=Number(w.qty??1);
    if(!Number.isFinite(width)||width<=0||!Number.isFinite(height)||height<=0||!Number.isSafeInteger(qty)||qty<=0)throw new Error('Invalid wall dimensions or quantity');
    return {name:wallSpecs.length===1?'Main Wall':`Wall ${i+1}`,width_ft:width,height_ft:height,qty,
      mount_type:/ground|riser/i.test(p.support_method||'')?'ground':'flown',panel_mode:'mixed',order_index:i,
      location_label:wallSpecs.length===1?'Main':`Wall ${i+1}`,calculated_output:null};
  });
  let count=0;const crew=[];
  for(const pos of positions){
    const qty=Number(pos.qty??1),hours=Number(pos.hours??0),rate=Number(pos.rate??0);
    if(!Number.isSafeInteger(qty)||qty<0||!Number.isFinite(hours)||hours<0||!Number.isFinite(rate)||rate<0)throw new Error('Invalid labor position');
    count+=qty;
    // Bounded browser allocation, not a pricing/crew business rule.
    if(count>1000)throw new Error('More than 1000 crew slots require a separate import');
    for(let i=0;i<qty;i++)crew.push({phase:'show',scheduled_hours:hours,rate_used:rate,notes:`[OPEN POSITION] ${pos.role||''}${pos.notes?' — '+pos.notes:''}`,date:p.schedule?.loadIn?.date||null});
  }
  return {walls,crew};
}
function _openConvertedProject(id) {
  window.navigateTo('projects');setTimeout(()=>window.Projects?.openProject?.(id),500);
}
async function _confirmedBatch(table,rows) {
  if(!rows.length)return;
  const result=await supabase.from(table).insert(rows).select('id');
  if(result?.error || !Array.isArray(result?.data) || result.data.length!==rows.length ||
    result.data.some(r=>!r.id) || new Set(result.data.map(r=>r.id)).size!==rows.length)throw new Error('Unconfirmed '+table);
}
async function convertToProject(proposalId) {
 return _detailAction(proposalId,async()=>{
  const p=_currentProposal?.id===proposalId?_currentProposal:await _fetchProposal(proposalId);if(!p)throw Error('Proposal unavailable');
  if(p.project_id){_openConvertedProject(p.project_id);return;}
  try{_conversionRows(p);}catch(e){showToast(e.message,'error');return;}
  if(!confirm('Create the project from this signed proposal?'))return;
  const {data,error}=await supabase.rpc('convert_proposal_to_project',{p_id:proposalId});
  if(error||data?.proposal_id!==proposalId||!data.project_id)throw Error('Conversion not confirmed; retry to recover the same project');
  p.project_id=data.project_id;p.contracting_stage='active';
  showToast(p.support_method==='LED Trailer'?'Trailer project created.':'Project created. Open each wall to run the LED engine.','success');_openConvertedProject(data.project_id);
 });
}
async function deleteProposal(id) {
 if(_detailActions.has(id)||!confirm('Archive this proposal? Its history and financial records will be retained.'))return;
 return _detailAction(id,async()=>{
  const {data,error}=await supabase.rpc('archive_proposal',{p_id:id});
  if(error||data?.id!==id||!data.archived_at)throw Error('Archive not confirmed');
  showToast('Archived. History retained.','success');window.navigateTo('proposals');
 });
}

// ============================================================
// HELPERS
// ============================================================

const _v=id=>document.getElementById(id)?.value?.trim()||'';
function escH(s){return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function fmtDate(d){if(!d)return'';return new Date(d.slice(0,10)+'T00:00:00').toLocaleDateString();}
function fmtTime(t){if(!t)return'';const[h,m]=t.split(':');const hr=parseInt(h);return `${hr%12||12}:${m} ${hr>=12?'PM':'AM'}`;}
function showToast(msg,type='success'){window.showToast?.(msg,type);}

// ============================================================
// GLOBAL EXPOSURE
// ============================================================

window.Proposals={
  openWizard,closeWizard,_wNext,_wBack,_wFinish,
  _selContact,_filterContacts,_filterInvSearch,
  _addGroup,_removeGroup,_updateGroupName,_updateGroupType,
  _addPackageToGroup,_removePkg,_updatePkgName,
  _addLineToPkg,_removePkgItem,_updatePkgItem,
  _addLineToGroup,_removeGroupItem,_updateGroupItem,
  _openInventorySearch,_openPackageLibrary,
  _addInvItem,_addPackageToProposal,_savePkgAsTemplate,
  _addLaborPosition,_removeLabor,_updateLabor,
  _showEquipment,_setTaxable,_addSD,_removeSD,_addWall,_removeWall,previewWall,
  _updateTermsTotals,
  openProposal,showPTab,
  updateStatus,setContractingStage,
  markDepositPaid,markFinalPaid,
  openLogPayment,savePayment,
  recordSignature,copyApprovalLink,copyToDraft,exportPDF,
  convertToProject,deleteProposal,
  addPropTask,
};
