// ============================================================
// leads.js — CRM Lead Pipeline v3
// New statuses · Merged scope tab · Due dates · Assignee board
// ============================================================

import { supabase, dbInsert, dbUpdate, dbDelete, logActivity } from './supabase.js';
import { getProfile, isAdmin } from './auth.js';

// ============================================================
// CONSTANTS
// ============================================================

const STATUSES = [
  { key:'new',              label:'New',              color:'#6b7280' },
  { key:'assigned', label:'Assigned', color:'#9333ea' },
  { key:'contacted', label:'Contacted', color:'#9333ea' },
  { key:'qualified', label:'Qualified', color:'#d97706' },
  { key:'unqualified', label:'Unqualified', color:'#6b7280' },
  { key:'lost',             label:'Lost',             color:'#dc2626' },
];
// Note: 'converted' leads are filtered out of this view — they live in Projects

const SUPPORT_METHODS = [
  'Flown',
  'Ground Stacked',
  'Riser Stacked',
  'Custom Rigging',
];

const ADDITIONAL_SERVICES = [
  'Sound System',
  'Lighting System',
  'Structure',
  'Content Creation',
  'Graphics Operator',
  'Power',
];

const RIGGING_OPTIONS = [
  'Visual Affect Supplies All Rigging',
  'Client / Venue Responsible',
  'Split — Discuss Per Item',
];

let _allLeads = [];
let _allUsers = [];
let _currentLead = null;
let _boardView = 'status'; // 'status' | 'assignee'

// ============================================================
// MAIN RENDER
// ============================================================

export async function render(container) {
  container.innerHTML = `<div class="loading-state"><div class="spinner"></div><div>Loading leads...</div></div>`;
  [_allLeads, _allUsers] = await Promise.all([_fetchLeads(), _fetchUsers()]);
  _renderPipeline(container);
}

function _renderPipeline(container) {
  const active = _allLeads.filter(l => l.status !== 'lost');
  const overdue = _allLeads.filter(l =>
    l.due_date && new Date(l.due_date+'T00:00:00') < new Date() && l.status !== 'lost'
  );

  container.innerHTML = `
    <div class="section-header">
      <div>
        <div class="section-title">Leads</div>
        <div class="section-sub">${_allLeads.length} total · ${active.length} active${overdue.length?` · <span style="color:#dc2626;font-weight:600">⚠ ${overdue.length} overdue</span>`:''}
        </div>
      </div>
      <div style="display:flex;gap:8px">
        <button class="seg-btn ${_boardView==='status'?'active':''}" onclick="window.Leads.setBoardView('status')">By Status</button>
        <button class="seg-btn ${_boardView==='assignee'?'active':''}" onclick="window.Leads.setBoardView('assignee')">By Assignee</button>
        <button class="btn-add" onclick="window.Leads.openAdd()">+ New Lead</button>
      </div>
    </div>

    <!-- Overdue alert -->
    ${overdue.length ? `
      <div class="alert alert-warn" style="margin-bottom:16px;display:flex;align-items:center;justify-content:space-between">
        <span>⚠ ${overdue.length} lead${overdue.length!==1?'s':''} past follow-up date</span>
        <button class="btn" style="font-size:11px;padding:4px 9px" onclick="window.Leads._showOverdue()">View</button>
      </div>` : ''}

    <!-- Board -->
    <div id="leads-board"></div>

    <!-- ADD MODAL -->
    <div class="modal-overlay" id="lead-add-modal">
      <div class="modal" style="max-width:560px">
        <div class="modal-header">
          <div class="modal-title">New Lead</div>
          <button class="modal-close" onclick="document.getElementById('lead-add-modal').classList.remove('open')">✕</button>
        </div>
        <div id="lead-add-body"></div>
      </div>
    </div>`;

  _renderBoard();
}

// ============================================================
// BOARD RENDERING
// ============================================================

function _renderBoard() {
  const el = document.getElementById('leads-board');
  if (!el) return;

  if (_boardView === 'status') {
    _renderStatusBoard(el);
  } else {
    _renderAssigneeBoard(el);
  }
}

function _renderStatusBoard(el) {
  const byStatus = {};
  STATUSES.forEach(s => byStatus[s.key] = []);
  _allLeads.forEach(l => { if (byStatus[l.status] !== undefined) byStatus[l.status].push(l); });

  el.innerHTML = `<div style="display:flex;gap:12px;overflow-x:auto;padding-bottom:16px">
    ${STATUSES.map(s => `
      <div style="min-width:260px;flex-shrink:0;background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:12px;padding:12px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
          <div style="display:flex;align-items:center;gap:6px">
            <div style="width:8px;height:8px;border-radius:50%;background:${s.color}"></div>
            <span style="font-family:'Barlow',sans-serif;font-size:12px;font-weight:700">${s.label}</span>
          </div>
          <span style="font-size:12px;color:var(--color-muted);font-weight:600">${byStatus[s.key].length}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px">
          ${byStatus[s.key].map(l => _leadCard(l)).join('')}
          ${!byStatus[s.key].length ? `<div style="text-align:center;padding:16px;color:var(--color-muted);font-size:12px">No leads</div>` : ''}
        </div>
      </div>`).join('')}
  </div>`;
}

function _renderAssigneeBoard(el) {
  // Group by assignee
  const assigneeMap = new Map();
  assigneeMap.set('unassigned', { label: 'Unassigned', leads: [] });

  _allLeads.forEach(l => {
    const assignments = l.lead_assignments || [];
    if (!assignments.length) {
      assigneeMap.get('unassigned').leads.push(l);
    } else {
      assignments.forEach(a => {
        const key = a.user_id;
        if (!assigneeMap.has(key)) {
          const user = _allUsers.find(u => u.id === key);
          assigneeMap.set(key, {
            label: user ? `${user.first_name} ${user.last_name}` : 'Unknown',
            leads: [],
          });
        }
        assigneeMap.get(key).leads.push(l);
      });
    }
  });

  el.innerHTML = `<div style="display:flex;gap:12px;overflow-x:auto;padding-bottom:16px">
    ${[...assigneeMap.entries()].map(([key, data]) => `
      <div style="min-width:260px;flex-shrink:0;background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:12px;padding:12px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
          <span style="font-family:'Barlow',sans-serif;font-size:12px;font-weight:700">👤 ${escH(data.label)}</span>
          <span style="font-size:12px;color:var(--color-muted);font-weight:600">${data.leads.length}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px">
          ${data.leads.map(l => _leadCard(l)).join('')}
          ${!data.leads.length ? `<div style="text-align:center;padding:16px;color:var(--color-muted);font-size:12px">No leads</div>` : ''}
        </div>
      </div>`).join('')}
  </div>`;
}

function setBoardView(view) {
  _boardView = view;
  document.querySelectorAll('.seg-btn').forEach(b => {
    b.classList.toggle('active',
      (view === 'status' && b.textContent.includes('Status')) ||
      (view === 'assignee' && b.textContent.includes('Assignee'))
    );
  });
  _renderBoard();
}

function _leadCard(l) {
  const status = STATUSES.find(s => s.key === l.status);
  const assignments = (l.lead_assignments || []);
  const assignees = assignments.map(a => a.profiles ? `${a.profiles.first_name} ${a.profiles.last_name[0]}.` : '').filter(Boolean);
  const isOverdue = l.due_date && new Date(l.due_date+'T00:00:00') < new Date() && l.status !== 'lost';
  const isDueToday = l.due_date && new Date(l.due_date+'T00:00:00').toDateString() === new Date().toDateString();

  return `<div style="background:#fff;border:1.5px solid ${isOverdue?'#fca5a5':'var(--color-border-light)'};border-radius:8px;padding:12px;cursor:pointer;box-shadow:var(--shadow-sm);transition:box-shadow .12s"
    onclick="window.Leads.openLead('${l.id}')"
    onmouseover="this.style.boxShadow='var(--shadow-md)'" onmouseout="this.style.boxShadow='var(--shadow-sm)'">
    <div style="font-weight:600;font-size:13px;margin-bottom:3px">${escH(l.first_name)} ${escH(l.last_name)}</div>
    ${l.company?`<div style="font-size:11px;color:var(--color-muted)">🏢 ${escH(l.company)}</div>`:''}
    ${l.event_type?`<div style="font-size:11px;color:var(--color-muted)">🎬 ${escH(l.event_type)}</div>`:''}
    ${l.event_date?`<div style="font-size:11px;color:var(--color-muted)">📅 ${fmtDate(l.event_date)}</div>`:''}
    ${l.venue_city?`<div style="font-size:11px;color:var(--color-muted)">📍 ${escH(l.venue_city)}${l.venue_state?', '+escH(l.venue_state):''}</div>`:''}
    ${l.budget_range?`<div style="font-size:11px;color:var(--color-muted)">💰 ${escH(l.budget_range)}</div>`:''}

    <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;padding-top:8px;border-top:1px solid #f3f4f6">
      <div style="font-size:10px;color:${isOverdue?'#dc2626':isDueToday?'#d97706':'var(--color-muted)'};font-weight:${isOverdue||isDueToday?'600':'400'}">
        ${l.due_date ? (isOverdue?'⚠ Overdue: '+fmtDate(l.due_date):isDueToday?'📌 Due today: '+fmtDate(l.due_date):fmtDate(l.due_date)) : 'No due date'}
      </div>
      ${assignees.length?`<span style="font-size:10px;background:var(--color-accent-light);color:var(--color-accent-2);padding:2px 7px;border-radius:4px">${escH(assignees.slice(0,2).join(', '))}${assignees.length>2?` +${assignees.length-2}`:''}</span>`:''}
    </div>
  </div>`;
}

function _showOverdue() {
  const overdue = _allLeads.filter(l =>
    l.due_date && new Date(l.due_date+'T00:00:00') < new Date() && l.status !== 'lost'
  );
  // Highlight overdue leads by scrolling to first one — for now just open first
  if (overdue.length) openLead(overdue[0].id);
}

// ============================================================
// DATA
// ============================================================

async function _fetchLeads() {
  const { data, error } = await supabase.from('leads')
    .select('*,lead_assignments(id,user_id,profiles!lead_assignments_user_id_fkey(first_name,last_name))')
    .not('status', 'eq', 'converted')  // converted leads live in Projects now
    .order('due_date', { ascending: true, nullsFirst: false });
  if (error) {
    console.warn('[Leads] Join failed, falling back:', error);
    const { data: simple } = await supabase.from('leads')
      .select('*').neq('status','converted').order('created_at', { ascending: false });
    _allLeads = (simple || []).map(l => ({ ...l, lead_assignments: [] }));
    return _allLeads;
  }
  _allLeads = data || [];
  return _allLeads;
}

async function _fetchLead(id) {
  if (!id) return null;
  const { data, error } = await supabase.from('leads')
    .select('*,lead_assignments(id,user_id,profiles!lead_assignments_user_id_fkey(first_name,last_name))')
    .eq('id', id).single();
  if (data) return data;
  const { data: simple } = await supabase.from('leads').select('*').eq('id', id).single();
  return simple ? { ...simple, lead_assignments: [] } : null;
}

async function _fetchUsers() {
  const { data } = await supabase.from('profiles').select('id,first_name,last_name,role').order('first_name');
  return data || [];
}

// ============================================================
// ADD LEAD
// ============================================================

function openAdd() {
  document.getElementById('lead-add-body').innerHTML = `
    <div class="form-grid form-grid-2" style="gap:10px;margin-bottom:14px">
      <div class="form-field"><label class="form-label">First Name *</label><input class="form-input" id="la-fn" placeholder="Jane"></div>
      <div class="form-field"><label class="form-label">Last Name *</label><input class="form-input" id="la-ln" placeholder="Smith"></div>
      <div class="form-field"><label class="form-label">Email</label><input class="form-input" id="la-em" type="email" placeholder="jane@company.com"></div>
      <div class="form-field"><label class="form-label">Phone</label><input class="form-input" id="la-ph" type="tel" placeholder="(555) 000-0000"></div>
      <div class="form-field" style="grid-column:1/-1"><label class="form-label">Company</label><input class="form-input" id="la-co" placeholder="Acme Events"></div>
      <div class="form-field"><label class="form-label">Event Type</label><input class="form-input" id="la-et" placeholder="Conference, Concert..."></div>
      <div class="form-field"><label class="form-label">Event Date</label><input class="form-input" id="la-ed" type="date"></div>
      <div class="form-field"><label class="form-label">Venue City</label><input class="form-input" id="la-vc" placeholder="Baltimore"></div>
      <div class="form-field"><label class="form-label">Venue State</label><input class="form-input" id="la-vs" placeholder="MD"></div>
      <div class="form-field"><label class="form-label">Source</label>
        <select class="form-select" id="la-src">
          ${[['website','Website'],['referral','Referral'],['social','Social Media'],['cold_outreach','Cold Outreach'],['repeat_client','Repeat Client'],['other','Other']].map(([v,l])=>`<option value="${v}">${l}</option>`).join('')}
        </select></div>
      <div class="form-field"><label class="form-label">Follow-up Due Date</label>
        <input class="form-input" id="la-due" type="date" value="${new Date().toISOString().split('T')[0]}"></div>
      <div class="form-field" style="grid-column:1/-1"><label class="form-label">Notes</label>
        <textarea class="form-input form-textarea" id="la-notes" placeholder="Initial context..." rows="2"></textarea></div>
    </div>
    <div style="display:flex;gap:10px;justify-content:flex-end">
      <button class="btn" onclick="document.getElementById('lead-add-modal').classList.remove('open')">Cancel</button>
      <button class="btn btn-primary" onclick="window.Leads.saveLead()">Add Lead</button>
    </div>
    <div id="la-msg" class="mok" style="margin-top:8px"></div>`;
  document.getElementById('lead-add-modal').classList.add('open');
  setTimeout(() => document.getElementById('la-fn')?.focus(), 80);
}

async function saveLead() {
  const fn = _v('la-fn'), ln = _v('la-ln');
  if (!fn || !ln) { _msg('la-msg','First and last name required.',true); return; }
  const { data: lead, error } = await supabase.from('leads').insert({
    first_name:fn, last_name:ln, email:_v('la-em'), phone:_v('la-ph'), company:_v('la-co'),
    event_type:_v('la-et'), event_date:_v('la-ed')||null,
    venue_city:_v('la-vc'), venue_state:_v('la-vs'),
    source:document.getElementById('la-src')?.value||'website',
    due_date:_v('la-due')||null,
    notes:_v('la-notes'), status:'new', created_by:getProfile().id,
  }).select().single();
  if (error) { _msg('la-msg','Failed to save.',true); console.error(error); return; }
  document.getElementById('lead-add-modal').classList.remove('open');
  showToast('Lead added!','success');
  openLead(lead.id);
}

async function deleteLead(id) {
  if (!confirm('Delete this lead?')) return;
  await dbDelete('leads', id);
  showToast('Lead deleted.','success');
  window.navigateTo('leads');
}

// ============================================================
// LEAD DETAIL VIEW
// ============================================================

async function openLead(id) {
  const mc = document.getElementById('main-content');
  mc.innerHTML = `<div class="loading-state"><div class="spinner"></div><div>Loading...</div></div>`;
  document.querySelectorAll('.sb-item').forEach(i => i.classList.remove('active'));
  if (!_allUsers.length) _allUsers = await _fetchUsers();
  const lead = await _fetchLead(id);
  if (!lead) { mc.innerHTML = `<div class="empty-state"><div class="empty-title">Lead not found</div></div>`; return; }
  _currentLead = lead;
  _renderLeadDetail(mc);
}

function _renderLeadDetail(mc) {
  const l = _currentLead;
  const status = STATUSES.find(s => s.key === l.status);
  const assignees = (l.lead_assignments||[]);
  const canManage = isAdmin() || getProfile()?.role === 'manager';
  const isOverdue = l.due_date && new Date(l.due_date+'T00:00:00') < new Date() && l.status !== 'lost';

  mc.innerHTML = `
    <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:16px;flex-wrap:wrap;gap:10px">
      <div>
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;flex-wrap:wrap">
          <button class="btn" onclick="window.navigateTo('leads')" style="font-size:12px;padding:5px 11px">← Leads</button>
          <span class="tag" style="background:${status?.color||'#6b7280'};color:#fff;font-size:11px">${status?.label||l.status}</span>
          ${l.status !== 'lost' && l.status !== 'converted' ?
            `<button class="btn btn-primary" onclick="window.Leads.convertToProposal('${l.id}')">→ Create Proposal</button>` : ''}
        </div>
        <div style="font-family:'Barlow',sans-serif;font-size:24px;font-weight:800">${escH(l.first_name)} ${escH(l.last_name)}</div>
        <div class="text-small text-muted" style="margin-top:3px">
          ${l.company?`🏢 ${escH(l.company)} · `:''}${l.email?`✉ ${escH(l.email)} · `:''}${l.phone?`📞 ${escH(l.phone)}`:''}
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <select class="form-select" style="font-size:12px;padding:6px 10px"
          onchange="window.Leads.updateStatus('${l.id}',this.value)">
          ${STATUSES.map(s=>`<option value="${s.key}" ${l.status===s.key?'selected':''}>${s.label}</option>`).join('')}
        </select>
        <button class="btn btn-danger" onclick="window.Leads.deleteLead('${l.id}')">Delete</button>
      </div>
    </div>

    <!-- Due date bar -->
    <div class="card" style="margin-bottom:16px;padding:12px;display:flex;align-items:center;justify-content:space-between;background:${isOverdue?'#fef2f2':'#fff'}">
      <div style="display:flex;align-items:center;gap:10px">
        <span style="font-size:13px;font-weight:600;color:${isOverdue?'#dc2626':'var(--color-text)'}">
          ${isOverdue?'⚠ Overdue — ':'📌 Follow-up due: '}
          ${l.due_date?fmtDate(l.due_date):'No due date set'}
        </span>
      </div>
      <div style="display:flex;align-items:center;gap:8px">
        <input type="date" class="form-input" value="${l.due_date||''}" style="font-size:12px;padding:5px 9px;max-width:150px"
          onchange="window.Leads.updateDueDate('${l.id}',this.value)">
      </div>
    </div>

    <!-- Assignees -->
    <div class="card" style="margin-bottom:16px;padding:14px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
        <div style="font-family:'Barlow',sans-serif;font-size:13px;font-weight:700">Assigned To</div>
        ${canManage?`<button class="btn" style="font-size:11px;padding:4px 10px" onclick="window.Leads.openAssign()">+ Assign</button>`:''}
      </div>
      <div id="assignee-list" style="display:flex;gap:8px;flex-wrap:wrap">
        ${!assignees.length
          ? `<span style="font-size:13px;color:var(--color-muted)">Unassigned</span>`
          : assignees.map(a=>`
            <div style="display:flex;align-items:center;gap:6px;background:#f1f5f9;border-radius:6px;padding:5px 10px;font-size:12px;font-weight:500">
              ${a.profiles?escH(`${a.profiles.first_name} ${a.profiles.last_name}`):'—'}
              ${canManage?`<button onclick="window.Leads.removeAssignee('${a.id}')" style="background:none;border:none;cursor:pointer;color:#9ca3af;font-size:14px;padding:0;line-height:1">×</button>`:''}
            </div>`).join('')}
      </div>
    </div>

    <!-- Tabs: merged info + scope + activity + tasks -->
    <div class="tab-bar">
      <button class="tab-btn active" id="lt-info" onclick="window.Leads.showLTab('info')">Lead Info & Scope</button>
      <button class="tab-btn" id="lt-activity" onclick="window.Leads.showLTab('activity')">Activity</button>
      <button class="tab-btn" id="lt-tasks" onclick="window.Leads.showLTab('tasks')">Tasks</button>
    </div>

    <div class="tab-panel active" id="lp-info">${_infoScopeTab()}</div>
    <div class="tab-panel" id="lp-activity">${_activityShell()}</div>
    <div class="tab-panel" id="lp-tasks">${_tasksShell()}</div>

    <!-- Assign modal -->
    <div class="modal-overlay" id="assign-modal">
      <div class="modal" style="max-width:400px">
        <div class="modal-header"><div class="modal-title">Assign Team Member</div>
          <button class="modal-close" onclick="document.getElementById('assign-modal').classList.remove('open')">✕</button></div>
        <div class="form-field" style="margin-bottom:14px"><label class="form-label">Team Member</label>
          <select class="form-select" id="assign-user-sel">
            <option value="">— Select —</option>
            ${_allUsers.filter(u=>!(_currentLead.lead_assignments||[]).find(a=>a.user_id===u.id)).map(u=>`<option value="${u.id}">${escH(u.first_name)} ${escH(u.last_name)} (${escH(u.role)})</option>`).join('')}
          </select></div>
        <div style="display:flex;gap:10px;justify-content:flex-end">
          <button class="btn" onclick="document.getElementById('assign-modal').classList.remove('open')">Cancel</button>
          <button class="btn btn-primary" onclick="window.Leads.doAssign()">Assign</button>
        </div>
      </div>
    </div>`;

  _loadActivity();
  _loadLeadTasks();
}

// ── MERGED INFO + SCOPE TAB ──────────────────────────────────

function _infoScopeTab() {
  const l = _currentLead;
  const schedule = l.schedule || {};
  const wallSpecs = Array.isArray(l.wall_specs) ? l.wall_specs : [];
  const services = Array.isArray(l.additional_services) ? l.additional_services : [];

  const fi = (id, label, val, type='text', ph='') =>
    `<div class="form-field"><label class="form-label">${label}</label>
      <input class="form-input" type="${type}" placeholder="${ph}" value="${escH(String(val||''))}"
        onchange="window.Leads.saveField('${id}',this.value)"></div>`;

  const fsel = (id, label, opts, val) =>
    `<div class="form-field"><label class="form-label">${label}</label>
      <select class="form-select" onchange="window.Leads.saveField('${id}',this.value)">
        <option value="">— Select —</option>
        ${opts.map(o=>`<option value="${o}" ${val===o?'selected':''}>${o}</option>`).join('')}
      </select></div>`;

  return `<div style="display:flex;flex-direction:column;gap:16px">

    <!-- Contact Info -->
    <div class="card">
      <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;margin-bottom:12px">Contact Information</div>
      <div class="form-grid form-grid-2" style="gap:10px">
        ${fi('first_name','First Name',l.first_name)}
        ${fi('last_name','Last Name',l.last_name)}
        ${fi('email','Email',l.email,'email')}
        ${fi('phone','Phone',l.phone,'tel')}
        <div class="form-field" style="grid-column:1/-1"><label class="form-label">Company</label>
          <input class="form-input" value="${escH(l.company||'')}" onchange="window.Leads.saveField('company',this.value)"></div>
        ${fi('event_type','Event Type',l.event_type,'text','Conference, Concert...')}
        ${fi('event_date','Event Date',l.event_date,'date')}
        ${fi('venue_name','Venue Name',l.venue_name,'text','Baltimore Convention Center')}
        ${fi('venue_city','Venue City',l.venue_city,'text','Baltimore')}
        ${fi('venue_state','Venue State',l.venue_state,'text','MD')}
        ${fsel('environment','Environment',[['indoor','Indoor'],['outdoor','Outdoor'],['unknown','Unknown']].map(([v,lbl])=>v),l.environment||'indoor')}
        ${fi('wall_width_ft','Approx. Width (ft)',l.wall_width_ft,'number')}
        ${fi('wall_height_ft','Approx. Height (ft)',l.wall_height_ft,'number')}
        <div class="form-field"><label class="form-label">Budget Range</label>
          <select class="form-select" onchange="window.Leads.saveField('budget_range',this.value)">
            ${['','Under $5k','$5k–$10k','$10k–$25k','$25k–$50k','$50k–$100k','$100k+','Unknown'].map(b=>`<option value="${b}" ${l.budget_range===b?'selected':''}>${b||'— Not specified —'}</option>`).join('')}
          </select></div>
        <div class="form-field"><label class="form-label">Source</label>
          <select class="form-select" onchange="window.Leads.saveField('source',this.value)">
            ${[['website','Website'],['referral','Referral'],['social','Social Media'],['cold_outreach','Cold Outreach'],['repeat_client','Repeat Client'],['other','Other']].map(([v,lbl])=>`<option value="${v}" ${l.source===v?'selected':''}>${lbl}</option>`).join('')}
          </select></div>
        <div class="form-field" style="grid-column:1/-1"><label class="form-label">Notes</label>
          <textarea class="form-input form-textarea" onchange="window.Leads.saveField('notes',this.value)">${escH(l.notes||'')}</textarea></div>
      </div>
      <div id="info-save-msg" class="mok" style="margin-top:8px"></div>
    </div>

    <!-- Schedule -->
    <div class="card">
      <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;margin-bottom:12px">Event Schedule</div>
      <div style="background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px;padding:14px;margin-bottom:10px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--color-muted);margin-bottom:8px">🚛 Load In</div>
        <div class="form-grid form-grid-2" style="gap:10px">
          <div class="form-field"><label class="form-label">Date</label><input class="form-input" id="sc-lidate" type="date" value="${escH(schedule.loadIn?.date||'')}" onchange="window.Leads.saveSchedule()"></div>
          <div class="form-field"><label class="form-label">Time</label><input class="form-input" id="sc-litime" type="time" value="${escH(schedule.loadIn?.time||'')}" onchange="window.Leads.saveSchedule()"></div>
        </div>
      </div>
      <div style="background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px;padding:14px;margin-bottom:10px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--color-muted);margin-bottom:8px">🎬 Show Days</div>
        <div id="sc-showdays">${(schedule.showDays||[{date:'',startTime:'',endTime:''}]).map((sd,i)=>_showDayRow(sd,i)).join('')}</div>
        <button class="btn" style="margin-top:8px;font-size:12px" onclick="window.Leads.addShowDay()">+ Add Show Day</button>
      </div>
      <div style="background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px;padding:14px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--color-muted);margin-bottom:8px">🚛 Load Out</div>
        <div class="form-grid form-grid-2" style="gap:10px">
          <div class="form-field"><label class="form-label">Date</label><input class="form-input" id="sc-lodate" type="date" value="${escH(schedule.loadOut?.date||'')}" onchange="window.Leads.saveSchedule()"></div>
          <div class="form-field"><label class="form-label">Time</label><input class="form-input" id="sc-lotime" type="time" value="${escH(schedule.loadOut?.time||'')}" onchange="window.Leads.saveSchedule()"></div>
        </div>
      </div>
    </div>

    <!-- Wall Specs -->
    <div class="card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
        <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700">Wall Specifications</div>
        <button class="btn" style="font-size:12px" onclick="window.Leads.addWallSpec()">+ Add Wall</button>
      </div>
      <div id="sc-walls">${wallSpecs.length ? wallSpecs.map((w,i)=>_wallRow(w,i)).join('') : _wallRow({width:'',height:'',qty:1},0)}</div>
    </div>

    <!-- Support & Rigging -->
    <div class="card">
      <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;margin-bottom:12px">Support & Rigging</div>
      <div class="form-grid form-grid-2" style="gap:12px">
        <div class="form-field"><label class="form-label">Support Method</label>
          <select class="form-select" onchange="window.Leads.saveScopeField('support_method',this.value)">
            <option value="">— Select —</option>
            ${SUPPORT_METHODS.map(m=>`<option value="${m}" ${l.support_method===m?'selected':''}>${m}</option>`).join('')}
          </select></div>
        <div class="form-field"><label class="form-label">Rigging Responsibility</label>
          <select class="form-select" onchange="window.Leads.saveScopeField('rigging_responsibility',this.value)">
            <option value="">— Select —</option>
            ${RIGGING_OPTIONS.map(r=>`<option value="${r}" ${l.rigging_responsibility===r?'selected':''}>${r}</option>`).join('')}
          </select></div>
      </div>
    </div>

    <!-- Additional Services -->
    <div class="card">
      <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;margin-bottom:12px">Additional Services</div>
      <div class="form-field">
        <label class="form-label">Services Needed</label>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px">
          ${ADDITIONAL_SERVICES.map(s=>`
            <label style="display:flex;align-items:center;gap:6px;background:${services.includes(s)?'#dbeafe':'#f9fafb'};border:1.5px solid ${services.includes(s)?'#2563eb':'var(--color-border-light)'};border-radius:6px;padding:6px 12px;cursor:pointer;font-size:12px;font-weight:500;transition:all .1s">
              <input type="checkbox" ${services.includes(s)?'checked':''} onchange="window.Leads.toggleService(this,'${s}')">
              ${s}
            </label>`).join('')}
        </div>
      </div>
    </div>

    <!-- Scope Notes -->
    <div class="card">
      <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;margin-bottom:12px">Scope Notes</div>
      <textarea class="form-input form-textarea" rows="4"
        placeholder="Additional scope details, open questions, special requirements..."
        onchange="window.Leads.saveScopeField('scope_notes',this.value)">${escH(l.scope_notes||'')}</textarea>
    </div>

    <div id="scope-save-msg" class="mok"></div>
  </div>`;
}

function _showDayRow(sd, i) {
  return `<div class="sd-row rg" style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:8px;align-items:end;margin-bottom:8px">
    <div><label class="form-label">Date</label><input class="form-input sd-date" type="date" value="${escH(sd.date||'')}" onchange="window.Leads.saveSchedule()"></div>
    <div><label class="form-label">Start</label><input class="form-input sd-start" type="time" value="${escH(sd.startTime||'')}" onchange="window.Leads.saveSchedule()"></div>
    <div><label class="form-label">End</label><input class="form-input sd-end" type="time" value="${escH(sd.endTime||'')}" onchange="window.Leads.saveSchedule()"></div>
    <div style="padding-top:18px"><button class="btn btn-danger" style="padding:7px 9px" onclick="window.Leads.removeShowDay(${i})">✕</button></div>
  </div>`;
}

function _wallRow(w, i) {
  return `<div style="background:#f9fafb;border:1.5px solid var(--color-border-light);border-radius:8px;padding:14px;margin-bottom:8px">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
      <span style="font-weight:600;font-size:13px">Wall ${i+1}</span>
      ${i>0?`<button class="btn btn-danger" style="font-size:11px;padding:4px 9px" onclick="window.Leads.removeWallSpec(${i})">Remove</button>`:''}
    </div>
    <div class="form-grid form-grid-3" style="gap:10px">
      <div class="form-field"><label class="form-label">Width (ft)</label><input class="form-input wall-w" type="number" step="0.5" value="${w.width||''}" onchange="window.Leads.saveWallSpecs()"></div>
      <div class="form-field"><label class="form-label">Height (ft)</label><input class="form-input wall-h" type="number" step="0.5" value="${w.height||''}" onchange="window.Leads.saveWallSpecs()"></div>
      <div class="form-field"><label class="form-label">Qty</label><input class="form-input wall-qty" type="number" min="1" value="${w.qty||1}" onchange="window.Leads.saveWallSpecs()"></div>
    </div>
  </div>`;
}

// ── ACTIVITY TAB ─────────────────────────────────────────────

function _activityShell() {
  return `
    <div class="card" style="margin-bottom:14px">
      <div style="font-family:'Barlow',sans-serif;font-size:14px;font-weight:700;margin-bottom:12px">Log Activity</div>
      <select class="form-select" id="act-type" style="max-width:200px;margin-bottom:8px">
        <option value="note">📝 Note</option>
        <option value="call">📞 Call</option>
        <option value="email">✉ Email</option>
        <option value="meeting">🤝 Meeting</option>
      </select>
      <textarea class="form-input form-textarea" id="act-body" placeholder="What happened?" rows="3"></textarea>
      <button class="btn btn-primary" style="margin-top:10px" onclick="window.Leads.logAct()">Log Activity</button>
    </div>
    <div id="activity-tl"></div>`;
}

async function _loadActivity() {
  const el = document.getElementById('activity-tl'); if (!el) return;
  const { data: acts } = await supabase.from('lead_activity')
    .select('*,profiles!lead_activity_performed_by_fkey(first_name,last_name)')
    .eq('lead_id', _currentLead.id).order('created_at', { ascending: false });
  const icons = { note:'📝', call:'📞', email:'✉', meeting:'🤝' };
  el.innerHTML = !acts?.length
    ? `<div class="empty-state" style="padding:30px"><div class="empty-title">No activity yet</div></div>`
    : `<div style="display:flex;flex-direction:column;gap:8px">${acts.map(a=>`
        <div style="background:#fff;border:1.5px solid var(--color-border-light);border-radius:8px;padding:12px 14px;display:flex;gap:12px">
          <div style="font-size:20px;flex-shrink:0">${icons[a.type]||'📝'}</div>
          <div style="flex:1">
            <div style="font-size:13px;line-height:1.6">${escH(a.body)}</div>
            <div class="text-small text-muted" style="margin-top:4px">${a.profiles?escH(`${a.profiles.first_name} ${a.profiles.last_name} · `):''}${new Date(a.created_at).toLocaleString()}</div>
          </div>
        </div>`).join('')}</div>`;
}

async function logAct() {
  const type = document.getElementById('act-type')?.value||'note';
  const body = document.getElementById('act-body')?.value.trim();
  if (!body) { showToast('Please enter activity details.','error'); return; }
  await supabase.from('lead_activity').insert({ lead_id:_currentLead.id, type, body, performed_by:getProfile().id });
  document.getElementById('act-body').value = '';
  showToast('Logged!','success'); _loadActivity();
}

// ── TASKS TAB ────────────────────────────────────────────────

function _tasksShell() {
  return `<div style="margin-bottom:12px"><button class="btn-add" onclick="window.Leads.addTask()">+ Add Task</button></div>
    <div id="lead-tasks-wrap"><div class="loading-state" style="padding:20px"><div class="spinner"></div></div></div>`;
}

async function _loadLeadTasks() {
  const el = document.getElementById('lead-tasks-wrap'); if (!el) return;
  const { data: tasks } = await supabase.from('tasks')
    .select('*,profiles!tasks_assigned_to_fkey(first_name,last_name)')
    .ilike('description', `%lead:${_currentLead.id}%`)
    .order('due_date', { ascending: true, nullsFirst: false });
  const pc = { low:'#6b7280', medium:'#2563eb', high:'#d97706', urgent:'#dc2626' };
  const sl = { todo:'To Do', in_progress:'In Progress', review:'Review', done:'Done' };
  el.innerHTML = !tasks?.length
    ? `<div class="empty-state" style="padding:30px"><div class="empty-title">No tasks yet</div></div>`
    : `<div class="table-wrap"><table class="data-table">
        <thead><tr><th>Task</th><th>Priority</th><th>Status</th><th>Assigned</th><th>Due</th><th></th></tr></thead>
        <tbody>${tasks.map(t=>`<tr>
          <td><strong>${escH(t.title)}</strong></td>
          <td><span style="color:${pc[t.priority]||'#6b7280'};font-weight:600;font-size:11px;text-transform:uppercase">${t.priority}</span></td>
          <td><span class="tag ${t.status==='done'?'tag-green':t.status==='in_progress'?'tag-blue':'tag-gray'}">${sl[t.status]||t.status}</span></td>
          <td class="text-small">${t.profiles?escH(`${t.profiles.first_name} ${t.profiles.last_name}`):'—'}</td>
          <td class="text-small">${t.due_date?fmtDate(t.due_date):'—'}</td>
          <td style="display:flex;gap:4px">
            <button class="btn" style="font-size:11px;padding:3px 8px"
              onclick="window.navigateTo('tasks');setTimeout(()=>window.Tasks?.openTask?.('${t.id}'),300)">Open</button>
            ${t.status!=='done'?`<button class="btn btn-green" style="font-size:11px;padding:3px 8px" onclick="window.Leads.markDone('${t.id}')">✓</button>`:''}
          </td>
        </tr>`).join('')}</tbody>
      </table></div>`;
}

async function addTask() {
  const m = document.createElement('div'); m.className = 'modal-overlay open';
  m.innerHTML = `<div class="modal" style="max-width:500px">
    <div class="modal-header"><div class="modal-title">Add Task</div>
      <button class="modal-close" onclick="this.closest('.modal-overlay').remove()">✕</button></div>
    <div class="form-field" style="margin-bottom:12px"><label class="form-label">Title *</label>
      <input class="form-input" id="ft-title" placeholder="e.g. Call back to discuss pricing"></div>
    <div class="form-field" style="margin-bottom:12px"><label class="form-label">Description</label>
      <textarea class="form-input form-textarea" id="ft-desc" rows="2" placeholder="More details..."></textarea></div>
    <div class="form-grid form-grid-2" style="gap:10px;margin-bottom:12px">
      <div class="form-field"><label class="form-label">Assigned To</label>
        <select class="form-select" id="ft-asgn">
          <option value="${getProfile()?.id}">${escH(getProfile()?.first_name||'Me')}</option>
          ${_allUsers.filter(u=>u.id!==getProfile()?.id).map(u=>`<option value="${u.id}">${escH(u.first_name)} ${escH(u.last_name)}</option>`).join('')}
        </select></div>
      <div class="form-field"><label class="form-label">Priority</label>
        <select class="form-select" id="ft-pri">
          <option value="low">Low</option><option value="medium" selected>Medium</option>
          <option value="high">High</option><option value="urgent">Urgent</option>
        </select></div>
      <div class="form-field"><label class="form-label">Due Date</label><input class="form-input" id="ft-due" type="date"></div>
      <div class="form-field"><label class="form-label">Status</label>
        <select class="form-select" id="ft-status">
          <option value="todo">To Do</option>
          <option value="in_progress">In Progress</option>
          <option value="review">Review</option>
          <option value="done">Done</option>
        </select></div>
    </div>
    <div style="display:flex;gap:10px;justify-content:flex-end">
      <button class="btn" onclick="this.closest('.modal-overlay').remove()">Cancel</button>
      <button class="btn btn-primary" onclick="window.Leads._doAddTask(this)">Add Task</button>
    </div>
  </div>`;
  document.body.appendChild(m);
}

async function _doAddTask(btn) {
  const title = document.getElementById('ft-title')?.value.trim();
  if (!title) { showToast('Title required.','error'); return; }
  const desc = document.getElementById('ft-desc')?.value.trim();
  await supabase.from('tasks').insert({
    title,
    description: `lead:${_currentLead.id}${desc?'\n'+desc:''}`,
    due_date: document.getElementById('ft-due')?.value||null,
    priority: document.getElementById('ft-pri')?.value||'medium',
    status: document.getElementById('ft-status')?.value||'todo',
    assigned_to: document.getElementById('ft-asgn')?.value||getProfile().id,
    created_by: getProfile().id,
  });
  btn.closest('.modal-overlay').remove();
  showToast('Task added!','success'); _loadLeadTasks();
}

async function markDone(id) {
  await supabase.from('tasks').update({ status:'done', completed_at:new Date().toISOString() }).eq('id', id);
  showToast('Done!','success'); _loadLeadTasks();
}

function showLTab(name) {
  ['info','activity','tasks'].forEach(t => {
    document.getElementById('lt-'+t)?.classList.toggle('active', t===name);
    document.getElementById('lp-'+t)?.classList.toggle('active', t===name);
  });
  if (name==='tasks') _loadLeadTasks();
}

// ── FIELD SAVES ──────────────────────────────────────────────

async function saveField(field, value) {
  await supabase.from('leads').update({ [field]: value||null }).eq('id', _currentLead.id);
  _currentLead[field] = value;
  _msg('info-save-msg','✓ Saved'); setTimeout(()=>{const el=document.getElementById('info-save-msg');if(el)el.textContent='';},2000);
}

async function saveScopeField(field, value) {
  await supabase.from('leads').update({ [field]: value }).eq('id', _currentLead.id);
  _currentLead[field] = value;
  _msg('scope-save-msg','✓ Saved'); setTimeout(()=>{const el=document.getElementById('scope-save-msg');if(el)el.textContent='';},2000);
}

async function saveSchedule() {
  const rows = document.querySelectorAll('.sd-row');
  const showDays = [...rows].map(r=>({ date:r.querySelector('.sd-date')?.value||'', startTime:r.querySelector('.sd-start')?.value||'', endTime:r.querySelector('.sd-end')?.value||'' }));
  const schedule = { loadIn:{date:_v('sc-lidate'),time:_v('sc-litime')}, showDays, loadOut:{date:_v('sc-lodate'),time:_v('sc-lotime')} };
  await supabase.from('leads').update({ schedule }).eq('id', _currentLead.id);
  _currentLead.schedule = schedule;
}

function addShowDay() {
  const rows = document.querySelectorAll('.sd-row');
  const days = [...rows].map(r=>({date:r.querySelector('.sd-date')?.value||'',startTime:r.querySelector('.sd-start')?.value||'',endTime:r.querySelector('.sd-end')?.value||''}));
  days.push({date:'',startTime:'',endTime:''});
  document.getElementById('sc-showdays').innerHTML = days.map((sd,i)=>_showDayRow(sd,i)).join('');
}

function removeShowDay(i) {
  const rows = document.querySelectorAll('.sd-row');
  let days = [...rows].map(r=>({date:r.querySelector('.sd-date')?.value||'',startTime:r.querySelector('.sd-start')?.value||'',endTime:r.querySelector('.sd-end')?.value||''}));
  if(days.length<=1)return; days.splice(i,1);
  document.getElementById('sc-showdays').innerHTML = days.map((sd,idx)=>_showDayRow(sd,idx)).join('');
  saveSchedule();
}

async function saveWallSpecs() {
  const walls = [...document.querySelectorAll('#sc-walls > div')].map(el=>({
    width:parseFloat(el.querySelector('.wall-w')?.value)||0,
    height:parseFloat(el.querySelector('.wall-h')?.value)||0,
    qty:parseInt(el.querySelector('.wall-qty')?.value)||1,
  })).filter(w=>w.width||w.height);
  await supabase.from('leads').update({wall_specs:walls}).eq('id',_currentLead.id);
  _currentLead.wall_specs=walls;
}

function addWallSpec() {
  const els = document.querySelectorAll('#sc-walls > div');
  const walls = [...els].map(el=>({width:el.querySelector('.wall-w')?.value||'',height:el.querySelector('.wall-h')?.value||'',qty:el.querySelector('.wall-qty')?.value||1}));
  walls.push({width:'',height:'',qty:1});
  document.getElementById('sc-walls').innerHTML = walls.map((w,i)=>_wallRow(w,i)).join('');
}

function removeWallSpec(i) {
  const els = document.querySelectorAll('#sc-walls > div');
  let walls = [...els].map(el=>({width:el.querySelector('.wall-w')?.value||'',height:el.querySelector('.wall-h')?.value||'',qty:el.querySelector('.wall-qty')?.value||1}));
  if(walls.length<=1)return; walls.splice(i,1);
  document.getElementById('sc-walls').innerHTML = walls.map((w,idx)=>_wallRow(w,idx)).join('');
  saveWallSpecs();
}

async function toggleService(cb, svc) {
  const services = Array.isArray(_currentLead.additional_services)?[..._currentLead.additional_services]:[];
  const idx = services.indexOf(svc);
  if(idx>=0) services.splice(idx,1); else services.push(svc);
  cb.closest('label').style.background = services.includes(svc)?'#dbeafe':'#f9fafb';
  cb.closest('label').style.borderColor = services.includes(svc)?'#2563eb':'var(--color-border-light)';
  await supabase.from('leads').update({additional_services:services}).eq('id',_currentLead.id);
  _currentLead.additional_services=services;
}

// ── STATUS + DUE DATE ────────────────────────────────────────

async function _confirmedLeadUpdate(id,changes) {
 const {data,error}=await supabase.from('leads').update(changes).eq('id',id).select('id,'+Object.keys(changes).join(','));
 if(error||data?.length!==1||data[0].id!==id||Object.entries(changes).some(([k,v])=>data[0][k]!==v))throw Error('Lead change not confirmed');
 if(_currentLead?.id===id)Object.assign(_currentLead,changes);
}
async function updateStatus(id,status) {
 if(!STATUSES.some(s=>s.key===status)){showToast('Invalid lead status.','error');return;}
 try{await _confirmedLeadUpdate(id,{status});showToast(`Status: ${status}`,'success');}
 catch{showToast('Lead status was not confirmed.','error');}
}
async function updateDueDate(id,date) {
 try{await _confirmedLeadUpdate(id,{due_date:date||null});showToast('Due date updated.','success');}
 catch{showToast('Due date was not confirmed.','error');}
}

// ── ASSIGNEES ────────────────────────────────────────────────

function openAssign() { document.getElementById('assign-modal').classList.add('open'); }

async function doAssign() {
  const userId = document.getElementById('assign-user-sel')?.value;
  if(!userId){showToast('Select a user.','error');return;}
  const {error}=await supabase.from('lead_assignments').insert({lead_id:_currentLead.id,user_id:userId,assigned_by:getProfile().id});
  if(error){
    if(error.code==='23505'){showToast('Already assigned.','error');}
    else{showToast(`Failed: ${error.message}`,'error');}
    return;
  }
  document.getElementById('assign-modal').classList.remove('open');
  showToast('Assigned!','success');
  const lead=await _fetchLead(_currentLead.id); _currentLead=lead;
  _renderLeadDetail(document.getElementById('main-content'));
}

async function removeAssignee(assignmentId) {
  await supabase.from('lead_assignments').delete().eq('id',assignmentId);
  showToast('Removed.','success');
  const lead=await _fetchLead(_currentLead.id); _currentLead=lead;
  _renderLeadDetail(document.getElementById('main-content'));
}

// ── CONVERT TO PROPOSAL ──────────────────────────────────────

const _leadConversions=new Map();
async function convertToProposal(leadId) {
  const prior=_leadConversions.get(leadId);
  if(prior && prior.state!=='opened'){showToast('This lead handoff is already running or needs reconciliation. Check its contact and proposal before starting again.','error');return;}
  _leadConversions.set(leadId,{state:'loading'});
  let savedContact=null;
  try {
    const l=_currentLead?.id===leadId?_currentLead:await _fetchLead(leadId);
    if(!l)throw new Error('Lead unavailable');
    if(!confirm('Open a proposal draft for this lead?')){_leadConversions.delete(leadId);return;}
    let contactId=l.contact_id;
    if(!contactId){
      _leadConversions.set(leadId,{state:'saving-contact'});
      const result=await supabase.from('contacts').insert({company_name:l.company||`${l.first_name||''} ${l.last_name||''}`.trim(),
        contact_name:`${l.first_name||''} ${l.last_name||''}`.trim(),email:l.email||'',phone:l.phone||'',types:['client'],created_by:getProfile().id}).select().single();
      if(result?.error){_leadConversions.delete(leadId);throw new Error('Contact denied');}
      if(!result?.data?.id)throw new Error('Contact uncertain');
      contactId=result.data.id;savedContact=contactId;_leadConversions.set(leadId,{state:'linking',contactId});
      const linked=await supabase.from('leads').update({contact_id:contactId}).eq('id',leadId).select('id,contact_id');
      if(linked?.error || linked?.data?.length!==1 || linked.data[0].id!==leadId || linked.data[0].contact_id!==contactId)throw new Error('Contact link unconfirmed');
      if(_currentLead?.id===leadId)_currentLead.contact_id=contactId;
    }
    const walls=l.wall_specs?.length ? l.wall_specs :
      l.wall_width_ft && l.wall_height_ft ? [{width:l.wall_width_ft,height:l.wall_height_ft,qty:1}] : [];
    const schedule={...l.schedule};
    if(!schedule.showDays?.length && l.event_date)schedule.showDays=[{date:l.event_date}];
    sessionStorage.setItem('proposal_from_lead',JSON.stringify({client_id:contactId,autoEquipmentTitle:!l.event_type,title:`${l.company||[l.first_name,l.last_name].filter(Boolean).join(' ')} — ${l.event_type||'LED Wall'} Proposal`,
      jobsite_city:l.venue_city||'',jobsite_state:l.venue_state||'',venue_name:l.venue_name||'',event_date:l.event_date||'',
      wall_specs:walls,environment:l.environment||'indoor',support_method:l.support_method||'',rigging_responsibility:l.rigging_responsibility||'',
      additional_services:l.additional_services||[],scope_notes:l.scope_notes||'',schedule,lead_id:leadId,actor_id:getProfile().id}));
    _leadConversions.set(leadId,{state:'opened',contactId});
    try{await logActivity('lead',leadId,'proposal_draft_opened',{contact_id:contactId});}catch{showToast('Draft ready; activity logging was not confirmed.','error');}
    showToast('Opening proposal draft. Review qualification, scope and pricing before approval.','success');
    window.navigateTo('proposals');
  } catch {
    showToast(savedContact?`Contact ${savedContact} was created, but the lead handoff was not completed. Reconcile that contact before trying again.`:'Lead handoff was not confirmed. Check Contacts and Proposals before retrying.','error');
  }
}

// ============================================================
// HELPERS
// ============================================================

const _v=id=>document.getElementById(id)?.value?.trim()||'';
function _msg(id,msg,err=false){const el=document.getElementById(id);if(!el)return;el.textContent=msg;el.style.color=err?'var(--color-danger)':'var(--color-ok)';}
function escH(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function fmtDate(d){if(!d)return'';return new Date(d+'T00:00:00').toLocaleDateString();}
function showToast(msg,type='success'){window.showToast?.(msg,type);}

// ============================================================
// GLOBAL EXPOSURE
// ============================================================

window.Leads = {
  openAdd, saveLead, openLead, deleteLead,
  setBoardView, showLTab,
  saveField, saveScopeField, saveSchedule, saveWallSpecs,
  addShowDay, removeShowDay, addWallSpec, removeWallSpec, toggleService,
  openAssign, doAssign, removeAssignee,
  logAct, addTask, _doAddTask, markDone,
  updateStatus, updateDueDate, convertToProposal,
  _showOverdue,
};
