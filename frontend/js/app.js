/**
 * Ito Merchandising App — Main application controller.
 * 4-Step Visit Workflow (v2).
 */

document.addEventListener('DOMContentLoaded', async () => {
  if (!isLoggedIn()) {
    showLogin();
    return;
  }
  // Photos need the login cookie (browsers that logged in before it existed get it here),
  // and an account with a temporary password must choose its own first.
  let mustChange = false;
  try {
    mustChange = (await apiPost('/auth/session', {})).must_change_password;
  } catch (err) { /* offline or server down: carry on with what we have */ }
  if (mustChange) showPasswordChange(true);
  else showApp();
});

// ── Toast notification ──────────────────────────────────────────────────
function toast(msg, duration = 3000) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

// ── Login ───────────────────────────────────────────────────────────────
function showLogin() {
  document.getElementById('app').style.display = 'none';
  document.getElementById('login-page').style.display = 'flex';
}

async function handleLogin(e) {
  e.preventDefault();
  const username = document.getElementById('login-user').value;
  const password = document.getElementById('login-pass').value;
  const btn = e.target.querySelector('button');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';
  try {
    const data = await apiPost('/auth/login', { username, password });
    setAuth(data);
    if (data.must_change_password) showPasswordChange(true, password);
    else showApp();
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Iniciar Sesión';
  }
}

async function handleLogout() {
  const waiting = await Outbox.pendingCount().catch(() => 0);
  if (waiting && !confirm(`Hay ${waiting} cambio(s) de visitas que aún no se han subido.\n\nSe quedan guardados en este teléfono y se subirán cuando vuelva a entrar con su usuario. ¿Salir?`)) return;
  apiPost('/auth/logout', {}).catch(() => {});
  clearAuth();
  document.getElementById('pwchange-card').style.display = 'none';
  document.querySelector('#login-page form.login-card').style.display = '';
  showLogin();
}

// ── Password change (required after a temporary password, or by tapping your name) ──
let passwordChangeRequired = false;

function showPasswordChange(required, currentPassword = '') {
  passwordChangeRequired = required;
  document.getElementById('app').style.display = 'none';
  document.getElementById('login-page').style.display = 'flex';
  document.querySelector('#login-page form.login-card').style.display = 'none';
  const card = document.getElementById('pwchange-card');
  card.reset();
  card.style.display = '';
  document.getElementById('pwchange-intro').textContent = required
    ? 'Por seguridad, cambie la contraseña temporal antes de continuar.'
    : 'Cambie su contraseña.';
  document.getElementById('pwchange-cancel').textContent = required ? 'Salir' : 'Cancelar';
  document.getElementById('pw-current').value = currentPassword;
  document.getElementById(currentPassword ? 'pw-new' : 'pw-current').focus();
}

function cancelPasswordChange() {
  if (passwordChangeRequired) { handleLogout(); return; }
  document.getElementById('pwchange-card').style.display = 'none';
  document.querySelector('#login-page form.login-card').style.display = '';
  showApp();
}

async function handlePasswordChange(e) {
  e.preventDefault();
  const current = document.getElementById('pw-current').value;
  const next = document.getElementById('pw-new').value;
  if (next !== document.getElementById('pw-confirm').value) {
    toast('Las contraseñas nuevas no coinciden');
    return;
  }
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    await apiPost('/auth/change-password', { current_password: current, new_password: next });
    toast('Contraseña actualizada');
    passwordChangeRequired = false;
    document.getElementById('pwchange-card').style.display = 'none';
    document.querySelector('#login-page form.login-card').style.display = '';
    showApp();
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
}

// ── App shell ───────────────────────────────────────────────────────────
function showApp() {
  document.getElementById('login-page').style.display = 'none';
  document.getElementById('app').style.display = 'block';
  document.getElementById('header-name').textContent = getUserName();
  // Send whatever is waiting in the phone's outbox
  Outbox.refreshState().then(() => Outbox.kick()).catch(err => console.error('outbox', err));

  const isAdmin = getUserRole() === 'admin';

  // Show admin-only tabs (Por Ruta, Dashboard, Admin)
  const navDashboard = document.getElementById('nav-dashboard');
  const navAdmin = document.getElementById('nav-admin');
  const navChat = document.getElementById('nav-chat');

  if (navDashboard) navDashboard.style.display = isAdmin ? 'block' : 'none';
  if (navAdmin) navAdmin.style.display = isAdmin ? 'block' : 'none';

  // Admins: the route map replaces the visit tab
  document.getElementById('nav-mapa').style.display = isAdmin ? 'block' : 'none';
  document.getElementById('nav-visit').style.display = isAdmin ? 'none' : 'block';
  // Everyone has the route chat tab
  if (navChat) navChat.style.display = 'block';
  refreshChatBadge();
  // Merchandisers get "Pendiente" (follow-ups); SKU approvals per store are for admins
  document.getElementById('nav-pendientes').style.display = !isAdmin ? 'block' : 'none';
  document.getElementById('nav-approvals').style.display = isAdmin ? 'block' : 'none';
  if (!isAdmin) refreshPendientesBadge();

  // Restore last active tab or default to 'visit'
  let lastTab = localStorage.getItem('activeTab') || 'visit';
  if ((lastTab === 'approvals' && !isAdmin) || (lastTab === 'pendientes' && isAdmin)) lastTab = 'visit';
  if (lastTab === 'route-history') lastTab = 'chat';
  if (isAdmin && lastTab === 'visit') lastTab = 'mapa';
  if (!isAdmin && lastTab === 'mapa') lastTab = 'visit';
  navigateTo(lastTab);
}

// ── Navigation ──────────────────────────────────────────────────────────
function navigateTo(page) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-tabs button').forEach(b => b.classList.remove('active'));

  const pageEl = document.getElementById(`page-${page}`);
  const tabEl = document.querySelector(`[data-page="${page}"]`);
  if (pageEl) pageEl.classList.add('active');
  if (tabEl) tabEl.classList.add('active');

  // Remember active tab for page refresh
  localStorage.setItem('activeTab', page);

  switch (page) {
    case 'visit': loadVisitPage(); break;
    case 'chat': loadChatPage(); break;
    case 'dashboard': loadDashboardPage(); break;
    case 'approvals': loadApprovalsPage(); break;
    case 'pendientes': loadPendientesPage(); break;
    case 'mapa': loadMapaPage(); break;
    case 'admin': loadAdminPage(); break;
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ═══ STORE VISIT — 4-Step Workflow (v2) ═══════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════

// Section definitions for the 3-area workflow
const SECTIONS = ['produce', 'provisiones', 'congelados'];
const SECTION_LABELS = {
  produce: 'Produce',
  provisiones: 'Provisiones',
  congelados: 'Congelados',
};

let visitState = {
  step: 0,
  visitKey: null,            // the visit's id on this phone (works before the server has it)
  visitId: null,             // the server's id, once known
  storeId: null,
  storeName: '',
  approvedSkus: [],          // All approved SKUs for the store
  skusBySection: {},         // { section: [skus] }
  skuActions: {},            // { skuId: Set of actions }
  ordenQuantities: {},       // { skuId: quantity } for orden actions
  // Per-section state
  selectedSkus: {            // { section: Set of skuIds }
    produce: new Set(),
    provisiones: new Set(),
    congelados: new Set(),
  },
  gondolaGroups: {           // { section: Array of groups }
    produce: [],
    provisiones: [],
    congelados: [],
  },
  // Per-section conditions
  sectionConditions: {
    produce: { prices: null, pop: null, presentable: null, gondola_space: null, notes: '' },
    provisiones: { prices: null, pop: null, presentable: null, gondola_space: null, notes: '' },
    congelados: { prices: null, pop: null, presentable: null, gondola_space: null, notes: '' },
  },
  photos: { arrival: null },
  gps: { lat: null, lng: null, accuracy: null },
};

function resetVisitState() {
  visitState = {
    step: 0,
    visitKey: null,
    visitId: null,
    storeId: null,
    storeName: '',
    approvedSkus: [],
    skusBySection: {},
    skuActions: {},
    ordenQuantities: {},
    selectedSkus: {
      produce: new Set(),
      provisiones: new Set(),
      congelados: new Set(),
    },
    gondolaGroups: {
      produce: [],
      provisiones: [],
      congelados: [],
    },
    sectionConditions: {
      produce: { prices: null, pop: null, presentable: null, gondola_space: null, notes: '' },
      provisiones: { prices: null, pop: null, presentable: null, gondola_space: null, notes: '' },
      congelados: { prices: null, pop: null, presentable: null, gondola_space: null, notes: '' },
    },
    photos: { arrival: null },
    gps: { lat: null, lng: null, accuracy: null },
    readOnly: false,  // a submitted visit being reviewed (Atrás from the messages screen)
  };
  clearSavedVisitProgress();
}

// ── Visit State Persistence ─────────────────────────────────────────────────

// A change of the current visit, saved in the phone's outbox and sent when there's signal.
// path is relative to the visit, e.g. '/sku-report'.
function visitOp(op) {
  return Outbox.enqueue({ ...op, visitKey: visitState.visitKey, path: `/visits/{visit}${op.path}` });
}

// The sections' reports (counts, marks, góndolas), as plain JSON for saving on the phone.
function serializeReports() {
  return Object.fromEntries(Object.entries(skuReport.bySegment).map(([seg, r]) => [seg, {
    ...r, notBought: [...r.notBought], agotado: [...(r.agotado || [])],
  }]));
}

function restoreReports(saved) {
  skuReport.bySegment = Object.fromEntries(Object.entries(saved || {}).map(([seg, r]) => [seg, {
    ...r, notBought: new Set(r.notBought), agotado: new Set(r.agotado),
  }]));
  skuReport.allLocal = !!saved && Object.keys(saved).length === SEGMENTS_ALL.length;
}

// Photos taken without signal are shown from the phone's copy (a page reload loses the old
// temporary links, so they're made again here).
async function rehydrateLocalPhotos() {
  for (const report of Object.values(skuReport.bySegment)) {
    for (const pair of report.pairs) {
      for (const kind of ['antes', 'despues']) {
        const photo = pair[kind];
        if (!photo) continue;
        const b = photo.blobId ? await Outbox.getBlob(photo.blobId) : null;
        if (b) photo.url = URL.createObjectURL(b.blob);
        else if (photo.serverUrl) photo.url = photo.serverUrl;
      }
    }
  }
}

function saveVisitProgress() {
  if (!visitState.visitKey || visitState.readOnly) return;

  const toSave = {
    visitState: {
      ...visitState,
      selectedSkus: {
        produce: Array.from(visitState.selectedSkus.produce),
        provisiones: Array.from(visitState.selectedSkus.provisiones),
        congelados: Array.from(visitState.selectedSkus.congelados),
      },
    },
    workflowState: workflowState,
    workItemConditions: workItemConditions,
    reports: serializeReports(),
    reportsLocal: !!skuReport.allLocal,
    timestamp: Date.now(),
  };
  localStorage.setItem('ito_visit_progress', JSON.stringify(toSave));
}

function getSavedVisitProgress() {
  try {
    const saved = localStorage.getItem('ito_visit_progress');
    if (!saved) return null;
    const data = JSON.parse(saved);
    // Expire after 36 hours (changes still waiting in the outbox are sent anyway)
    if (Date.now() - data.timestamp > 36 * 60 * 60 * 1000) {
      clearSavedVisitProgress();
      return null;
    }
    return data;
  } catch (e) {
    return null;
  }
}

function clearSavedVisitProgress() {
  localStorage.removeItem('ito_visit_progress');
}

function restoreVisitProgress(saved) {
  const vs = saved.visitState;
  visitState = {
    ...vs,
    selectedSkus: {
      produce: new Set(vs.selectedSkus.produce || []),
      provisiones: new Set(vs.selectedSkus.provisiones || []),
      congelados: new Set(vs.selectedSkus.congelados || []),
    },
  };
  workflowState = saved.workflowState || workflowState;
  workItemConditions = saved.workItemConditions || {};
  if (!visitState.visitKey && visitState.visitId) {  // saved by an older version of the app
    visitState.visitKey = `srv-${visitState.visitId}`;
    Outbox.mapVisit(visitState.visitKey, visitState.visitId);
  }
  restoreReports(saved.reports);
  skuReport.allLocal = !!saved.reportsLocal;
}

let allStores = [];

async function loadVisitPage() {
  // Load stores and today's route in parallel
  try {
    const [stores, todaysRoute] = await Promise.all([
      apiGet('/stores/'),
      apiGet('/routes/my-route/today').catch(() => null),
    ]);
    allStores = stores;
    renderTodaysRoute(todaysRoute);
    Outbox.refreshPack();  // keep the phone's copy of the day current
  } catch (err) {
    // No signal: use the day downloaded earlier
    const pack = await Outbox.pack();
    if (pack) {
      allStores = pack.stores;
      const today = new Date().toLocaleDateString('en-CA', { timeZone: PR_TIME_ZONE });
      renderTodaysRoute(pack.route_today?.date === today ? pack.route_today : null);
    } else {
      toast('Sin señal y sin datos guardados en el teléfono. Conéctese una vez para descargar la ruta.', 5000);
    }
  }

  // Check for saved progress
  const saved = getSavedVisitProgress();
  if (!(saved && (saved.visitState.visitKey || saved.visitState.visitId)) && await resumeUnsentCommunication()) return;
  if (saved && (saved.visitState.visitKey || saved.visitState.visitId)) {
    restoreVisitProgress(saved);
    await rehydrateLocalPhotos();
    if (visitState.step === 3 || visitState.step === 4) {
      enterSegment(workflowState.currentSegment || 'produce');
    } else {
      showStep(visitState.step);
    }

    // Restore UI elements based on state
    if (visitState.photos.arrival) {
      const arrivalPreview = document.getElementById('arrival-preview');
      if (arrivalPreview) {
        const src = String(visitState.photos.arrival);
        arrivalPreview.innerHTML = src.startsWith('/uploads/')
          ? `<img src="${escapeHtml(src)}" alt="Llegada">` : '<p class="meta">✓ Foto de llegada guardada</p>';
      }
      const btn1 = document.getElementById('btn-step1-next');
      if (btn1) btn1.disabled = false;
    }

    // Update segment statuses
    updateSegmentStatuses();

    toast('Visita restaurada');
    return;
  }

  // No saved progress - start fresh
  resetVisitState();
  resetWorkflowState();
  selectedStoreId = null;
  const search = document.getElementById('store-search');
  if (search) search.value = '';
  const startBtn = document.getElementById('btn-start-visit');
  if (startBtn) startBtn.disabled = true;
  showStep(0);

  // Clear arrival preview
  const arrivalPreview = document.getElementById('arrival-preview');
  if (arrivalPreview) arrivalPreview.innerHTML = '';

  // Reset condition buttons
  document.querySelectorAll('.toggle-btn').forEach(btn => {
    btn.classList.remove('selected-yes', 'selected-no');
  });

  const conditionNotesGroup = document.getElementById('condition-notes-group');
  if (conditionNotesGroup) conditionNotesGroup.style.display = 'none';
  const conditionNotes = document.getElementById('condition-notes');
  if (conditionNotes) conditionNotes.value = '';
  const visitNotes = document.getElementById('visit-notes');
  if (visitNotes) visitNotes.value = '';

  // Reset segment statuses
  ['produce', 'provisiones', 'congelados'].forEach(segment => {
    const statusEl = document.getElementById(`segment-status-${segment}`);
    if (statusEl) statusEl.textContent = 'Pendiente';
    const card = statusEl?.closest('.segment-card');
    if (card) { card.dataset.status = 'pendiente'; card.hidden = false; }
  });
  setSaveWarning(false);

  // Disable step 1 next button
  const btn1 = document.getElementById('btn-step1-next');
  if (btn1) btn1.disabled = true;
}

let selectedStoreId = null;

function renderStoreList(stores) {
  const listEl = document.getElementById('store-list');
  if (!listEl) return;  // the full store list was replaced by search + today's route
  if (stores.length === 0) {
    listEl.innerHTML = '<p class="meta" style="padding:16px;">No se encontraron tiendas</p>';
    return;
  }
  listEl.innerHTML = stores.map(s =>
    `<div class="store-item ${selectedStoreId === s.id ? 'selected' : ''}" data-id="${s.id}" data-name="${s.name}" onclick="selectStore(${s.id}, '${s.name.replace(/'/g, "\\'")}')">
      <div class="store-name">${s.name}</div>
      <div class="store-region">${s.region || ''}</div>
    </div>`
  ).join('');
}

function renderTodaysRoute(routeData) {
  const list = document.getElementById('todays-route-list');
  const badge = document.getElementById('route-progress-badge');
  const title = document.getElementById('todays-route-title');

  if (!routeData || !routeData.stores || routeData.stores.length === 0) {
    title.textContent = 'Seleccionar Tienda';
    badge.style.display = 'none';
    list.innerHTML = '<p class="meta">No hay tiendas programadas para hoy. Use la búsqueda para encontrar una tienda.</p>';
    return;
  }

  title.textContent = `Ruta de Hoy — ${routeData.day}`;
  badge.style.display = 'inline-block';
  badge.textContent = `${routeData.completed_count}/${routeData.total_count}`;

  list.innerHTML = routeData.stores.map(store => `
    <div class="route-stop-item ${store.completed ? 'completed' : ''}" onclick="selectStoreFromRoute(${store.store_id}, '${store.name.replace(/'/g, "\\'")}')">
      <div class="route-stop-check">${store.completed ? '✓' : ''}</div>
      <div class="route-stop-info">
        <div class="route-stop-name">${store.name}</div>
        <div class="route-stop-detail">${store.chain || ''} ${store.pueblo ? '· ' + store.pueblo : ''}</div>
      </div>
    </div>
  `).join('');
}

function selectStoreFromRoute(storeId, storeName) {
  selectStore(storeId, storeName);
  document.getElementById('store-search').value = storeName;

  // Highlight in route list
  document.querySelectorAll('.route-stop-item').forEach(el => {
    el.classList.remove('selected-for-visit');
  });
  event.currentTarget.classList.add('selected-for-visit');
}

function selectStore(storeId, storeName) {
  selectedStoreId = storeId;
  visitState.storeId = storeId;
  visitState.storeName = storeName;

  // Update search input and close dropdown
  document.getElementById('store-search').value = storeName;
  hideSearchDropdown();

  // Enable start button
  document.getElementById('btn-start-visit').disabled = false;
}

function onStoreSearch(query) {
  const q = query.toLowerCase().trim();
  const dropdown = document.getElementById('search-dropdown');

  // Editing the text after picking a store un-selects it: a visit needs a store chosen from the list
  if (selectedStoreId && query !== visitState.storeName) {
    selectedStoreId = null;
    document.getElementById('btn-start-visit').disabled = true;
    document.querySelectorAll('.route-stop-item').forEach(el => el.classList.remove('selected-for-visit'));
  }

  if (!q) {
    hideSearchDropdown();
    renderStoreList(allStores);
    return;
  }

  const filtered = allStores.filter(s =>
    s.name.toLowerCase().includes(q) ||
    (s.region && s.region.toLowerCase().includes(q))
  );

  if (filtered.length === 0) {
    dropdown.innerHTML = '<div class="search-dropdown-empty">No se encontraron tiendas</div>';
  } else {
    dropdown.innerHTML = filtered.slice(0, 10).map(s =>
      `<div class="search-dropdown-item" onclick="selectStore(${s.id}, '${s.name.replace(/'/g, "\\'")}')">
        <div class="store-name">${highlightMatch(s.name, q)}</div>
        <div class="store-region">${s.region || ''}</div>
      </div>`
    ).join('');
  }

  dropdown.classList.add('active');

  // Also filter the browse list
  renderStoreList(filtered);
}

function highlightMatch(text, query) {
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return text;
  return text.slice(0, idx) + '<strong>' + text.slice(idx, idx + query.length) + '</strong>' + text.slice(idx + query.length);
}

function onStoreSearchFocus() {
  const query = document.getElementById('store-search').value.trim();
  if (query) {
    onStoreSearch(query);
  }
}

function hideSearchDropdown() {
  document.getElementById('search-dropdown').classList.remove('active');
}

// Close dropdown when clicking outside
document.addEventListener('click', (e) => {
  if (!e.target.closest('.search-container')) {
    hideSearchDropdown();
  }
});

function showStep(stepNum) {
  visitState.step = stepNum;

  // Hide all steps
  document.querySelectorAll('.visit-step').forEach(el => el.classList.remove('active'));

  // Show current step
  const stepEl = document.getElementById(`visit-step-${stepNum}`);
  if (stepEl) stepEl.classList.add('active');

  // Update step indicator (3 main steps: 1=Arrival, 2=Segments, 5=Submit)
  // Steps 3 and 4 are sub-views within step 2
  document.querySelectorAll('.step-indicator .step').forEach(el => {
    const s = parseInt(el.dataset.step);
    el.classList.remove('active', 'completed');

    // Map actual step to indicator step
    let indicatorStep = stepNum;
    if (stepNum === 3 || stepNum === 4) indicatorStep = 2; // Sub-views of segment step

    if (s < indicatorStep) el.classList.add('completed');
    else if (s === indicatorStep) el.classList.add('active');
  });

  // Load step-specific data
  if (stepNum === 2) { updateSegmentStatuses(); loadOfficeNotes(); }
  if (stepNum === 5) showVisitSummary();
  document.getElementById('page-visit').classList.toggle('is-readonly', !!visitState.readOnly);
  const notesEl = document.getElementById('visit-notes');
  if (notesEl) notesEl.disabled = !!visitState.readOnly;
  const banner = document.getElementById('visit-readonly-banner');
  banner.hidden = !visitState.readOnly || stepNum === 0;
  banner.textContent = commState.data?.status === 'pending'
    ? 'Solo lectura · ya se enviaron mensajes al distribuidor con estas cantidades'
    : 'Visita finalizada · solo lectura';
  const versionEl = document.getElementById('app-version');
  if (versionEl) versionEl.hidden = stepNum !== 0;
  renderWizardNav();

}

function nextStep() {
  showStep(visitState.step + 1);
}

function prevStep() {
  if (visitState.step === 1 && visitState.visitKey) {
    // Going back from step 1 to step 0 means changing store - confirm first
    if (!confirm('¿Desea cambiar de tienda? Se perderá todo el progreso de esta visita.')) {
      return;
    }
    // User confirmed - reset everything
    resetVisitState();
    resetWorkflowState();
    workItemConditions = {};
    selectedStoreId = null;
    showStep(0);

    // Clear UI
    const arrivalPreview = document.getElementById('arrival-preview');
    if (arrivalPreview) arrivalPreview.innerHTML = '';
    const btn1 = document.getElementById('btn-step1-next');
    if (btn1) btn1.disabled = true;
    const btnStart = document.getElementById('btn-start-visit');
    if (btnStart) btnStart.disabled = true;
    renderStoreList(allStores);
    return;
  }

  if (visitState.step > 0) {
    showStep(visitState.step - 1);
  }
}

function validateStep2AndNext() {
  // Legacy function - now use validateSectionAndNext
  validateSectionAndNext('produce');
}

function validateSectionAndNext(section) {
  // Check if there are any gondola groups with missing after photos for this section
  const pendingGroups = visitState.gondolaGroups[section].filter(g => !g.afterPhoto);

  if (pendingGroups.length > 0) {
    toast(`Faltan ${pendingGroups.length} foto(s) DESPUÉS en ${SECTION_LABELS[section]}. Complete todos los grupos antes de continuar.`);
    return;
  }

  // All groups complete (or no groups created), proceed to next step
  nextStep();
}

// ── Step 0 → 1: Start Visit ─────────────────────────────────────────────

async function startVisit() {
  if (!selectedStoreId) { toast('Seleccione una tienda'); return; }

  // Get GPS
  try {
    const pos = await new Promise((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 10000, enableHighAccuracy: true })
    );
    visitState.gps = {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: pos.coords.accuracy,
    };
  } catch { /* GPS unavailable */ }

  // The visit starts on the phone and is sent to the server (now if there's signal, later if not).
  // Its SKUs come from the day downloaded to the phone, so it can be worked without signal.
  const btn = document.getElementById('btn-start-visit');
  btn.disabled = true;
  const pack = await Outbox.pack();
  const packSkus = pack?.store_skus?.[String(visitState.storeId)];
  visitState.visitKey = Outbox.uuid();
  visitState.visitId = null;
  const op = await Outbox.enqueue({
    visitKey: visitState.visitKey, kind: 'start', label: 'Inicio de visita', method: 'POST', path: '/visits/start',
    json: {
      store_id: visitState.storeId, latitude: visitState.gps.lat, longitude: visitState.gps.lng,
      gps_accuracy: visitState.gps.accuracy, started_at: new Date().toISOString(), offline: false,
    },
  });
  const sent = await Outbox.syncUntil(op, packSkus ? 6000 : 12000);
  btn.disabled = false;
  if (sent.status === 'failed') {
    await Outbox.dropVisit(visitState.visitKey);
    visitState.visitKey = null;
    toast('Error iniciando visita: ' + sent.error, 5000);
    return;
  }
  if (sent.status === 'done') {
    visitState.visitId = sent.result.visit_id;
  } else {
    if (!packSkus) {
      await Outbox.dropVisit(visitState.visitKey);
      visitState.visitKey = null;
      toast('Sin señal, y esta tienda no está en los datos guardados en el teléfono. Necesita señal para empezar esta visita.', 6000);
      return;
    }
    // Sent later: the server lets it through even if the last visit's messages are pending
    await Outbox.amend(op.id, o => { o.json.offline = true; });
    toast('Sin señal: la visita se guarda en el teléfono y se subirá sola.', 4000);
  }
  resetSkuReport();
  if (packSkus) {
    for (const seg of SEGMENTS_ALL) skuReport.bySegment[seg] = newLocalReport(packSkus[seg] || []);
    skuReport.allLocal = true;
  }
  showStep(1);
  saveVisitProgress();
}

const SEGMENTS_ALL = ['produce', 'provisiones', 'congelados'];

// A section's report for a new visit, built on the phone from the day's data.
function newLocalReport(skus) {
  return {
    skus: skus.map(s => ({ ...s, cajas_puestas: null, cajas_faltaron: null, inventario: null, no_se_compra: false, agotado: false })),
    editable: true,
    counts: Object.fromEntries(skus.map(s => [s.id, { p: null, f: null, i: null }])),
    notBought: new Set(),
    agotado: new Set(),
    encargadoNombre: '',
    encargadoApellido: '',
    pairs: [],
    dirty: false,
  };
}

// ── Photo Capture ───────────────────────────────────────────────────────

function capturePhoto(photoType) {
  const input = document.getElementById('camera-arrival');
  input.dataset.photoType = photoType;
  input.onchange = (e) => onArrivalPhotoSelected(e.target);
  input.click();
}

async function onArrivalPhotoSelected(input) {
  const file = input.files[0];
  if (!file) return;

  visitState.photos.arrival = file;

  // Show preview
  const preview = document.getElementById('arrival-preview');
  preview.innerHTML = `<img src="${URL.createObjectURL(file)}">`;

  // Saved on the phone; uploaded now or as soon as there's signal
  try {
    await visitOp({
      kind: 'arrival', label: 'Foto de llegada', method: 'POST', path: '/photos', blob: file,
      form: {
        photo_type: 'arrival_proof', latitude: visitState.gps.lat || '', longitude: visitState.gps.lng || '',
        gps_accuracy: visitState.gps.accuracy || '', captured_at: new Date().toISOString(), run_cv: 'false',
      },
    });
    visitState.photos.arrival = 'local';
    toast(Outbox.state.online ? 'Foto guardada' : 'Foto guardada en el teléfono');
    document.getElementById('btn-step1-next').disabled = false;
    saveVisitProgress();
  } catch (err) {
    toast('No se pudo guardar la foto en el teléfono: ' + err.message);
  }
}

// ── Gondola Photo Capture (Before/After) ────────────────────────────────

// Track current section for photo capture
let currentPhotoSection = null;

function captureGondolaBefore(section) {
  currentPhotoSection = section;
  if (visitState.selectedSkus[section].size === 0) {
    toast('Seleccione SKUs primero');
    return;
  }
  const input = document.getElementById(`camera-gondola-before-${section}`);
  input.onchange = (e) => onGondolaBeforeSelected(e.target, section);
  input.click();
}

async function onGondolaBeforeSelected(input, section) {
  const file = input.files[0];
  if (!file) return;

  // Generate a new gondola group ID
  const groupId = crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });

  // Get selected SKU IDs
  const skuIds = Array.from(visitState.selectedSkus[section]);

  // Create local gondola group record
  const group = {
    groupId: groupId,
    section: section,
    skuIds: [...skuIds],
    beforePhoto: URL.createObjectURL(file),
    afterPhoto: null,
  };
  visitState.gondolaGroups[section].push(group);

  // Upload to server
  try {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('photo_type', 'gondola_before');
    formData.append('gondola_group_id', groupId);
    formData.append('sku_ids', skuIds.join(','));
    formData.append('latitude', visitState.gps.lat || '');
    formData.append('longitude', visitState.gps.lng || '');
    formData.append('gps_accuracy', visitState.gps.accuracy || '');
    formData.append('captured_at', new Date().toISOString());
    formData.append('run_cv', 'false');  // Disabled for MVP

    await api(`/visits/${visitState.visitId}/photos`, { method: 'POST', body: formData });
    toast('Foto ANTES guardada');

    // Clear selection after taking before photo
    clearSkuSelection(section);

    // Update UI
    updatePendingWarning(section);
    updateGondolaGroupsSummary(section);
  } catch (err) {
    toast('Error subiendo foto: ' + err.message);
    // Remove the group on error
    visitState.gondolaGroups[section].pop();
  }
}

function captureGondolaAfter(section) {
  currentPhotoSection = section;
  // Find groups that need after photos
  const pendingGroups = visitState.gondolaGroups[section].filter(g => !g.afterPhoto);
  if (pendingGroups.length === 0) {
    toast('No hay fotos ANTES pendientes');
    return;
  }

  // If only one pending group, take photo directly
  if (pendingGroups.length === 1) {
    triggerAfterPhotoCapture(pendingGroups[0].groupId, section);
    return;
  }

  // Multiple pending groups: show picker
  showGondolaPicker(pendingGroups, section);
}

function showGondolaPicker(pendingGroups, section) {
  const grid = document.getElementById('gondola-picker-grid');

  grid.innerHTML = pendingGroups.map((group, idx) => {
    const skuNames = group.skuIds.map(id => {
      const sku = visitState.approvedSkus.find(s => s.id === id);
      return sku ? sku.name : `SKU #${id}`;
    }).slice(0, 2).join(', ') + (group.skuIds.length > 2 ? ` (+${group.skuIds.length - 2})` : '');

    return `
      <div class="gondola-picker-item" onclick="selectGondolaForAfter('${group.groupId}', '${section}')">
        <img class="picker-thumbnail" src="${group.beforePhoto}" alt="Antes">
        <div class="picker-label">Grupo ${visitState.gondolaGroups[section].indexOf(group) + 1}</div>
        <div class="picker-skus">${skuNames}</div>
      </div>
    `;
  }).join('');

  document.getElementById('modal-gondola-picker').style.display = 'flex';
}

function selectGondolaForAfter(groupId, section) {
  closeModal('modal-gondola-picker');
  triggerAfterPhotoCapture(groupId, section);
}

function triggerAfterPhotoCapture(groupId, section) {
  const input = document.getElementById(`camera-gondola-after-${section}`);
  input.dataset.groupId = groupId;
  input.dataset.section = section;
  input.onchange = (e) => onGondolaAfterSelected(e.target, groupId, section);
  input.click();
}

async function onGondolaAfterSelected(input, groupId, section) {
  const file = input.files[0];
  if (!file) return;

  // Find the group
  const group = visitState.gondolaGroups[section].find(g => g.groupId === groupId);
  if (!group) return;

  group.afterPhoto = URL.createObjectURL(file);

  // Upload to server
  try {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('photo_type', 'gondola_after');
    formData.append('gondola_group_id', groupId);
    formData.append('sku_ids', group.skuIds.join(','));
    formData.append('latitude', visitState.gps.lat || '');
    formData.append('longitude', visitState.gps.lng || '');
    formData.append('gps_accuracy', visitState.gps.accuracy || '');
    formData.append('captured_at', new Date().toISOString());
    formData.append('run_cv', 'false');  // Disabled for MVP

    await api(`/visits/${visitState.visitId}/photos`, { method: 'POST', body: formData });
    toast('Foto DESPUÉS guardada');

    // Update UI
    updatePendingWarning(section);
    updateGondolaGroupsSummary(section);
  } catch (err) {
    toast('Error subiendo foto: ' + err.message);
    group.afterPhoto = null;
  }
}

// ── Step 5: Condition Checks ────────────────────────────────────────────

// ── Section Conditions ──────────────────────────────────────────────────

function setSectionCondition(section, field, value, btn) {
  visitState.sectionConditions[section][field] = value;

  // Update button styles
  btn.parentElement.querySelectorAll('.toggle-btn').forEach(b => {
    b.classList.remove('selected-yes', 'selected-no');
  });
  btn.classList.add(value ? 'selected-yes' : 'selected-no');

  // Show notes field if any "No" in this section
  const cond = visitState.sectionConditions[section];
  const anyNo = cond.prices === false || cond.pop === false || cond.presentable === false;
  const notesGroup = document.getElementById(`condition-notes-group-${section}`);
  if (notesGroup) {
    notesGroup.style.display = anyNo ? 'block' : 'none';
  }
}

function updateSectionConditionNotes(section, notes) {
  visitState.sectionConditions[section].notes = notes;
}

// ── Section-based SKU List with Checkboxes ──────────────────────────────

// Get current section based on step number
function getCurrentSection() {
  switch (visitState.step) {
    case 2: return 'produce';
    case 3: return 'provisiones';
    case 4: return 'congelados';
    default: return null;
  }
}

async function loadSKUListForSection(section) {
  try {
    // Load all approvals once and cache them
    if (visitState.approvedSkus.length === 0) {
      const approvals = await apiGet(`/approvals/?store_id=${visitState.storeId}`);
      visitState.approvedSkus = approvals.map(a => a.sku);

      // Group SKUs by section
      visitState.skusBySection = {
        produce: [],
        provisiones: [],
        congelados: [],
      };
      for (const sku of visitState.approvedSkus) {
        const sec = sku.section || 'provisiones'; // default to provisiones if no section
        if (visitState.skusBySection[sec]) {
          visitState.skusBySection[sec].push(sku);
        }
      }
    }

    const sectionSkus = visitState.skusBySection[section] || [];
    const skuList = document.getElementById(`visit-sku-list-${section}`);

    if (sectionSkus.length === 0) {
      skuList.innerHTML = `<p class="meta">No hay SKUs de ${SECTION_LABELS[section]} aprobados para esta tienda.</p>`;
    } else {
      skuList.innerHTML = sectionSkus.map(sku => `
        <li class="sku-item" data-sku-id="${sku.id}" data-section="${section}" id="sku-item-${section}-${sku.id}">
          <input type="checkbox" class="sku-checkbox" id="sku-check-${section}-${sku.id}"
                 onchange="toggleSkuSelection('${section}', ${sku.id}, this.checked)">
          <div class="sku-info">
            <span class="sku-name">${sku.name}</span>
            <span class="sku-meta">${sku.brand}${sku.category ? ' · ' + sku.category : ''}</span>
          </div>
          <div class="action-chips" id="chips-${sku.id}">
            <span class="chip chip-llena" data-action="gondola_llena" onclick="toggleAction(${sku.id},'gondola_llena',this)">Llena</span>
            <span class="chip chip-relleno" data-action="se_relleno" onclick="toggleAction(${sku.id},'se_relleno',this)">Rellenó</span>
            <span class="chip chip-orden" data-action="orden" onclick="toggleAction(${sku.id},'orden',this)">Orden</span>
            <span class="chip chip-agotado" data-action="agotado" onclick="toggleAction(${sku.id},'agotado',this)">Agotado</span>
          </div>
        </li>
      `).join('');
    }

    // Restore saved state for this section
    restoreSectionState(section);

    // Update UI for this section
    updateBulkToolbar(section);
    updatePendingWarning(section);
    updateGondolaGroupsSummary(section);
  } catch (err) {
    toast('Error cargando SKUs');
  }
}

function restoreSectionState(section) {
  // Restore checkbox selections
  visitState.selectedSkus[section].forEach(skuId => {
    const checkbox = document.getElementById(`sku-check-${section}-${skuId}`);
    if (checkbox) {
      checkbox.checked = true;
      document.getElementById(`sku-item-${section}-${skuId}`)?.classList.add('selected');
    }
  });

  // Restore action chip states
  const sectionSkus = visitState.skusBySection[section] || [];
  sectionSkus.forEach(sku => {
    const actions = visitState.skuActions[`${sku.id}`];
    if (actions && actions.size > 0) {
      const chipsContainer = document.getElementById(`chips-${sku.id}`);
      if (chipsContainer) {
        // Apply selected state to active chips
        actions.forEach(action => {
          const chip = chipsContainer.querySelector(`[data-action="${action}"]`);
          if (chip) chip.classList.add('selected');
        });

        // If agotado is selected, disable llena/relleno
        if (actions.has('agotado')) {
          disableChips(chipsContainer, ['gondola_llena', 'se_relleno']);
        }
      }
    }

    // Restore orden quantity display
    const qty = visitState.ordenQuantities[sku.id];
    if (qty && qty > 0) {
      const chipsContainer = document.getElementById(`chips-${sku.id}`);
      if (chipsContainer) {
        const ordenChip = chipsContainer.querySelector('[data-action="orden"]');
        if (ordenChip) {
          ordenChip.classList.add('selected');
          ordenChip.textContent = `Orden (${qty})`;
        }
      }
    }
  });

  // Restore condition button states
  const cond = visitState.sectionConditions[section];
  ['prices', 'pop', 'presentable', 'gondola_space'].forEach(field => {
    const value = cond[field];
    if (value !== null) {
      const btns = document.querySelectorAll(`.toggle-btn[data-section="${section}"][data-field="${field}"]`);
      btns.forEach(btn => {
        btn.classList.remove('selected-yes', 'selected-no');
        const btnValue = btn.textContent.trim() === 'Sí';
        if (btnValue === value) {
          btn.classList.add(value ? 'selected-yes' : 'selected-no');
        }
      });
    }
  });

  // Show notes field if any "No"
  const anyNo = cond.prices === false || cond.pop === false || cond.presentable === false;
  const notesGroup = document.getElementById(`condition-notes-group-${section}`);
  if (notesGroup) {
    notesGroup.style.display = anyNo ? 'block' : 'none';
    const notesTextarea = document.getElementById(`condition-notes-${section}`);
    if (notesTextarea && cond.notes) {
      notesTextarea.value = cond.notes;
    }
  }
}

// Legacy function for backwards compatibility
async function loadSKUList() {
  const section = getCurrentSection();
  if (section) {
    await loadSKUListForSection(section);
  }
}

// ── SKU Selection for Bulk Actions ──────────────────────────────────────

function toggleSkuSelection(section, skuId, selected) {
  if (selected) {
    visitState.selectedSkus[section].add(skuId);
    document.getElementById(`sku-item-${section}-${skuId}`)?.classList.add('selected');
  } else {
    visitState.selectedSkus[section].delete(skuId);
    document.getElementById(`sku-item-${section}-${skuId}`)?.classList.remove('selected');
  }
  updateBulkToolbar(section);
}

function clearSkuSelection(section) {
  visitState.selectedSkus[section].forEach(skuId => {
    const checkbox = document.getElementById(`sku-check-${section}-${skuId}`);
    if (checkbox) checkbox.checked = false;
    document.getElementById(`sku-item-${section}-${skuId}`)?.classList.remove('selected');
  });
  visitState.selectedSkus[section].clear();
  updateBulkToolbar(section);
}

function updateBulkToolbar(section) {
  const count = visitState.selectedSkus[section].size;
  const countEl = document.getElementById(`selected-count-${section}`);
  if (countEl) countEl.textContent = count;

  // Enable/disable bulk action buttons
  const hasSelection = count > 0;
  const beforeBtn = document.getElementById(`btn-gondola-before-${section}`);
  const clearBtn = document.getElementById(`btn-clear-selection-${section}`);
  if (beforeBtn) beforeBtn.disabled = !hasSelection;
  if (clearBtn) clearBtn.disabled = !hasSelection;

  // After photo button enabled only if there are pending groups
  const pendingGroups = visitState.gondolaGroups[section].filter(g => !g.afterPhoto);
  const afterBtn = document.getElementById(`btn-gondola-after-${section}`);
  if (afterBtn) afterBtn.disabled = pendingGroups.length === 0;
}

function updatePendingWarning(section) {
  const pendingGroups = visitState.gondolaGroups[section].filter(g => !g.afterPhoto);
  const warningEl = document.getElementById(`pending-warning-${section}`);
  const countEl = document.getElementById(`pending-count-${section}`);

  if (warningEl && countEl) {
    if (pendingGroups.length > 0) {
      countEl.textContent = pendingGroups.length;
      warningEl.style.display = 'flex';
    } else {
      warningEl.style.display = 'none';
    }
  }
}

function updateGondolaGroupsSummary(section) {
  const container = document.getElementById(`gondola-groups-summary-${section}`);
  if (!container) return;

  const groups = visitState.gondolaGroups[section];
  if (groups.length === 0) {
    container.innerHTML = '';
    return;
  }

  container.innerHTML = '<h4 style="margin-bottom:8px;font-size:14px;">Grupos de Góndola</h4>' +
    groups.map((group, idx) => {
      const isPending = !group.afterPhoto;
      const skuNames = group.skuIds.map(id => {
        const sku = visitState.approvedSkus.find(s => s.id === id);
        return sku ? sku.name : `SKU #${id}`;
      }).slice(0, 3).join(', ') + (group.skuIds.length > 3 ? ` (+${group.skuIds.length - 3})` : '');

      return `
        <div class="gondola-group-card ${isPending ? 'pending' : 'complete'}">
          <div class="gondola-group-header">
            <span class="group-label">Grupo ${idx + 1}</span>
            <span class="group-status ${isPending ? 'pending' : 'complete'}">
              ${isPending ? 'Pendiente DESPUÉS' : 'Completo'}
            </span>
          </div>
          <div class="gondola-group-skus">${skuNames}</div>
          <div class="gondola-group-photos">
            ${group.beforePhoto ? `<img src="${group.beforePhoto}" alt="Antes">` : '<div class="photo-placeholder">ANTES</div>'}
            ${group.afterPhoto ? `<img src="${group.afterPhoto}" alt="Después">` : '<div class="photo-placeholder">DESPUÉS</div>'}
          </div>
        </div>
      `;
    }).join('');
}

/**
 * Toggle SKU action with multi-select and business rules:
 * Rule 1: Llena, Rellenó, Orden can be combined freely
 * Rule 2: Agotado disables Llena/Rellenó, only allows Orden
 */
function toggleAction(skuId, action, el) {
  const key = `${skuId}`;

  // Initialize actions set for this SKU if needed
  if (!visitState.skuActions[key]) {
    visitState.skuActions[key] = new Set();
  }

  const actions = visitState.skuActions[key];
  const chipsContainer = document.getElementById(`chips-${skuId}`);

  if (action === 'agotado') {
    if (actions.has('agotado')) {
      // Deselecting Agotado - remove and re-enable Llena/Rellenó
      actions.delete('agotado');
      el.classList.remove('selected');
      enableChips(chipsContainer, ['gondola_llena', 'se_relleno']);
    } else {
      // Selecting Agotado - disable Llena/Rellenó
      actions.add('agotado');
      el.classList.add('selected');
      // Remove and disable Llena/Rellenó
      actions.delete('gondola_llena');
      actions.delete('se_relleno');
      disableChips(chipsContainer, ['gondola_llena', 'se_relleno']);
    }
  } else if (action === 'gondola_llena' || action === 'se_relleno') {
    // Can't select if Agotado is active
    if (actions.has('agotado')) return;
    // Toggle
    if (actions.has(action)) {
      actions.delete(action);
      el.classList.remove('selected');
    } else {
      actions.add(action);
      el.classList.add('selected');
    }
  } else if (action === 'orden') {
    // Orden shows a quantity picker modal
    showOrdenQtyModal(skuId);
    return; // Don't do the cleanup below, modal handles it
  }

  // Clean up empty sets
  if (actions.size === 0) {
    delete visitState.skuActions[key];
  }
}

function enableChips(container, actionTypes) {
  actionTypes.forEach(action => {
    const chip = container.querySelector(`[data-action="${action}"]`);
    if (chip) chip.classList.remove('disabled');
  });
}

function disableChips(container, actionTypes) {
  actionTypes.forEach(action => {
    const chip = container.querySelector(`[data-action="${action}"]`);
    if (chip) {
      chip.classList.remove('selected');
      chip.classList.add('disabled');
    }
  });
}

// ── Orden Quantity Modal ─────────────────────────────────────────────────

function showOrdenQtyModal(skuId) {
  const sku = visitState.approvedSkus.find(s => s.id === skuId);
  const skuName = sku ? sku.name : `SKU #${skuId}`;

  document.getElementById('orden-sku-id').value = skuId;
  document.getElementById('orden-sku-name').textContent = skuName;

  // Set current quantity if exists, otherwise default to 1
  const currentQty = visitState.ordenQuantities[skuId] || 0;
  document.getElementById('orden-qty-select').value = currentQty > 0 ? currentQty : 1;

  document.getElementById('modal-orden-qty').style.display = 'flex';
}

function confirmOrdenQty() {
  const skuId = parseInt(document.getElementById('orden-sku-id').value);
  const qty = parseInt(document.getElementById('orden-qty-select').value);

  const key = `${skuId}`;
  const chipsContainer = document.getElementById(`chips-${skuId}`);
  const ordenChip = chipsContainer.querySelector('[data-action="orden"]');

  // Initialize actions set if needed
  if (!visitState.skuActions[key]) {
    visitState.skuActions[key] = new Set();
  }
  const actions = visitState.skuActions[key];

  if (qty === 0) {
    // Remove orden action
    actions.delete('orden');
    delete visitState.ordenQuantities[skuId];
    ordenChip.classList.remove('selected', 'has-qty');
    ordenChip.innerHTML = 'Orden';
  } else {
    // Set orden action with quantity
    actions.add('orden');
    visitState.ordenQuantities[skuId] = qty;
    ordenChip.classList.add('selected', 'has-qty');
    ordenChip.innerHTML = `Orden <span class="chip-qty-badge">${qty}</span>`;
  }

  // Clean up empty sets
  if (actions.size === 0) {
    delete visitState.skuActions[key];
  }

  closeModal('modal-orden-qty');
}

// ── Step 5: Summary & Submit ────────────────────────────────────────────

const PR_TIME_ZONE = 'America/Puerto_Rico';

function formatPrDate(date, opts = { dateStyle: 'medium' }) {
  return new Date(date).toLocaleString('es-PR', { timeZone: PR_TIME_ZONE, ...opts });
}

// Renders the read-only per-section, per-SKU box report used by the final step and visit detail.
function renderCajasSummary(reports, summaries) {
  const segs = summaries.filter(s => s.status !== 'no_aplica');
  const totP = segs.reduce((t, s) => t + s.cajas_puestas, 0);
  const totF = segs.reduce((t, s) => t + s.cajas_faltaron, 0);
  const sections = segs.map(s => {
    const report = reports[s.segment];
    const rows = report.skus.map(sku => {
      const c = report.counts[sku.id];
      const reg = isSkuRegistered(c);
      if (isNotBought(report, sku.id)) {
        return `<tr class="is-pending"><td>${escapeHtml(sku.name)}</td><td class="num" colspan="3">No se compra</td></tr>`;
      }
      return `<tr class="${reg ? '' : 'is-pending'}">
        <td>${escapeHtml(sku.name)}${isAgotado(report, sku.id) ? ' <span class="comm-chip is-agotado">📦 Agotado</span>' : ''}</td>
        <td class="num">${reg ? c.p : '—'}</td>
        <td class="num ${reg && c.f > 0 ? 'skr-f' : ''}">${reg ? c.f : '—'}</td>
        <td class="num">${c.i ?? '—'}</td>
      </tr>`;
    }).join('');
    return `
      <div class="cajas-section">
        <div class="cajas-section-head"><strong>${SEGMENT_LABELS_NEW[s.segment]}</strong><span>${s.skus_reported} de ${s.skus_total} SKUs${s.skus_no_se_compra ? ` · ${s.skus_no_se_compra} no se compra${s.skus_no_se_compra === 1 ? '' : 'n'}` : ''}${s.skus_agotado ? ` · ${s.skus_agotado} agotado${s.skus_agotado === 1 ? '' : 's'}` : ''}</span></div>
        <div class="cajas-encargado">Encargado del área: <b>${s.encargado ? escapeHtml(s.encargado) : '—'}</b></div>
        <table class="cajas-table">
          <thead><tr><th scope="col">SKU</th><th scope="col" class="num">Puestas</th><th scope="col" class="num">Para ordenar</th><th scope="col" class="num">Inventario</th></tr></thead>
          <tbody>${rows}</tbody>
          <tfoot><tr><th scope="row">Total ${SEGMENT_LABELS_NEW[s.segment]}</th><td class="num">${s.cajas_puestas}</td><td class="num">${s.cajas_faltaron}</td></tr></tfoot>
        </table>
      </div>`;
  }).join('');
  return `${sections || '<p class="meta">Esta tienda no tiene SKUs aprobados este trimestre.</p>'}
    <div class="cajas-grand-total">
      <span>Total de la visita</span>
      <span><span class="skr-p">${totP} puestas</span> · <span class="skr-f">${totF} para ordenar</span></span>
    </div>`;
}

const PAIR_FLAG_LABELS = {
  despues_rapida: 'Foto después tomada menos de 1 minuto después de la foto antes',
  foto_no_reciente: 'Una foto no parece tomada en el momento (posible foto de galería)',
};

// Side-by-side before/after review of every góndola, with quality flags.
function renderPairsReview(reports, visit = null) {
  const sections = Object.entries(reports).filter(([, r]) => r.pairs.length).map(([segment, report]) => {
    const skuName = id => report.skus.find(s => s.id === id)?.name || `SKU ${id}`;
    return `<div class="cajas-section">
      <div class="cajas-section-head"><strong>Góndolas · ${SEGMENT_LABELS_NEW[segment]}</strong><span>${report.pairs.length}</span></div>
      ${report.pairs.map(p => `
        <div class="skr-pair ${p.flags.length ? 'is-flagged' : ''}">
          <div class="skr-pair-head"><strong>Góndola ${p.number}</strong>
            <span>${p.minutes_between !== null ? `${p.minutes_between} min entre fotos` : 'Sin foto después'}</span></div>
          <div class="skr-pair-photos">
            <button type="button" class="skr-pair-photo" onclick="openPhotoViewer('${escapeHtml(p.antes.url)}', this.querySelector('span').textContent)"><img src="${escapeHtml(p.antes.url)}" alt="Antes"><span>Antes · ${formatPrDate(p.antes.captured_at, { timeStyle: 'short' })}</span></button>
            ${p.despues
              ? `<button type="button" class="skr-pair-photo" onclick="openPhotoViewer('${escapeHtml(p.despues.url)}', this.querySelector('span').textContent)"><img src="${escapeHtml(p.despues.url)}" alt="Después"><span>Después · ${formatPrDate(p.despues.captured_at, { timeStyle: 'short' })}</span></button>`
              : '<div class="skr-pair-photo is-empty"><span>Después</span></div>'}
          </div>
          <div class="skr-pair-skus">${p.sku_ids.map(id => escapeHtml(skuName(id))).join(' · ')}</div>
          ${p.flags.map(f => `<div class="skr-pair-flag">⚠ ${PAIR_FLAG_LABELS[f] || f}</div>`).join('')}
          ${visit ? pairChatActions(visit, p) : ''}
        </div>`).join('')}
    </div>`;
  }).join('');
  return sections;
}

// "Comment" and "mark on photo" for each photo of a góndola, sent to the visit's route chat.
function pairChatActions(visit, pair) {
  const store = escapeHtml((visit.store?.name || '').replace(/'/g, "\\'"));
  const btns = (photo, type, label) => {
    if (!photo) return '';
    const args = `${visit.id}, ${visit.store_id}, '${store}', ${photo.id}, '${type}', '${pair.group_id}', '${escapeHtml(photo.url)}', '${photo.captured_at || ''}'`;
    return `<div class="pair-chat-group"><span>${label}</span>
      <button type="button" class="btn btn-outline btn-sm" onclick="commentOnImage(${args})">💬 Comentar</button>
      <button type="button" class="btn btn-outline btn-sm" onclick="annotatePhoto({visitId: ${visit.id}, storeId: ${visit.store_id}, storeName: '${store}', photoId: ${photo.id}, photoType: '${type}', gondolaGroupId: '${pair.group_id}', photoUrl: '${escapeHtml(photo.url)}', capturedAt: '${photo.captured_at || ''}'})">✏️ Marcar en la foto</button>
    </div>`;
  };
  return `<div class="pair-chat-actions">${btns(pair.antes, 'BEFORE', 'Antes')}${btns(pair.despues, 'AFTER', 'Después')}</div>`;
}

async function loadCajasReports(visitId, summaries) {
  const reports = {};
  await Promise.all(summaries.filter(s => s.status !== 'no_aplica').map(async s => {
    reports[s.segment] = await loadSkuReport(s.segment, visitId);
  }));
  return reports;
}

async function showVisitSummary() {
  const summaryEl = document.getElementById('visit-summary');
  summaryEl.innerHTML = '<p class="meta">Cargando resumen…</p>';

  let summaries, reports;
  try {
    summaries = await getSkuReportSummary();
    reports = skuReport.allLocal ? skuReport.bySegment : await loadCajasReports(visitState.visitId, summaries);
  } catch (err) {
    summaryEl.innerHTML = '<p class="meta">Error cargando resumen. Revise su conexión y vuelva a intentar.</p>';
    return;
  }

  summaryEl.innerHTML = `
    <div class="summary-item"><span>Tienda:</span><span>${escapeHtml(visitState.storeName)}</span></div>
    <div class="summary-item"><span>Fecha:</span><span>${formatPrDate(new Date())}</span></div>
    ${getUserName() ? `<div class="summary-item"><span>Mercaderista:</span><span>${escapeHtml(getUserName())}</span></div>` : ''}
    <div class="summary-item"><span>Foto de llegada:</span><span>${visitState.photos.arrival ? '✓' : '—'}</span></div>
    <div class="summary-divider"></div>
    ${renderCajasSummary(reports, summaries)}
  `;
}

let submittingVisit = false;

async function submitVisit() {
  if (submittingVisit) return;  // the server also ignores repeat submissions
  submittingVisit = true;
  const btn = document.getElementById('btn-submit-visit');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Enviando...';

  try {
    await saveSkuReports();
    for (const seg of Object.keys(skuReport.bySegment)) {
      const r = skuReport.bySegment[seg];
      if (r.encargadoDirty) {
        r.encargadoDirty = false;
        await visitOp({ kind: 'encargado', label: `Encargado · ${SECTION_LABELS[seg]}`, method: 'PUT',
          path: '/sku-report/encargado', json: { segment: seg, nombre: r.encargadoNombre, apellido: r.encargadoApellido },
          coalesce: `enc:${seg}` });
      }
    }
    if (!segmentsReady(await getSkuReportSummary())) {
      toast('Complete todas las secciones antes de enviar la visita');
      return;
    }
    const op = await visitOp({
      kind: 'complete', label: `Envío de la visita · ${visitState.storeName}`, method: 'PUT', path: '/complete',
      json: { notes: document.getElementById('visit-notes').value, completed_at: new Date().toISOString() },
    });
    const sent = await Outbox.syncUntil(op, 15000);
    if (sent.status === 'failed') {
      await Outbox.drop(op.id);  // shown here; the visit stays open to fix it
      toast('Error: ' + sent.error, 5000);
      return;
    }
    document.getElementById('visit-notes').value = '';
    clearSavedVisitProgress();
    if (sent.status === 'offline') {
      // Saved on the phone: it uploads by itself; the seller messages appear in Pendiente then
      const store = visitState.storeName;
      resetVisitState();
      resetWorkflowState();
      toast(`Visita de ${store} guardada en el teléfono. Se enviará sola cuando haya señal; luego avise a los vendedores.`, 6000);
      loadVisitPage();
      return;
    }
    const visit = sent.result;
    const when = visit.end_time ? formatPrDate(visit.end_time + 'Z', { dateStyle: 'medium', timeStyle: 'short' }) : '';
    if (visit.communication_status === 'pending') {
      toast('¡Visita enviada! Ahora avise a los vendedores.', 4000);
      openCommunication(visit.id);
    } else {
      toast(`¡Visita enviada y finalizada! ${visitState.storeName || ''} ${when ? '· ' + when : ''}`);
      loadVisitPage();
    }
  } catch (err) {
    toast('Error: ' + err.message);
  } finally {
    submittingVisit = false;
    btn.disabled = false;
    btn.textContent = 'Enviar Visita';
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ═══ HISTORY PAGE ════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════

async function loadHistoryPage() {
  const container = document.getElementById('history-list');
  container.innerHTML = '<p>Cargando...</p>';
  try {
    const visits = await apiGet('/visits/?limit=30');
    if (visits.length === 0) {
      container.innerHTML = '<p class="meta">No hay visitas aún.</p>';
      return;
    }
    container.innerHTML = visits.map(v => {
      const date = formatPrDate(v.start_time.endsWith('Z') ? v.start_time : v.start_time + 'Z', { dateStyle: 'medium', timeStyle: 'short' });
      const storeName = v.store ? v.store.name : `Tienda #${v.store_id}`;
      const photoCount = v.photos ? v.photos.length : 0;
      const actionCount = v.sku_actions ? v.sku_actions.length : 0;

      return `
        <div class="card" onclick="showVisitDetail(${v.id})">
          <h3>${storeName}</h3>
          <div class="meta">${date}</div>
          <div class="meta">${photoCount} foto(s) · ${actionCount} SKU(s) · ${v.status}</div>
        </div>
      `;
    }).join('');
  } catch (err) {
    container.innerHTML = '<p>Error cargando visitas.</p>';
  }
}

async function showVisitDetail(visitId, highlightGroupId = null, highlightPhotoType = null) {
  try {
    const v = await apiGet(`/visits/${visitId}`);
    const date = formatPrDate(v.start_time.endsWith('Z') ? v.start_time : v.start_time + 'Z', { dateStyle: 'medium', timeStyle: 'short' });
    const storeName = v.store ? v.store.name : `Tienda #${v.store_id}`;
    const storeId = v.store_id;
    const userName = v.user ? v.user.full_name : `Usuario #${v.user_id}`;

    const actionLabels = {
      'gondola_llena': 'Góndola Llena',
      'se_relleno': 'Se Rellenó',
      'orden': 'Orden',
      'agotado': 'Agotado',
      'unknown': 'Desconocido',
    };

    // Separate arrival photos from gondola photos
    const arrivalPhotos = (v.photos || []).filter(p => p.photo_type === 'arrival_proof');
    const gondolaPhotos = (v.photos || []).filter(p => !['arrival_proof', 'sku_photo', 'sku_photo_after'].includes(p.photo_type));

    // Group gondola photos by gondola_group_id
    const gondolaGroups = {};
    for (const photo of gondolaPhotos) {
      const groupId = photo.gondola_group_id || 'ungrouped';
      if (!gondolaGroups[groupId]) {
        gondolaGroups[groupId] = { before: null, after: null };
      }
      if (photo.photo_type === 'gondola_before') {
        gondolaGroups[groupId].before = photo;
      } else if (photo.photo_type === 'gondola_after') {
        gondolaGroups[groupId].after = photo;
      }
    }

    // Build arrival photos HTML
    let arrivalHtml = '';
    for (const photo of arrivalPhotos) {
      arrivalHtml += `
        <div class="photo-single" style="margin-top:12px;">
          <div class="meta">Foto de Llegada</div>
          <img src="${photo.file_path}" style="max-width:100%;border-radius:8px;">
        </div>`;
    }

    // Build side-by-side gondola groups HTML
    let gondolaHtml = '';
    const groupIds = Object.keys(gondolaGroups).filter(id => id !== 'ungrouped');
    if (groupIds.length > 0) {
      gondolaHtml = '<div class="gondola-compare-section" style="margin-top:16px;"><strong>Fotos de Góndola</strong></div>';
      groupIds.forEach((groupId, idx) => {
        const group = gondolaGroups[groupId];
        const isHighlighted = highlightGroupId === groupId;

        // Build comment button for before photo
        const beforeCommentBtn = group.before ? `
          <button class="photo-action-btn" onclick="event.stopPropagation(); commentOnImage(
            ${visitId}, ${storeId}, '${storeName.replace(/'/g, "\\'")}',
            ${group.before.id}, 'BEFORE', '${groupId}',
            '${group.before.file_path}', '${group.before.captured_at || ''}'
          )">
            <span>💬</span> Comentar
          </button>
        ` : '';

        // Build annotate button for before photo
        const beforeAnnotateBtn = group.before ? `
          <button class="photo-action-btn btn-annotate" onclick="event.stopPropagation(); annotatePhoto({
            visitId: ${visitId},
            storeId: ${storeId},
            storeName: '${storeName.replace(/'/g, "\\'")}',
            photoId: ${group.before.id},
            photoType: 'BEFORE',
            gondolaGroupId: '${groupId}',
            photoUrl: '${group.before.file_path}',
            capturedAt: '${group.before.captured_at || ''}',
            routeId: null
          })">
            <span>✏️</span> Anotar
          </button>
        ` : '';

        // Build comment button for after photo
        const afterCommentBtn = group.after ? `
          <button class="photo-action-btn" onclick="event.stopPropagation(); commentOnImage(
            ${visitId}, ${storeId}, '${storeName.replace(/'/g, "\\'")}',
            ${group.after.id}, 'AFTER', '${groupId}',
            '${group.after.file_path}', '${group.after.captured_at || ''}'
          )">
            <span>💬</span> Comentar
          </button>
        ` : '';

        // Build annotate button for after photo
        const afterAnnotateBtn = group.after ? `
          <button class="photo-action-btn btn-annotate" onclick="event.stopPropagation(); annotatePhoto({
            visitId: ${visitId},
            storeId: ${storeId},
            storeName: '${storeName.replace(/'/g, "\\'")}',
            photoId: ${group.after.id},
            photoType: 'AFTER',
            gondolaGroupId: '${groupId}',
            photoUrl: '${group.after.file_path}',
            capturedAt: '${group.after.captured_at || ''}',
            routeId: null
          })">
            <span>✏️</span> Anotar
          </button>
        ` : '';

        gondolaHtml += `
          <div class="photo-compare-group ${isHighlighted ? 'highlighted' : ''}" style="margin-top:12px;" data-group-id="${groupId}">
            <div class="compare-header meta">Grupo ${idx + 1}</div>
            <div class="photo-compare-row">
              <div class="photo-compare-col ${isHighlighted && highlightPhotoType === 'BEFORE' ? 'photo-highlighted' : ''}">
                <div class="compare-label">ANTES</div>
                ${group.before
                  ? `<img src="${group.before.file_path}" class="compare-img">
                     <div class="photo-card-actions">${beforeCommentBtn}${beforeAnnotateBtn}</div>`
                  : '<div class="compare-placeholder">Sin foto</div>'}
              </div>
              <div class="photo-compare-col ${isHighlighted && highlightPhotoType === 'AFTER' ? 'photo-highlighted' : ''}">
                <div class="compare-label">DESPUÉS</div>
                ${group.after
                  ? `<img src="${group.after.file_path}" class="compare-img">
                     <div class="photo-card-actions">${afterCommentBtn}${afterAnnotateBtn}</div>`
                  : '<div class="compare-placeholder">Sin foto</div>'}
              </div>
            </div>
          </div>`;
      });
    }

    const photosHtml = arrivalHtml + gondolaHtml;

    const actionsHtml = (v.sku_actions || []).filter(a => !a.segment).map(a => {
      const label = actionLabels[a.action_type] || a.action_type;
      const skuName = a.sku ? a.sku.name : `SKU #${a.sku_id}`;
      let badgeClass = 'yellow';
      if (a.action_type === 'orden') badgeClass = 'yellow';
      else if (a.action_type === 'agotado') badgeClass = 'red';
      else if (a.action_type === 'se_relleno') badgeClass = 'green';
      else if (a.action_type === 'gondola_llena') badgeClass = 'green';
      return `<div><span class="badge badge-${badgeClass}">${label}</span> ${skuName}</div>`;
    }).join('');

    // Show visit detail in a modal-like overlay or replace the current route queue content
    const detailContainer = document.getElementById('visit-detail-container') || createVisitDetailContainer();
    detailContainer.innerHTML = `
      <div class="card">
        <button class="btn btn-outline btn-sm" onclick="closeVisitDetail()" style="margin-bottom:12px;">← Atrás</button>
        <h3>${storeName}</h3>
        <div class="meta">${date} · ${userName}</div>
        ${v.latitude ? `<div class="meta">GPS: ${v.latitude.toFixed(5)}, ${v.longitude.toFixed(5)}</div>` : ''}
        <div id="visit-cajas-detail" style="margin-top:12px;"><p class="meta">Cargando conteos…</p></div>
        ${actionsHtml ? `<div style="margin-top:12px;"><strong>SKUs (formato anterior):</strong></div>${actionsHtml}` : ''}
        ${photosHtml}
      </div>
    `;
    detailContainer.style.display = 'block';
    loadVisitCajasDetail(v);

    // Scroll to highlighted group if navigating from chat
    if (highlightGroupId) {
      setTimeout(() => {
        const highlightedGroup = detailContainer.querySelector(`[data-group-id="${highlightGroupId}"]`);
        if (highlightedGroup) {
          highlightedGroup.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 100);
    }
  } catch (err) {
    toast('Error cargando detalles');
  }
}

// ── Visit detail: box counts (read-only, or editable by admins) ─────────

let cajasEdit = null;

async function loadVisitCajasDetail(v) {
  const el = document.getElementById('visit-cajas-detail');
  if (!el) return;
  try {
    const summaries = await apiGet(`/visits/${v.id}/sku-report/summary`);
    const reports = await loadCajasReports(v.id, summaries);
    const isAdmin = getUserRole() === 'admin';
    const submitted = v.status === 'submitted' || v.status === 'reviewed';
    cajasEdit = { visit: v, summaries, reports };

    const notes = v.notes ? escapeHtml(v.notes) : '<span class="meta">Sin observaciones</span>';
    el.innerHTML = `
      <div class="summary-item"><span>Estado:</span><span>${submitted ? 'Enviada' : 'En progreso'}${v.end_time ? ' · ' + formatPrDate(v.end_time + 'Z', { dateStyle: 'medium', timeStyle: 'short' }) : ''}</span></div>
      ${renderCajasSummary(reports, summaries)}
      ${renderPairsReview(reports, v)}
      <div id="visit-comm-detail"></div>
      <div style="margin-top:8px;"><strong>Observaciones de la visita</strong><div>${notes}</div></div>
      <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap;">
        ${isAdmin && submitted ? '<button class="btn btn-outline btn-sm" onclick="startCajasEdit()">✏️ Editar conteos</button>' : ''}
        <button class="btn btn-primary btn-sm" onclick="askAboutVisit(${v.id}, ${v.store_id}, '${escapeHtml((v.store?.name || '').replace(/'/g, "\\'"))}')">💬 Preguntar sobre esta visita</button>
        <button class="btn btn-outline btn-sm" onclick="showCajasHistory(${v.id})">Historial de cambios</button>
      </div>
      <div id="visit-cajas-history"></div>`;
    if (submitted) loadVisitCommDetail(v.id);
  } catch (err) {
    el.innerHTML = '<p class="meta">No se pudieron cargar los conteos.</p>';
  }
}

const COMM_STATUS_LABELS = {
  none: 'Finalizada (nada que ordenar)', done: 'Finalizada', pending: 'Comunicación pendiente',
  no_aplica: "Finalizada (Walmart, Sam's y Costco no llevan mensajes)",
};

// Visit detail: the seller messages exactly as generated, their evidence, and unassigned SKUs.
async function loadVisitCommDetail(visitId) {
  const el = document.getElementById('visit-comm-detail');
  if (!el) return;
  try {
    const d = await apiGet(`/visits/${visitId}/communication`);
    const rows = d.messages.map(m => m.seller_id === null ? `
      <div class="comm-detail-row is-unassigned">
        <b>⚠ Sin distribuidor asignado</b> · ${m.total_cajas} cajas para ordenar
        <ul class="comm-items">${m.items.map(i => `<li><span>${escapeHtml(i.sku_code || '')} – ${escapeHtml(i.sku_name)}</span><b>${i.cajas}</b></li>`).join('')}</ul>
      </div>` : `
      <div class="comm-detail-row">
        <div class="comm-detail-main">
          <div><b>${escapeHtml(m.seller_name)}</b> · ${m.items.length} SKUs · ${m.total_cajas} cajas para ordenar</div>
          <div class="meta">${m.evidence_at ? 'Enviado ' + formatPrDate(m.evidence_at, { dateStyle: 'short', timeStyle: 'short' }) : 'Sin evidencia de envío'}${m.opened_channel ? ` · abierto por ${m.opened_channel}` : ''}
            · ${m.response_at ? 'Respuesta ' + formatPrDate(m.response_at, { dateStyle: 'short', timeStyle: 'short' }) : 'Sin respuesta aún'}</div>
          <details class="comm-preview"><summary>Ver mensaje</summary><pre>${escapeHtml(m.message_text)}</pre></details>
        </div>
        <div class="gnd-photos">
          ${m.evidence_url ? `<button type="button" class="gnd-photo" onclick="openPhotoViewer('${escapeHtml(m.evidence_url)}', 'Envío · ${escapeHtml(m.seller_name)}')"><img src="${escapeHtml(m.evidence_url)}" alt="Envío"><span>Envío</span></button>` : ''}
          ${m.response_url ? `<button type="button" class="gnd-photo" onclick="openPhotoViewer('${escapeHtml(m.response_url)}', 'Respuesta · ${escapeHtml(m.seller_name)}')"><img src="${escapeHtml(m.response_url)}" alt="Respuesta"><span>Respuesta</span></button>` : ''}
        </div>
      </div>`).join('');
    el.innerHTML = `<div class="cajas-section">
      <div class="cajas-section-head"><strong>Comunicación a distribuidores</strong><span>${COMM_STATUS_LABELS[d.status] || '—'}</span></div>
      ${rows || `<p class="meta">${d.status === 'no_aplica' ? "Walmart, Sam's y Costco no llevan mensajes a vendedores." : 'No hubo cajas para ordenar.'}</p>`}
    </div>`;
  } catch (err) {
    el.innerHTML = '';
  }
}

function startCajasEdit() {
  const { visit, summaries, reports } = cajasEdit;
  const el = document.getElementById('visit-cajas-detail');
  const sections = summaries.filter(s => s.status !== 'no_aplica').map(s => {
    const report = reports[s.segment];
    const rows = report.skus.map(sku => {
      const c = report.counts[sku.id];
      if (isNotBought(report, sku.id)) {
        return `<tr><td>${escapeHtml(sku.name)}</td><td class="num" colspan="3">No se compra</td></tr>`;
      }
      const input = (key, label) => `<input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4"
        aria-label="${label} — ${escapeHtml(sku.name)}" data-segment="${s.segment}" data-sku="${sku.id}" data-key="${key}" value="${c[key] ?? ''}">`;
      if (isAgotado(report, sku.id)) {  // agotado: puestas stay 0
        return `<tr><td>${escapeHtml(sku.name)} <span class="comm-chip is-agotado">📦 Agotado</span></td><td class="num">0</td><td class="num">${input('f', 'Cajas para ordenar')}</td><td class="num">—</td></tr>`;
      }
      return `<tr><td>${escapeHtml(sku.name)}</td><td class="num">${input('p', 'Cajas puestas')}</td><td class="num">${input('f', 'Cajas para ordenar')}</td><td class="num">${input('i', 'Inventario')}</td></tr>`;
    }).join('');
    return `<div class="cajas-section">
      <div class="cajas-section-head"><strong>${SEGMENT_LABELS_NEW[s.segment]}</strong></div>
      <table class="cajas-table"><thead><tr><th scope="col">SKU</th><th scope="col" class="num">Puestas</th><th scope="col" class="num">Para ordenar</th><th scope="col" class="num">Inventario</th></tr></thead><tbody>${rows}</tbody></table>
    </div>`;
  }).join('');
  el.innerHTML = `
    <p class="meta">Editando como administrador. Cada cambio queda registrado en el historial.</p>
    ${sections}
    <div class="form-group" style="margin-top:12px;">
      <label for="cajas-edit-notes">Observaciones de la visita</label>
      <textarea id="cajas-edit-notes" rows="3">${escapeHtml(visit.notes || '')}</textarea>
    </div>
    <div style="display:flex; gap:8px;">
      <button class="btn btn-outline" onclick="loadVisitCajasDetail(cajasEdit.visit)">Cancelar</button>
      <button class="btn btn-primary" style="flex:1;" onclick="saveCajasEdit(this)">Guardar cambios</button>
    </div>`;
}

async function saveCajasEdit(btn) {
  const { visit, reports } = cajasEdit;
  const inputs = [...document.querySelectorAll('#visit-cajas-detail input[data-sku]')];
  for (const input of inputs) {
    if (input.dataset.key === 'i' && input.value.trim() === '') {  // inventory is optional
      reports[input.dataset.segment].counts[input.dataset.sku].i = null;
      continue;
    }
    if (!/^\d+$/.test(input.value.trim())) {
      input.focus();
      toast('Cada conteo debe ser un número entero (0 o más)');
      return;
    }
    const report = reports[input.dataset.segment];
    if (isAgotado(report, Number(input.dataset.sku)) && parseInt(input.value, 10) < 1) {
      input.focus();
      toast('Un SKU agotado necesita al menos 1 caja para ordenar');
      return;
    }
    report.counts[input.dataset.sku][input.dataset.key] = parseInt(input.value, 10);
  }
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  try {
    for (const [segment, report] of Object.entries(reports)) {
      await apiPut(`/visits/${visit.id}/sku-report`, { segment, items: skuReportItems(report) });
    }
    const notes = document.getElementById('cajas-edit-notes').value;
    if (notes !== (visit.notes || '')) {
      await apiPut(`/visits/${visit.id}/notes`, { notes });
      visit.notes = notes;
    }
    toast('Cambios guardados');
    loadVisitCajasDetail(visit);
  } catch (err) {
    toast('Error guardando: ' + err.message);
    btn.disabled = false;
    btn.textContent = 'Guardar cambios';
  }
}

async function showCajasHistory(visitId) {
  const el = document.getElementById('visit-cajas-history');
  el.innerHTML = '<p class="meta">Cargando historial…</p>';
  try {
    const events = await apiGet(`/visits/${visitId}/sku-report/history`);
    const fieldLabel = { cajas_puestas: 'Puestas', cajas_faltaron: 'Para ordenar', no_se_compra: 'No se compra', agotado: 'Agotado', inventario: 'Inventario' };
    const val = x => (x === null ? '—' : x);
    el.innerHTML = events.length ? `<ul class="cajas-history">${events.map(e => `
      <li>${formatPrDate(e.changed_at, { dateStyle: 'short', timeStyle: 'short' })} · ${escapeHtml(e.changed_by || '')}${e.after_submission ? ' (corrección)' : ''}<br>
        ${escapeHtml(e.sku_name || 'SKU ' + e.sku_id)} — ${fieldLabel[e.field]}: ${val(e.old_value)} → ${val(e.new_value)}</li>`).join('')}</ul>`
      : '<p class="meta">Sin cambios registrados.</p>';
  } catch (err) {
    el.innerHTML = '<p class="meta">No se pudo cargar el historial.</p>';
  }
}

function createVisitDetailContainer() {
  const container = document.createElement('div');
  container.id = 'visit-detail-container';
  container.className = 'visit-detail-overlay';
  // On <body> (it's a fixed overlay) so it also opens from the dashboard
  document.body.appendChild(container);
  return container;
}

function closeVisitDetail() {
  const container = document.getElementById('visit-detail-container');
  if (container) {
    container.style.display = 'none';
    container.innerHTML = '';
  }
  // Admin corrections made in the detail show up right away
  if (document.getElementById('page-dashboard')?.classList.contains('active')) refreshDashboard();
}

function openDashboardVisit(visitId) {
  showVisitDetail(visitId);
}

// ══════════════════════════════════════════════════════════════════════════
// ═══ ROUTE HISTORY PAGE (Admin Visit Administration) ══════════════════════
// ══════════════════════════════════════════════════════════════════════════

let imageViewerState = {
  scale: 1,
  translateX: 0,
  translateY: 0,
  initialDistance: 0,
  initialScale: 1,
};

function openImageViewer(src) {
  let modal = document.getElementById('image-viewer-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'image-viewer-modal';
    modal.className = 'image-viewer-modal';
    modal.innerHTML = `
      <div class="image-viewer-content">
        <button class="image-viewer-close" onclick="closeImageViewer()">×</button>
        <img class="image-viewer-img" src="" alt="Vista ampliada">
      </div>
    `;
    document.body.appendChild(modal);

    const content = modal.querySelector('.image-viewer-content');
    content.addEventListener('touchstart', handleImageTouchStart, { passive: false });
    content.addEventListener('touchmove', handleImageTouchMove, { passive: false });
    content.addEventListener('touchend', handleImageTouchEnd);
    content.addEventListener('dblclick', handleImageDoubleTap);
  }

  imageViewerState = { scale: 1, translateX: 0, translateY: 0, initialDistance: 0, initialScale: 1 };
  const img = modal.querySelector('.image-viewer-img');
  img.src = src;
  img.style.transform = 'scale(1) translate(0, 0)';

  modal.style.display = 'flex';
  document.body.style.overflow = 'hidden';
}

function closeImageViewer() {
  const modal = document.getElementById('image-viewer-modal');
  if (modal) {
    modal.style.display = 'none';
    document.body.style.overflow = '';
  }
}

function handleImageTouchStart(e) {
  if (e.touches.length === 2) {
    e.preventDefault();
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    imageViewerState.initialDistance = Math.sqrt(dx * dx + dy * dy);
    imageViewerState.initialScale = imageViewerState.scale;
  }
}

function handleImageTouchMove(e) {
  if (e.touches.length === 2) {
    e.preventDefault();
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    const distance = Math.sqrt(dx * dx + dy * dy);
    const scaleChange = distance / imageViewerState.initialDistance;

    imageViewerState.scale = Math.max(0.5, Math.min(5, imageViewerState.initialScale * scaleChange));
    updateImageTransform();
  }
}

function handleImageTouchEnd(e) {
  if (imageViewerState.scale < 1) {
    imageViewerState.scale = 1;
    imageViewerState.translateX = 0;
    imageViewerState.translateY = 0;
    updateImageTransform();
  }
}

function handleImageDoubleTap(e) {
  e.preventDefault();
  if (imageViewerState.scale > 1) {
    imageViewerState.scale = 1;
    imageViewerState.translateX = 0;
    imageViewerState.translateY = 0;
  } else {
    imageViewerState.scale = 2.5;
  }
  updateImageTransform();
}

function updateImageTransform() {
  const modal = document.getElementById('image-viewer-modal');
  const img = modal?.querySelector('.image-viewer-img');
  if (img) {
    img.style.transform = `scale(${imageViewerState.scale}) translate(${imageViewerState.translateX}px, ${imageViewerState.translateY}px)`;
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ═══ DASHBOARD PAGE ══════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════

async function loadDashboardPage() {
  await loadNotesSummary();
  try {
    const regions = await apiGet('/dashboard/regions');
    const regionFilter = document.getElementById('filter-region');
    regionFilter.innerHTML = '<option value="">Todas las Regiones</option>' +
      regions.map(r => `<option value="${r}">${r}</option>`).join('');
    await refreshDashboard();
  } catch (err) {
    toast('Error cargando dashboard');
  }
}

// Dashboard date filter state
let dashboardDateFilter = null; // 'today' | 'week' | 'month' | 'custom' | null

function setDateFilter(range) {
  // Toggle off if clicking the same filter
  if (dashboardDateFilter === range) {
    dashboardDateFilter = null;
  } else {
    dashboardDateFilter = range;
  }

  // Clear custom date inputs when using quick filters
  document.getElementById('filter-date-from').value = '';
  document.getElementById('filter-date-to').value = '';

  // Update button states
  document.querySelectorAll('.quick-filter-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.range === dashboardDateFilter);
  });

  refreshDashboard();
}

function setCustomDateFilter() {
  const dateFrom = document.getElementById('filter-date-from').value;
  const dateTo = document.getElementById('filter-date-to').value;

  // Clear quick filter buttons
  dashboardDateFilter = (dateFrom || dateTo) ? 'custom' : null;
  document.querySelectorAll('.quick-filter-btn').forEach(btn => {
    btn.classList.remove('active');
  });

  refreshDashboard();
}

function getDateRange(range) {
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const dd = String(today.getDate()).padStart(2, '0');
  const todayStr = `${yyyy}-${mm}-${dd}`;

  if (range === 'today') {
    return { from: todayStr, to: todayStr };
  } else if (range === 'week') {
    const dayOfWeek = today.getDay();
    const monday = new Date(today);
    monday.setDate(today.getDate() - (dayOfWeek === 0 ? 6 : dayOfWeek - 1));
    const mmMon = String(monday.getMonth() + 1).padStart(2, '0');
    const ddMon = String(monday.getDate()).padStart(2, '0');
    return { from: `${monday.getFullYear()}-${mmMon}-${ddMon}`, to: todayStr };
  } else if (range === 'month') {
    return { from: `${yyyy}-${mm}-01`, to: todayStr };
  }
  return { from: null, to: null };
}

let cajasDashboard = { rows: [], qs: '', expanded: null, nscOnly: false };

async function refreshDashboard() {
  const region = document.getElementById('filter-region').value;
  const section = document.getElementById('filter-section').value;

  let dateFrom, dateTo;
  if (dashboardDateFilter === 'custom') {
    dateFrom = document.getElementById('filter-date-from').value;
    dateTo = document.getElementById('filter-date-to').value;
  } else {
    const range = getDateRange(dashboardDateFilter);
    dateFrom = range.from;
    dateTo = range.to;
  }

  const params = new URLSearchParams();
  if (region) params.set('region', region);
  if (section) params.set('section', section);
  if (dateFrom) params.set('date_from', dateFrom);
  if (dateTo) params.set('date_to', dateTo);
  const qs = params.toString();

  const listEl = document.getElementById('cajas-store-list');
  try {
    const report = await apiGet(`/reports/cajas?group_by=store${qs ? '&' + qs : ''}`);
    const t = report.totals;
    document.getElementById('stat-visits').textContent = t.visits;
    document.getElementById('stat-puestas').textContent = t.cajas_puestas.toLocaleString('es-PR');
    document.getElementById('stat-faltaron').textContent = t.cajas_faltaron.toLocaleString('es-PR');
    document.getElementById('stat-pending-reply').textContent = t.visits_pending_reply;
    document.getElementById('stat-nsc').textContent = t.no_se_compra;
    // The "No se compra" filter stays on when the date/region filters change: it narrows whatever is loaded
    cajasDashboard = { rows: report.rows, qs, expanded: null, nscOnly: cajasDashboard.nscOnly, programStart: cajasDashboard.programStart };
    renderCajasStores();
  } catch (err) {
    listEl.innerHTML = `<p class="meta">No se pudo cargar el dashboard: ${escapeHtml(err.message)}</p>`;
  }
}

// Stacked bar: puestas then faltaron, length relative to the largest opportunity in view.
function cajasBar(p, f, max, label) {
  if (!max || p + f === 0) return `<div class="cajas-bar is-empty" aria-hidden="true"></div>`;
  const pct = v => `${(v / max) * 100}%`;
  return `<div class="cajas-bar" role="img" aria-label="${escapeHtml(label)}: ${p} puestas, ${f} para ordenar">
    ${p ? `<span class="cajas-seg cajas-seg-p" style="width:${pct(p)}" title="${p} cajas puestas"></span>` : ''}
    ${f ? `<span class="cajas-seg cajas-seg-f" style="width:${pct(f)}" title="${f} cajas para ordenar"></span>` : ''}
  </div>`;
}

function sortCajasRows(rows, by) {
  const sorted = [...rows];
  if (by === 'puestas') sorted.sort((a, b) => b.cajas_puestas - a.cajas_puestas);
  else if (by === 'name') sorted.sort((a, b) => (a.label || '').localeCompare(b.label || '', 'es'));
  else if (by === 'pending_reply') sorted.sort((a, b) => b.visits_pending_reply - a.visits_pending_reply);
  else if (by === 'nsc') sorted.sort((a, b) => b.no_se_compra - a.no_se_compra || (a.label || '').localeCompare(b.label || '', 'es'));
  else sorted.sort((a, b) => b.cajas_faltaron - a.cajas_faltaron || b.cajas_puestas - a.cajas_puestas);
  return sorted;
}

// "SKUs que no se compran" card: show only the stores (already filtered by date, region,
// section and search) with SKUs marked No se compra. Tapping again shows all of them.
function toggleNscFilter(force) {
  cajasDashboard.nscOnly = typeof force === 'boolean' ? force : !cajasDashboard.nscOnly;
  if (cajasDashboard.nscOnly) document.getElementById('cajas-sort').value = 'nsc';
  else if (document.getElementById('cajas-sort').value === 'nsc') document.getElementById('cajas-sort').value = 'faltaron';
  renderCajasStores();
  if (cajasDashboard.nscOnly) document.getElementById('cajas-store-list').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function sortDashboardBy(value) {
  document.getElementById('cajas-sort').value = value;
  renderCajasStores();
  document.getElementById('cajas-store-list').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Distributor messages of a store or visit still waiting for the reply screenshot.
// (Sending is required to close a visit, so "not sent" isn't tracked here.)
function commBadges(r, perVisit = false) {
  const chips = [commChip(r, perVisit), !perVisit && r.no_se_compra
    ? `<span class="comm-chip is-nsc">🚫 ${r.no_se_compra} SKU${r.no_se_compra === 1 ? '' : 's'} no se compra${r.no_se_compra === 1 ? '' : 'n'}</span>` : '',
    !perVisit && r.agotado
    ? `<span class="comm-chip is-agotado">📦 ${r.agotado} agotado${r.agotado === 1 ? '' : 's'}</span>` : ''].filter(Boolean);
  return chips.length ? `<span class="comm-chips">${chips.join('')}</span>` : '';
}

function commChip(r, perVisit) {
  if (!r.messages_total) return '';
  const reply = perVisit ? r.messages_pending_reply : r.visits_pending_reply;
  const unit = perVisit ? `mensaje${reply === 1 ? '' : 's'}` : `visita${reply === 1 ? '' : 's'}`;
  const chip = reply
    ? `<span class="comm-chip is-reply">📥 ${reply} ${unit} sin respuesta</span>`
    : '<span class="comm-chip is-ok">✓ Respuestas recibidas</span>';
  return chip;
}

const searchKey = t => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function renderCajasStores() {
  const listEl = document.getElementById('cajas-store-list');
  const query = searchKey(document.getElementById('filter-store-search')?.value.trim());
  const matches = text => !query || query.split(/\s+/).every(w => searchKey(text).includes(w));
  const nscOnly = cajasDashboard.nscOnly;
  const rows = sortCajasRows(cajasDashboard.rows, document.getElementById('cajas-sort').value)
    .filter(r => matches(`${r.label} ${r.region || ''}`) && (!nscOnly || r.no_se_compra > 0));
  const card = document.getElementById('stat-nsc-card');
  card.classList.toggle('is-active', nscOnly);
  card.setAttribute('aria-pressed', nscOnly);
  const nscStores = cajasDashboard.rows.filter(r => r.no_se_compra > 0).length;
  document.getElementById('cajas-active-filter').innerHTML = nscOnly ? `
    <div class="cajas-filter-chip" role="status">🚫 Solo tiendas con SKUs que no se compran (${nscStores} de ${cajasDashboard.rows.length})
      <button type="button" onclick="toggleNscFilter(false)" aria-label="Quitar filtro de SKUs que no se compran">Quitar ✕</button></div>` : '';
  // While searching, also list matching stores without visits in this period (to leave them notes)
  const withData = new Set(cajasDashboard.rows.map(r => r.key));
  const others = query && !nscOnly ? notesAdmin.allStores
    .filter(s => !withData.has(s.id) && matches(`${s.name} ${s.pueblo || ''} ${s.region || ''}`))
    .sort((a, b) => a.name.localeCompare(b.name, 'es')) : [];
  const countEl = document.getElementById('cajas-search-count');
  if (countEl) countEl.textContent = query ? `${rows.length} de ${cajasDashboard.rows.length} tiendas con visitas` : '';
  const othersHtml = others.length ? `
    <p class="meta cajas-others-title">Sin visitas en este período (${others.length})</p>
    ${others.map(s => `<div class="cajas-store cajas-store-empty"><div class="cajas-store-top">
      <div class="cajas-store-row"><div class="cajas-store-name"><strong>${escapeHtml(s.name)}</strong><span>${escapeHtml(s.region || '')} · sin visitas enviadas</span></div></div>
      ${notesButton(s.id, s.name)}</div></div>`).join('')}` : '';
  if (!rows.length) {
    listEl.innerHTML = (query ? `<p class="meta">Ninguna tienda con visitas coincide con "${escapeHtml(document.getElementById('filter-store-search').value.trim())}".</p>`
      : `<p class="meta">${nscOnly ? 'Ninguna tienda tiene SKUs marcados No se compra con estos filtros.' : 'No hay visitas enviadas con estos filtros.'}</p>`) + othersHtml;
    return;
  }
  const max = Math.max(...rows.map(r => r.placement_opportunity));
  listEl.innerHTML = rows.map(r => `
    <div class="cajas-store ${cajasDashboard.expanded === r.key ? 'is-open' : ''}">
      <div class="cajas-store-top">
      <button type="button" class="cajas-store-row" aria-expanded="${cajasDashboard.expanded === r.key}" onclick="toggleCajasStore(${r.key})">
        <div class="cajas-store-name">
          <strong>${escapeHtml(r.label || 'Tienda ' + r.key)}</strong>
          <span>${escapeHtml(r.region || '')} · ${r.visits} visita${r.visits === 1 ? '' : 's'}${r.last_visit_at ? ' · última ' + formatPrDate(r.last_visit_at, { dateStyle: 'medium' }) : ''}</span>
          ${commBadges(r)}
        </div>
        <div class="cajas-store-nums">
          <span><b>${r.cajas_puestas}</b> puestas</span>
          <span><b>${r.cajas_faltaron}</b> para ordenar</span>
        </div>
        ${cajasBar(r.cajas_puestas, r.cajas_faltaron, max, r.label || '')}
      </button>
      ${notesButton(r.key, r.label || 'Tienda ' + r.key)}
      </div>
      <div class="cajas-store-detail" id="cajas-detail-${r.key}">${cajasDashboard.expanded === r.key ? '<p class="meta">Cargando SKUs…</p>' : ''}</div>
    </div>`).join('') + othersHtml;
  if (cajasDashboard.expanded) loadCajasStoreDetail(cajasDashboard.expanded);
}

function toggleCajasStore(storeId) {
  cajasDashboard.expanded = cajasDashboard.expanded === storeId ? null : storeId;
  renderCajasStores();
}

// ── Weekly chart in a store's detail ───────────────────────────────────────
// One column per week (Monday–Sunday, Puerto Rico time): cajas puestas stacked under
// cajas para ordenar. Weeks without a visit stay on the axis, empty, marked "sin visita".
// The timeline runs from the dashboard's date filter, or else from the week of the first
// submitted visit in the app, to the current week, so every store shares the same weeks.

const prYmd = date => new Intl.DateTimeFormat('en-CA', { timeZone: PR_TIME_ZONE }).format(new Date(date));  // YYYY-MM-DD

function weekStart(ymd) {  // Monday of that week, as YYYY-MM-DD
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function shortDay(ymd, withYear = false) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('es-PR', { timeZone: 'UTC', day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) }).replace('.', '');
}

// The first day with a submitted visit anywhere in the app (cached for the session).
async function cajasProgramStart() {
  if (cajasDashboard.programStart !== undefined) return cajasDashboard.programStart;
  try {
    const byDate = await apiGet('/reports/cajas?group_by=date');
    cajasDashboard.programStart = byDate.rows.map(r => r.key).sort()[0] || null;
  } catch (err) {
    cajasDashboard.programStart = null;
  }
  return cajasDashboard.programStart;
}

function weeklyCajasChart(visitRows, programStart) {
  const params = new URLSearchParams(cajasDashboard.qs);
  const today = prYmd(new Date());
  const visitDays = visitRows.map(v => prYmd(v.last_visit_at));
  const from = params.get('date_from') || programStart || visitDays.sort()[0] || today;
  const to = [params.get('date_to') || today, today].sort()[0];
  const weeks = [];
  for (let w = weekStart(from); w <= weekStart(to) && weeks.length < 260; w = addDays(w, 7)) {
    weeks.push({ start: w, visits: 0, p: 0, f: 0 });
  }
  const byStart = Object.fromEntries(weeks.map(w => [w.start, w]));
  visitRows.forEach(v => {
    const w = byStart[weekStart(prYmd(v.last_visit_at))];
    if (!w) return;
    w.visits += 1; w.p += v.cajas_puestas; w.f += v.cajas_faltaron;
  });
  if (!weeks.length) return '';
  const max = Math.max(1, ...weeks.map(w => w.p + w.f));
  const step = max <= 5 ? 1 : max <= 10 ? 2 : max <= 25 ? 5 : max <= 50 ? 10 : Math.pow(10, Math.floor(Math.log10(max))) * (max / Math.pow(10, Math.floor(Math.log10(max))) > 5 ? 2 : 1);
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let t = 0; t <= top; t += step) ticks.push(t);
  const visited = weeks.filter(w => w.visits).length;
  const pct = v => `${(v / top) * 100}%`;
  const range = w => `${shortDay(w.start)} – ${shortDay(addDays(w.start, 6), true)}`;
  const tip = w => w.visits
    ? `Semana del ${range(w)} · ${w.visits} visita${w.visits === 1 ? '' : 's'} · ${w.p} puestas · ${w.f} para ordenar`
    : `Semana del ${range(w)} · sin visita`;
  const cols = weeks.map((w, i) => {
    const firstOfYear = i === 0 || w.start.slice(0, 4) !== weeks[i - 1].start.slice(0, 4);
    return `<button type="button" class="wk-col ${w.visits ? '' : 'is-empty'}" aria-label="${tip(w)}" data-tip="${tip(w)}">
      <span class="wk-plot">
        ${w.visits && w.p + w.f ? `<span class="wk-total" style="bottom:${pct(w.p + w.f)}">${w.p + w.f}</span>` : ''}
        ${w.visits ? `<span class="wk-stack" style="height:${pct(w.p + w.f)}">
            ${w.f ? `<span class="wk-seg wk-f" style="flex:${w.f}"></span>` : ''}
            ${w.p ? `<span class="wk-seg wk-p" style="flex:${w.p}"></span>` : ''}</span>
          ${w.p + w.f === 0 ? '<span class="wk-zero" title="Visita sin cajas"></span>' : ''}`
          : '<span class="wk-none" aria-hidden="true"></span>'}
      </span>
      <span class="wk-label">${shortDay(w.start, firstOfYear && weeks.length > 1 && i > 0)}</span>
      <span class="wk-sub">${w.visits ? `${w.visits} visita${w.visits === 1 ? '' : 's'}` : 'sin visita'}</span>
    </button>`;
  }).join('');
  return `
    <section class="wk-chart" aria-label="Cajas por semana">
      <div class="wk-head">
        <div><strong>Cajas por semana</strong>
          <span class="meta">${visited} de ${weeks.length} semana${weeks.length === 1 ? '' : 's'} con visita</span></div>
        <div class="cajas-legend" aria-hidden="true">
          <span><span class="cajas-swatch cajas-swatch-p"></span>Puestas</span>
          <span><span class="cajas-swatch cajas-swatch-f"></span>Para ordenar</span>
        </div>
      </div>
      <div class="wk-body">
        <div class="wk-axis" aria-hidden="true">${ticks.map(t => `<span style="bottom:${pct(t)}">${t}</span>`).join('')}</div>
        <div class="wk-scroll" tabindex="0" aria-label="Semanas; deslice para ver más">
          <div class="wk-cols"><div class="wk-grid" aria-hidden="true">${ticks.map(t => `<span style="bottom:${pct(t)}"></span>`).join('')}</div>${cols}</div>
        </div>
      </div>
      <p class="wk-tip" role="status" aria-live="polite"></p>
      <details class="wk-table"><summary>Ver tabla</summary>
        <table class="cajas-table"><thead><tr><th scope="col">Semana</th><th scope="col" class="num">Visitas</th><th scope="col" class="num">Puestas</th><th scope="col" class="num">Para ordenar</th></tr></thead>
        <tbody>${[...weeks].reverse().map(w => `<tr class="${w.visits ? '' : 'wk-row-empty'}"><td>${range(w)}</td>
          <td class="num">${w.visits || '—'}</td><td class="num">${w.visits ? w.p : '—'}</td><td class="num">${w.visits ? w.f : '—'}</td></tr>`).join('')}</tbody></table>
      </details>
    </section>`;
}

// Hover/tap on a week shows its numbers under the chart; the newest weeks start in view.
document.addEventListener('pointerover', e => {
  const col = e.target.closest?.('.wk-col');
  if (col) col.closest('.wk-chart').querySelector('.wk-tip').textContent = col.dataset.tip;
});
document.addEventListener('focusin', e => {
  const col = e.target.closest?.('.wk-col');
  if (col) col.closest('.wk-chart').querySelector('.wk-tip').textContent = col.dataset.tip;
});
new MutationObserver(() => {
  document.querySelectorAll('.wk-scroll:not([data-scrolled])').forEach(el => {
    el.dataset.scrolled = '1';
    el.scrollLeft = el.scrollWidth;
  });
}).observe(document.documentElement, { childList: true, subtree: true });

async function loadCajasStoreDetail(storeId) {
  const el = document.getElementById(`cajas-detail-${storeId}`);
  try {
    const qs = cajasDashboard.qs ? '&' + cajasDashboard.qs : '';
    const [bySku, byVisit] = await Promise.all([
      apiGet(`/reports/cajas?group_by=sku&store_id=${storeId}${qs}`),
      apiGet(`/reports/cajas?group_by=visit&store_id=${storeId}${qs}`),
    ]);
    const firstDay = await cajasProgramStart();
    if (cajasDashboard.expanded !== storeId || !el.isConnected) return;
    const skus = [...bySku.rows].sort((a, b) => b.cajas_faltaron - a.cajas_faltaron || b.cajas_puestas - a.cajas_puestas);
    const visits = [...byVisit.rows].sort((a, b) => (b.last_visit_at || '').localeCompare(a.last_visit_at || ''));
    el.innerHTML = weeklyCajasChart(byVisit.rows, firstDay) + `
      <table class="cajas-table">
        <thead><tr><th scope="col">SKU</th><th scope="col" class="num">Puestas</th><th scope="col" class="num">Para ordenar</th><th scope="col" class="num" title="Cajas en inventario contadas en la visita más reciente que las contó">Inventario</th></tr></thead>
        <tbody>${skus.map(s => !s.sku_records ? `<tr class="cajas-nsc-row">
          <td>${escapeHtml(s.label || 'SKU ' + s.key)}</td>
          <td class="num" colspan="3">🚫 No se compra${s.no_se_compra_records > 1 ? ` (${s.no_se_compra_records} visitas)` : ''}</td>
</tr>` : `<tr>
          <td>${escapeHtml(s.label || 'SKU ' + s.key)}${s.no_se_compra ? ` <span class="comm-chip is-nsc">No se compra en ${s.no_se_compra_records} visita${s.no_se_compra_records === 1 ? '' : 's'}</span>` : ''}${s.agotado ? ` <span class="comm-chip is-agotado">📦 Agotado en ${s.agotado_records} visita${s.agotado_records === 1 ? '' : 's'}</span>` : ''}</td>
          <td class="num">${s.cajas_puestas}</td>
          <td class="num ${s.cajas_faltaron ? 'skr-f' : ''}">${s.cajas_faltaron}</td>
          <td class="num">${s.inventario_ultimo ?? '—'}${s.inventario_ultimo !== null && s.inventario_ultimo_at ? `<span class="inv-date">${formatPrDate(s.inventario_ultimo_at, { day: 'numeric', month: 'short' })}</span>` : ''}</td>
</tr>`).join('')}</tbody>
      </table>
      <div class="cajas-visits">
        <strong>Visitas</strong>
        ${visits.map(v => `<button type="button" class="cajas-visit-link" onclick="openDashboardVisit(${v.key})">
          ${formatPrDate(v.last_visit_at, { dateStyle: 'medium', timeStyle: 'short' })} · ${v.cajas_puestas} puestas · ${v.cajas_faltaron} para ordenar →
          ${commBadges(v, true)}</button>`).join('')}
      </div>`;
  } catch (err) {
    if (el.isConnected) el.innerHTML = `<p class="meta">No se pudieron cargar los SKUs: ${escapeHtml(err.message)}</p>`;
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ═══ APPROVALS PAGE (Workflow A) ═════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════

let approvalsState = { storeId: null, allSkus: [], currentApprovals: [] };

async function loadApprovalsPage() {
  try {
    const stores = await apiGet('/stores/');
    const sel = document.getElementById('approval-store-select');
    sel.innerHTML = '<option value="">Seleccione una tienda...</option>' +
      stores.map(s => `<option value="${s.id}">${s.name} (${s.region})</option>`).join('');
    document.getElementById('approval-editor').style.display = 'none';
  } catch (err) {
    toast('Error cargando tiendas');
  }
}

async function loadStoreApprovals() {
  const storeId = document.getElementById('approval-store-select').value;
  if (!storeId) {
    document.getElementById('approval-editor').style.display = 'none';
    return;
  }

  approvalsState.storeId = parseInt(storeId);

  try {
    const [allSkus, approvals] = await Promise.all([
      apiGet('/skus/'),
      apiGet(`/approvals/?store_id=${storeId}&effective=true`),
    ]);

    approvalsState.allSkus = allSkus;
    approvalsState.currentApprovals = approvals;

    const approvedIds = new Set(approvals.map(a => a.sku_id));

    // Group SKUs by section
    const sections = ['produce', 'provisiones', 'congelados'];
    const grouped = { produce: [], provisiones: [], congelados: [] };

    allSkus.forEach(sku => {
      const section = sku.section || 'provisiones';
      if (grouped[section]) {
        grouped[section].push(sku);
      } else {
        grouped.provisiones.push(sku);
      }
    });

    const skuList = document.getElementById('approval-sku-list');
    skuList.innerHTML = sections.map(section => {
      const sectionSkus = grouped[section];
      if (sectionSkus.length === 0) return '';

      return `
        <li class="approval-section-header">${SECTION_LABELS[section]}</li>
        ${sectionSkus.map(sku => `
          <li class="approval-item">
            <input type="checkbox" id="sku-${sku.id}" value="${sku.id}" ${approvedIds.has(sku.id) ? 'checked' : ''}>
            <label for="sku-${sku.id}">${sku.code ? `<b>${escapeHtml(sku.code)}</b> · ` : ''}${escapeHtml(sku.name)}</label>
          </li>
        `).join('')}
      `;
    }).join('');

    document.getElementById('approval-editor').style.display = 'block';
  } catch (err) {
    toast('Error cargando SKUs aprobados');
  }
}

async function saveApprovals() {
  const checkboxes = document.querySelectorAll('#approval-sku-list input[type="checkbox"]');
  const selectedIds = Array.from(checkboxes).filter(cb => cb.checked).map(cb => parseInt(cb.value));

  // Get current quarter (e.g., "2026-Q1")
  const now = new Date();
  const quarter = `${now.getFullYear()}-Q${Math.ceil((now.getMonth() + 1) / 3)}`;

  try {
    await apiPut('/approvals/bulk', {
      store_id: approvalsState.storeId,
      quarter: quarter,
      sku_ids: selectedIds,
    });
    toast('Cambios guardados');
  } catch (err) {
    toast('Error guardando: ' + err.message);
  }
}

// ── Import approvals from Excel (add-only) ─────────────────────────────────
let approvalImportFile = null;

function importProblemList(title, items) {
  if (!items.length) return '';
  return `<details class="imp-problems"><summary>${title} (${items.length})</summary>
    <ul>${items.map(i => `<li><b>${escapeHtml(i.label)}</b> — ${escapeHtml(i.reason)}</li>`).join('')}</ul></details>`;
}

function renderApprovalImport(r) {
  const el = document.getElementById('imp-result');
  const stores = r.stores.filter(s => s.nuevos > 0);
  el.innerHTML = `
    <div class="imp-summary ${r.applied ? 'is-done' : ''}">
      ${r.applied
        ? `<p><b>✓ Listo:</b> se agregaron <b>${r.new_approvals}</b> aprobaciones en ${stores.length} tiendas (${r.quarter}). No se quitó nada.</p>`
        : `<p>Archivo <b>${escapeHtml(approvalImportFile.name)}</b> · formato: ${escapeHtml(r.layout)} · ${r.rows} filas</p>
           <ul class="imp-stats">
             <li><b>${r.new_approvals}</b> aprobaciones nuevas</li>
             <li><b>${r.already_approved}</b> ya estaban aprobadas</li>
             <li><b>${r.stores_matched}</b> tiendas reconocidas</li>
           </ul>`}
      ${stores.length ? `<details ${r.applied ? '' : 'open'}><summary>Tiendas con productos nuevos (${stores.length})</summary>
        <table class="imp-table"><thead><tr><th scope="col">Tienda</th><th scope="col" class="num">Nuevos</th><th scope="col" class="num">Total después</th></tr></thead>
        <tbody>${stores.map(s => `<tr><td>${escapeHtml(s.store)}</td><td class="num">+${s.nuevos}</td><td class="num">${s.total_despues}</td></tr>`).join('')}</tbody></table></details>` : ''}
      ${importProblemList('Tiendas que no se reconocieron', r.unmatched_stores)}
      ${importProblemList('Productos que no se reconocieron', r.unmatched_skus)}
      ${(r.unmatched_stores.length || r.unmatched_skus.length) && !r.applied
        ? '<p class="meta">Las filas no reconocidas se ignoran. Corrija los nombres en el archivo y vuelva a subirlo si las necesita.</p>' : ''}
      ${!r.applied ? `<div class="imp-actions">
          <button type="button" class="btn btn-primary" ${r.new_approvals ? '' : 'disabled'} onclick="applyApprovalImport()">Agregar ${r.new_approvals} aprobaciones</button>
          <button type="button" class="btn btn-outline" onclick="cancelApprovalImport()">Cancelar</button></div>` : ''}
    </div>`;
}

async function previewApprovalImport(file) {
  if (!file) return;
  approvalImportFile = file;
  const el = document.getElementById('imp-result');
  el.innerHTML = '<p class="meta">Leyendo archivo…</p>';
  try {
    renderApprovalImport(await apiUpload('/approvals/import', file));
  } catch (err) {
    el.innerHTML = `<p class="imp-error">${escapeHtml(err.message)}</p>`;
  }
  document.getElementById('imp-file').value = '';
}

async function applyApprovalImport() {
  if (!approvalImportFile) return;
  try {
    const r = await apiUpload('/approvals/import?apply=true', approvalImportFile);
    renderApprovalImport(r);
    toast(`Se agregaron ${r.new_approvals} aprobaciones`);
    approvalImportFile = null;
    if (approvalsState.storeId) loadStoreApprovals();
  } catch (err) {
    toast('Error importando: ' + err.message, 5000);
  }
}

function cancelApprovalImport() {
  approvalImportFile = null;
  document.getElementById('imp-result').innerHTML = '';
}

async function downloadApprovalTemplate() {
  let skus = [], stores = [];
  try { [skus, stores] = await Promise.all([apiGet('/skus/'), apiGet('/stores/')]); } catch (e) { /* plain template */ }
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Tienda', 'Pueblo', 'UPC', 'Producto'].join(',')];
  const ex = stores.slice(0, 2);
  ex.forEach(st => skus.slice(0, 2).forEach(k => lines.push([q(st.name), q(st.pueblo), q(k.barcode), q(k.name)].join(','))));
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'plantilla_skus_por_tienda.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ── Notas de Oficina Central ───────────────────────────────────────────────
// "17 de diciembre, 2026"
function noteDate(iso) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('es-PR', { timeZone: PR_TIME_ZONE, day: 'numeric', month: 'long', year: 'numeric' })
    .formatToParts(new Date(iso)).map(p => [p.type, p.value]));
  return `${parts.day} de ${parts.month}, ${parts.year}`;
}

function noteByline(n) {
  const when = n.published_at || n.created_at;
  const edited = n.updated_at ? ` · editada ${noteDate(n.updated_at)}` : '';
  return `${noteDate(when)} – Oficina Central${n.author ? ` · ${escapeHtml(n.author)}` : ''}${edited}`;
}

// Merchandiser: the store's published notes, read-only, under the three sections.
async function loadOfficeNotes() {
  const list = document.getElementById('office-notes-list');
  const count = document.getElementById('office-notes-count');
  if (!list || !visitState.storeId) return;
  try {
    let notes;
    try {
      notes = (await apiGet(`/store-notes/?store_id=${visitState.storeId}`)).filter(n => n.status === 'publicada');
    } catch (err) {
      if (err.status) throw err;
      const pack = await Outbox.pack();  // no signal: the notes downloaded with the day
      notes = pack?.notes?.[String(visitState.storeId)];
      if (!notes) throw err;
    }
    count.textContent = notes.length ? `(${notes.length})` : '';
    list.innerHTML = notes.length
      ? notes.map(n => `<article class="office-note"><p class="office-note-meta">${noteByline(n)}</p>
          <p class="office-note-text">${escapeHtml(n.text)}</p></article>`).join('')
      : '<p class="meta">No hay notas de Oficina Central para esta tienda.</p>';
  } catch (err) {
    list.innerHTML = '<p class="meta">No se pudieron cargar las notas. Revise su conexión.</p>';
  }
}

// Admin dashboard: each store row has a "Notas" button that opens the store's notes.
let notesAdmin = { storeId: null, storeName: '', summary: {}, notes: [], editingId: null, allStores: [] };

async function loadNotesSummary() {
  try {
    const [summary, stores] = await Promise.all([apiGet('/store-notes/summary'), apiGet('/stores/')]);
    notesAdmin.summary = summary;
    notesAdmin.allStores = stores;
  } catch (err) { /* buttons show without counts */ }
}

function notesButton(storeId, storeName) {
  const s = notesAdmin.summary[storeId];
  const pub = s?.publicadas || 0, drafts = s?.borradores || 0;
  const label = pub ? `Notas (${pub})` : 'Notas';
  const title = [pub && `${pub} publicada${pub === 1 ? '' : 's'}`, drafts && `${drafts} borrador${drafts === 1 ? '' : 'es'}`].filter(Boolean).join(', ') || 'Sin notas';
  return `<button type="button" class="notes-btn ${pub ? 'has-notes' : ''}" onclick="openNotesModal(${storeId}, '${escapeHtml(storeName).replace(/'/g, '&#39;')}')"
    title="${title}" aria-label="Notas de Oficina Central para ${escapeHtml(storeName)}: ${title}">📝 ${label}${drafts ? '<span class="notes-draft-dot" aria-hidden="true"></span>' : ''}</button>`;
}

async function openNotesModal(storeId, storeName) {
  notesAdmin.storeId = storeId;
  notesAdmin.storeName = storeName;
  notesAdmin.editingId = null;
  document.getElementById('modal-notes-store').textContent = storeName;
  document.getElementById('notes-new').value = '';
  document.getElementById('notes-list').innerHTML = '<p class="meta">Cargando…</p>';
  document.getElementById('modal-notes').style.display = 'flex';
  document.getElementById('notes-new').focus();
  await loadStoreNotes();
}

function closeNotesModal() {
  closeModal('modal-notes');
  notesAdmin.storeId = null;
}

async function loadStoreNotes() {
  try {
    notesAdmin.notes = await apiGet(`/store-notes/?store_id=${notesAdmin.storeId}`);
  } catch (err) {
    toast('Error cargando notas: ' + err.message);
    return;
  }
  renderStoreNotes();
}

function renderStoreNotes() {
  const el = document.getElementById('notes-list');
  if (!notesAdmin.notes.length) {
    el.innerHTML = '<p class="meta">Esta tienda no tiene notas.</p>';
    return;
  }
  el.innerHTML = notesAdmin.notes.map(n => {
    const draft = n.status === 'borrador';
    const editing = notesAdmin.editingId === n.id;
    return `<article class="note-item ${draft ? 'is-draft' : ''}">
      <div class="note-head">
        <span class="note-status ${draft ? 'is-draft' : ''}">${draft ? 'Borrador · no visible' : 'Publicada'}</span>
        <span class="note-meta">${draft ? `Creada ${noteDate(n.created_at)}${n.author ? ' · ' + escapeHtml(n.author) : ''}` : noteByline(n)}</span>
      </div>
      ${editing
        ? `<textarea id="note-edit-${n.id}" rows="3" maxlength="2000" aria-label="Editar nota">${escapeHtml(n.text)}</textarea>
           <div class="notes-actions">
             <button type="button" class="btn btn-primary btn-sm" onclick="saveStoreNote(${n.id}, false)">Guardar cambios</button>
             ${draft ? `<button type="button" class="btn btn-outline btn-sm" onclick="saveStoreNote(${n.id}, true)">Guardar y publicar</button>` : ''}
             <button type="button" class="btn btn-outline btn-sm" onclick="notesAdmin.editingId = null; renderStoreNotes()">Cancelar</button>
           </div>`
        : `<p class="note-text">${escapeHtml(n.text)}</p>
           <div class="notes-actions">
             ${draft ? `<button type="button" class="btn btn-primary btn-sm" onclick="publishStoreNote(${n.id})">Publicar</button>` : ''}
             <button type="button" class="btn btn-outline btn-sm" onclick="notesAdmin.editingId = ${n.id}; renderStoreNotes()">Editar</button>
             <button type="button" class="btn btn-outline btn-sm note-delete" onclick="deleteStoreNote(${n.id})">Borrar</button>
           </div>`}
    </article>`;
  }).join('');
  if (notesAdmin.editingId) document.getElementById(`note-edit-${notesAdmin.editingId}`)?.focus();
}

async function refreshNotesAfterChange(msg) {
  toast(msg);
  try { notesAdmin.summary = await apiGet('/store-notes/summary'); } catch (e) { /* counts only */ }
  if (document.getElementById('cajas-store-list')) renderCajasStores();
  await loadStoreNotes();
}

async function createStoreNote(publish) {
  const box = document.getElementById('notes-new');
  const text = box.value.trim();
  if (!text) { toast('Escriba el mensaje.'); box.focus(); return; }
  try {
    await apiPost('/store-notes/', { store_id: notesAdmin.storeId, text, publish });
    box.value = '';
    await refreshNotesAfterChange(publish ? 'Nota publicada. El mercaderista la verá en su próxima visita.' : 'Borrador guardado (no visible para el mercaderista).');
  } catch (err) {
    toast('No se pudo guardar: ' + err.message, 4500);
  }
}

async function saveStoreNote(id, publish) {
  const text = document.getElementById(`note-edit-${id}`).value.trim();
  if (!text) { toast('Escriba el mensaje.'); return; }
  try {
    await apiPut(`/store-notes/${id}`, { text, publish });
    notesAdmin.editingId = null;
    await refreshNotesAfterChange(publish ? 'Nota publicada' : 'Nota actualizada');
  } catch (err) {
    toast('No se pudo guardar: ' + err.message, 4500);
  }
}

async function publishStoreNote(id) {
  try {
    await apiPost(`/store-notes/${id}/publish`, {});
    await refreshNotesAfterChange('Nota publicada. El mercaderista la verá en su próxima visita.');
  } catch (err) {
    toast('No se pudo publicar: ' + err.message, 4500);
  }
}

async function deleteStoreNote(id) {
  if (!confirm('¿Borrar esta nota? El mercaderista ya no la verá.')) return;
  try {
    await apiDelete(`/store-notes/${id}`);
    await refreshNotesAfterChange('Nota borrada');
  } catch (err) {
    toast('No se pudo borrar: ' + err.message, 4500);
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ═══ ADMIN CONSOLE ════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════

let adminData = {
  users: [],
  skus: [],
  stores: [],
};

function loadAdminPage() {
  // Show admin tab only for admin users
  const navAdmin = document.getElementById('nav-admin');
  if (navAdmin && getUserRole() === 'admin') {
    navAdmin.style.display = 'block';
  }

  showAdminTab('users');
  loadAdminUsers();
  loadRegionFilters();
}

function showAdminTab(tab) {
  // Update tab buttons
  document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
  document.querySelector(`[data-admin-tab="${tab}"]`)?.classList.add('active');

  // Show corresponding panel
  document.querySelectorAll('.admin-panel').forEach(p => p.classList.remove('active'));
  document.getElementById(`admin-tab-${tab}`)?.classList.add('active');

  // Load data
  if (tab === 'users') loadAdminUsers();
  else if (tab === 'skus') loadAdminSkus();
  else if (tab === 'stores') loadAdminStores();
  else if (tab === 'routes') loadAdminRoutes();
  else if (tab === 'reports') loadReports();
}

// ── User Management ──────────────────────────────────────────────────────

async function loadAdminUsers() {
  const role = document.getElementById('admin-users-role')?.value || '';
  const includeInactive = document.getElementById('admin-users-inactive')?.checked || false;

  try {
    let url = `/users/?include_inactive=${includeInactive}`;
    if (role) url += `&role=${role}`;
    const users = await apiGet(url);
    adminData.users = users;

    const tbody = document.getElementById('admin-users-table');
    tbody.innerHTML = users.map(u => `
      <tr class="${!u.is_active ? 'inactive-row' : ''}">
        <td>${u.full_name}</td>
        <td>${u.username}</td>
        <td>${u.role}</td>
        <td>${u.region || '-'}</td>
        <td><span class="${u.is_active ? 'status-active' : 'status-inactive'}">${u.is_active ? 'Activo' : 'Inactivo'}</span></td>
        <td class="action-btns">
          <button class="btn-edit" onclick="editUser(${u.id})">Editar</button>
          ${u.is_active
            ? `<button class="btn-deactivate" onclick="toggleUserStatus(${u.id}, false)">Desactivar</button>`
            : `<button class="btn-activate" onclick="toggleUserStatus(${u.id}, true)">Activar</button>`
          }
        </td>
      </tr>
    `).join('');
  } catch (err) {
    toast('Error cargando usuarios');
  }
}

function showUserModal(userId = null) {
  const modal = document.getElementById('modal-user');
  const title = document.getElementById('modal-user-title');
  const hint = document.getElementById('user-pwd-hint');

  document.getElementById('form-user').reset();
  document.getElementById('user-id').value = '';

  if (userId) {
    const user = adminData.users.find(u => u.id === userId);
    if (user) {
      title.textContent = 'Editar Usuario';
      hint.textContent = '(dejar en blanco para mantener)';
      document.getElementById('user-id').value = user.id;
      document.getElementById('user-fullname').value = user.full_name;
      document.getElementById('user-username').value = user.username;
      document.getElementById('user-username').disabled = true; // Can't change username
      document.getElementById('user-role').value = user.role;
      document.getElementById('user-region').value = user.region || '';
    }
  } else {
    title.textContent = 'Nuevo Usuario';
    hint.textContent = '(requerido)';
    document.getElementById('user-username').disabled = false;
  }

  modal.style.display = 'flex';
}

function editUser(userId) {
  showUserModal(userId);
}

async function saveUser(e) {
  e.preventDefault();

  const id = document.getElementById('user-id').value;
  const data = {
    full_name: document.getElementById('user-fullname').value,
    role: document.getElementById('user-role').value,
    region: document.getElementById('user-region').value || null,
  };

  const password = document.getElementById('user-password').value;

  try {
    if (id) {
      // Update existing user
      if (password) data.password = password;
      await apiPut(`/users/${id}`, data);
      toast('Usuario actualizado');
    } else {
      // Create new user
      data.username = document.getElementById('user-username').value;
      data.password = password;
      if (!password) {
        toast('Contraseña requerida');
        return;
      }
      await apiPost('/users/', data);
      toast('Usuario creado');
    }

    closeModal('modal-user');
    loadAdminUsers();
  } catch (err) {
    toast('Error: ' + err.message);
  }
}

async function toggleUserStatus(userId, activate) {
  try {
    if (activate) {
      await api(`/users/${userId}/activate`, { method: 'POST' });
      toast('Usuario activado');
    } else {
      await apiDelete(`/users/${userId}`);
      toast('Usuario desactivado');
    }
    loadAdminUsers();
  } catch (err) {
    toast('Error: ' + err.message);
  }
}

// ── SKU Management ───────────────────────────────────────────────────────

async function loadAdminSkus() {
  const includeInactive = document.getElementById('admin-skus-inactive')?.checked || false;

  try {
    const skus = await apiGet(`/skus/?include_inactive=${includeInactive}`);
    adminData.skus = skus;
    renderSkuTable(skus);
  } catch (err) {
    toast('Error cargando SKUs');
  }
}

function renderSkuTable(skus) {
  const container = document.getElementById('admin-skus-container');

  // Group SKUs by section
  const sections = ['produce', 'provisiones', 'congelados'];
  const grouped = {
    produce: [],
    provisiones: [],
    congelados: []
  };

  skus.forEach(s => {
    const section = s.section || 'provisiones';
    if (grouped[section]) {
      grouped[section].push(s);
    } else {
      grouped.provisiones.push(s);
    }
  });

  // Render each section
  container.innerHTML = sections.map(section => {
    const sectionSkus = grouped[section];
    if (sectionSkus.length === 0) return '';

    return `
      <div class="sku-section-group">
        <h4 class="sku-section-title">${SECTION_LABELS[section]}</h4>
        <div class="table-wrapper">
          <table>
            <thead>
              <tr>
                <th>Código</th><th>Nombre</th><th>Marca</th><th>Categoría</th><th>UPC</th><th>BHI Vendor</th><th>BHI Item</th><th>Estado</th><th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              ${sectionSkus.map(s => `
                <tr class="${!s.is_active ? 'inactive-row' : ''}">
                  <td>${escapeHtml(s.code || '-')}</td>
                  <td>${escapeHtml(s.name)}</td>
                  <td>${escapeHtml(s.brand)}</td>
                  <td>${s.category || '-'}</td>
                  <td>${s.barcode || '-'}</td>
                  <td>${escapeHtml(s.bhi_vendor_id || '-')}</td>
                  <td>${escapeHtml(s.bhi_item_id || '-')}</td>
                  <td><span class="${s.is_active ? 'status-active' : 'status-inactive'}">${s.is_active ? 'Activo' : 'Inactivo'}</span></td>
                  <td class="action-btns">
                    <button class="btn-edit" onclick="editSku(${s.id})">Editar</button>
                    ${s.is_active
                      ? `<button class="btn-deactivate" onclick="toggleSkuStatus(${s.id}, false)">Desactivar</button>`
                      : `<button class="btn-activate" onclick="toggleSkuStatus(${s.id}, true)">Activar</button>`
                    }
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }).join('');
}

function filterSkuTable() {
  const search = (document.getElementById('admin-skus-search')?.value || '').toLowerCase();
  const filtered = adminData.skus.filter(s =>
    s.name.toLowerCase().includes(search) ||
    (s.code || '').toLowerCase().includes(search) ||
    s.brand.toLowerCase().includes(search) ||
    (s.barcode && s.barcode.includes(search)) ||
    (s.bhi_item_id && s.bhi_item_id.includes(search))
  );
  renderSkuTable(filtered);
}

const FAMILY_CATEGORY = {
  congelados: 'Productos Congelados', produce: 'Productos Refrigerados', provisiones: 'Productos Secos',
};

function showSkuModal(skuId = null) {
  const modal = document.getElementById('modal-sku');
  const title = document.getElementById('modal-sku-title');

  document.getElementById('form-sku').reset();
  document.getElementById('sku-id').value = '';
  document.getElementById('sku-brand').value = 'Ito';

  if (skuId) {
    const sku = adminData.skus.find(s => s.id === skuId);
    if (sku) {
      title.textContent = 'Editar SKU';
      document.getElementById('sku-id').value = sku.id;
      document.getElementById('sku-name').value = sku.name;
      document.getElementById('sku-brand').value = sku.brand;
      document.getElementById('sku-category').value = sku.category || '';
      document.getElementById('sku-barcode').value = sku.barcode || '';
      document.getElementById('sku-code').value = sku.code || '';
      document.getElementById('sku-section').value = sku.section || '';
      document.getElementById('sku-bhi-vendor').value = sku.bhi_vendor_id || '';
      document.getElementById('sku-bhi-item').value = sku.bhi_item_id || '';
      document.getElementById('sku-image').value = sku.image_url || '';
    }
  } else {
    title.textContent = 'Nuevo SKU';
  }

  modal.style.display = 'flex';
}

function editSku(skuId) {
  showSkuModal(skuId);
}

async function saveSku(e) {
  e.preventDefault();

  const id = document.getElementById('sku-id').value;
  const data = {
    name: document.getElementById('sku-name').value,
    brand: document.getElementById('sku-brand').value,
    // The category picks the distributor for seller messages; default it from the family
    category: document.getElementById('sku-category').value || FAMILY_CATEGORY[document.getElementById('sku-section').value] || null,
    barcode: document.getElementById('sku-barcode').value || null,
    code: document.getElementById('sku-code').value.trim().toUpperCase() || null,
    section: document.getElementById('sku-section').value || null,
    bhi_vendor_id: document.getElementById('sku-bhi-vendor').value.trim() || null,
    bhi_item_id: document.getElementById('sku-bhi-item').value.trim() || null,
    image_url: document.getElementById('sku-image').value || null,
  };

  try {
    if (id) {
      await apiPut(`/skus/${id}`, data);
      toast('SKU actualizado');
    } else {
      await apiPost('/skus/', data);
      toast('SKU creado');
    }

    closeModal('modal-sku');
    loadAdminSkus();
  } catch (err) {
    toast('Error: ' + err.message);
  }
}

async function toggleSkuStatus(skuId, activate) {
  try {
    if (activate) {
      await api(`/skus/${skuId}/activate`, { method: 'POST' });
      toast('SKU activado');
    } else {
      await apiDelete(`/skus/${skuId}`);
      toast('SKU desactivado');
    }
    loadAdminSkus();
  } catch (err) {
    toast('Error: ' + err.message);
  }
}

// ── Store Management ─────────────────────────────────────────────────────

async function loadAdminStores() {
  const region = document.getElementById('admin-stores-region')?.value || '';
  const includeInactive = document.getElementById('admin-stores-inactive')?.checked || false;

  try {
    let url = `/stores/?include_inactive=${includeInactive}`;
    if (region) url += `&region=${region}`;
    const stores = await apiGet(url);
    adminData.stores = stores;

    const tbody = document.getElementById('admin-stores-table');
    tbody.innerHTML = stores.map(s => `
      <tr class="${!s.is_active ? 'inactive-row' : ''}">
        <td>${s.name}</td>
        <td>${s.chain || '-'}</td>
        <td>${s.region}</td>
        <td>${s.address || '-'}</td>
        <td><span class="${s.is_active ? 'status-active' : 'status-inactive'}">${s.is_active ? 'Activa' : 'Inactiva'}</span></td>
        <td class="action-btns">
          <button class="btn-edit" onclick="editStore(${s.id})">Editar</button>
          ${s.is_active
            ? `<button class="btn-deactivate" onclick="toggleStoreStatus(${s.id}, false)">Desactivar</button>`
            : `<button class="btn-activate" onclick="toggleStoreStatus(${s.id}, true)">Activar</button>`
          }
        </td>
      </tr>
    `).join('');
  } catch (err) {
    toast('Error cargando tiendas');
  }
}

async function loadRegionFilters() {
  try {
    const regions = await apiGet('/dashboard/regions');
    const sel = document.getElementById('admin-stores-region');
    if (sel) {
      sel.innerHTML = '<option value="">Todas las Regiones</option>' +
        regions.map(r => `<option value="${r}">${r}</option>`).join('');
    }
  } catch (err) {
    // Ignore - regions filter is optional
  }
}

function showStoreModal(storeId = null) {
  const modal = document.getElementById('modal-store');
  const title = document.getElementById('modal-store-title');

  document.getElementById('form-store').reset();
  document.getElementById('store-id').value = '';

  if (storeId) {
    const store = adminData.stores.find(s => s.id === storeId);
    if (store) {
      title.textContent = 'Editar Tienda';
      document.getElementById('store-id').value = store.id;
      document.getElementById('store-name').value = store.name;
      document.getElementById('store-chain').value = store.chain || '';
      document.getElementById('store-region').value = store.region;
      document.getElementById('store-address').value = store.address || '';
      document.getElementById('store-lat').value = store.latitude || '';
      document.getElementById('store-lng').value = store.longitude || '';
      document.getElementById('store-notes').value = store.notes || '';
    }
  } else {
    title.textContent = 'Nueva Tienda';
  }

  modal.style.display = 'flex';
}

function editStore(storeId) {
  showStoreModal(storeId);
}

async function saveStore(e) {
  e.preventDefault();

  const id = document.getElementById('store-id').value;
  const data = {
    name: document.getElementById('store-name').value,
    chain: document.getElementById('store-chain').value || null,
    region: document.getElementById('store-region').value,
    address: document.getElementById('store-address').value || null,
    latitude: document.getElementById('store-lat').value ? parseFloat(document.getElementById('store-lat').value) : null,
    longitude: document.getElementById('store-lng').value ? parseFloat(document.getElementById('store-lng').value) : null,
    notes: document.getElementById('store-notes').value || null,
  };

  try {
    if (id) {
      await apiPut(`/stores/${id}`, data);
      toast('Tienda actualizada');
    } else {
      await apiPost('/stores/', data);
      toast('Tienda creada');
    }

    closeModal('modal-store');
    loadAdminStores();
  } catch (err) {
    toast('Error: ' + err.message);
  }
}

async function toggleStoreStatus(storeId, activate) {
  try {
    if (activate) {
      await api(`/stores/${storeId}/activate`, { method: 'POST' });
      toast('Tienda activada');
    } else {
      await apiDelete(`/stores/${storeId}`);
      toast('Tienda desactivada');
    }
    loadAdminStores();
  } catch (err) {
    toast('Error: ' + err.message);
  }
}

// ── Route Assignment Management ──────────────────────────────────────────

let adminRoutes = {
  routes: [],
  merchandisers: [],
};

async function loadAdminRoutes() {
  try {
    // Load routes and merchandisers in parallel
    const [routes, merchandisers] = await Promise.all([
      apiGet('/routes/'),
      apiGet('/users/?role=merchandiser'),
    ]);

    adminRoutes.routes = routes;
    adminRoutes.merchandisers = merchandisers;

    renderRoutesTable();
  } catch (err) {
    toast('Error cargando rutas');
  }
}

function renderRoutesTable() {
  const tbody = document.getElementById('admin-routes-table');
  if (!tbody) return;

  tbody.innerHTML = adminRoutes.routes.map(r => {
    const merchandiserOptions = adminRoutes.merchandisers.map(m => {
      const selected = r.merchandiser?.id === m.id ? 'selected' : '';
      return `<option value="${m.id}" ${selected}>${m.full_name}</option>`;
    }).join('');

    return `
      <tr>
        <td><strong>${r.name}</strong></td>
        <td>${r.store_count} tiendas</td>
        <td>
          <select class="route-assign-select" onchange="assignMerchandiserToRoute(${r.id}, this.value)">
            <option value="">-- Sin asignar --</option>
            ${merchandiserOptions}
          </select>
        </td>
        <td>
          ${r.merchandiser ? `<span class="status-active">Asignado</span>` : `<span class="status-inactive">Sin asignar</span>`}
        </td>
        <td>
          <div class="meta">${[r.merchandiser?.full_name, ...r.chat_members.filter(m => m.id !== r.merchandiser?.id).map(m => m.full_name)].filter(Boolean).map(escapeHtml).join(', ') || '—'}</div>
          <button class="btn btn-outline btn-sm" onclick="editRouteMembers(${r.id})">Editar miembros</button>
        </td>
      </tr>
    `;
  }).join('');
}

// Chat members of a route: anyone besides the assigned merchandiser (admins see all chats anyway).
async function editRouteMembers(routeId) {
  const route = adminRoutes.routes.find(r => r.id === routeId);
  let users;
  try {
    users = (await apiGet('/users/')).filter(u => u.is_active !== false && u.role !== 'admin');
  } catch (err) {
    toast('Error cargando usuarios: ' + err.message);
    return;
  }
  const current = new Set(route.chat_members.map(m => m.id));
  let el = document.getElementById('route-members-dialog');
  if (!el) {
    el = document.createElement('div');
    el.id = 'route-members-dialog';
    el.className = 'skr-sheet';
    document.body.appendChild(el);
  }
  el.innerHTML = `
    <div class="skr-sheet-inner" role="dialog" aria-modal="true" aria-labelledby="route-members-title">
      <div class="skr-sheet-head"><h3 id="route-members-title">Miembros del chat · Ruta ${escapeHtml(route.name)}</h3>
        <button class="skr-icon-btn" aria-label="Cerrar" onclick="document.getElementById('route-members-dialog').hidden = true">✕</button></div>
      <p class="skr-sheet-hint">Los miembros pueden leer y escribir en el chat de esta ruta.
        ${route.merchandiser ? `${escapeHtml(route.merchandiser.full_name)} ya está incluido como mercaderista asignado.` : ''}
        Los administradores ven todos los chats.</p>
      <ul class="skr-sheet-list">${users.filter(u => u.id !== route.merchandiser?.id).map(u => `
        <li><label class="skr-check"><input type="checkbox" value="${u.id}" ${current.has(u.id) ? 'checked' : ''}>
          <span class="skr-check-text"><span class="skr-check-name">${escapeHtml(u.full_name)}</span>
          <span class="skr-check-code">${escapeHtml(u.role)}</span></span></label></li>`).join('')}</ul>
      <div class="skr-sheet-foot">
        <button class="skr-btn-ghost" onclick="document.getElementById('route-members-dialog').hidden = true">Cancelar</button>
        <button class="skr-save is-ready" onclick="saveRouteMembers(${routeId})">Guardar</button>
      </div>
    </div>`;
  el.hidden = false;
}

async function saveRouteMembers(routeId) {
  const ids = [...document.querySelectorAll('#route-members-dialog input:checked')].map(i => parseInt(i.value, 10));
  try {
    await apiPut(`/routes/${routeId}/members`, { user_ids: ids });
    document.getElementById('route-members-dialog').hidden = true;
    toast('Miembros actualizados');
    loadAdminRoutes();
  } catch (err) {
    toast('Error: ' + err.message);
  }
}

async function assignMerchandiserToRoute(routeId, merchandiserId) {
  try {
    const merchId = merchandiserId ? parseInt(merchandiserId) : null;
    await api(`/routes/${routeId}/assign?merchandiser_id=${merchId || ''}`, { method: 'PUT' });
    toast(merchId ? 'Merchandiser asignado' : 'Asignación removida');
    loadAdminRoutes();
  } catch (err) {
    toast('Error: ' + err.message);
    loadAdminRoutes(); // Reload to reset select
  }
}

// ── Reports ──────────────────────────────────────────────────────────────

let reportsData = {
  filterOptions: null,
  approvedSkus: null,
};

async function loadReports() {
  // Load filter options if not already loaded
  if (!reportsData.filterOptions) {
    await loadReportFilterOptions();
  }
  loadDetalleFilters().then(loadDetalleReport);
  // Load the approved SKUs report
  loadApprovedSkusReport();
}

// ── Report: Detalle de Visitas ──────────────────────────────────────────

const DETALLE_SCREEN_LIMIT = 1500;  // rows drawn on screen; the download has all of them
let detalleData = { records: [], stores: [], loadedFilters: false };

function prParts(iso) {
  if (!iso) return { date: '', time: '' };
  const d = new Date(iso);
  return {
    date: d.toLocaleDateString('en-CA', { timeZone: PR_TIME_ZONE }),  // YYYY-MM-DD, sorts well in Excel
    time: d.toLocaleTimeString('en-GB', { timeZone: PR_TIME_ZONE, hour: '2-digit', minute: '2-digit' }),
  };
}

function formatMinutes(min) {
  if (min === null || min === undefined) return '';
  const total = Math.round(min);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

async function loadDetalleFilters() {
  if (detalleData.loadedFilters) return;
  const fromEl = document.getElementById('detalle-from');
  const toEl = document.getElementById('detalle-to');
  const today = new Date();
  const monthAgo = new Date(today.getTime() - 30 * 86400000);
  toEl.value = prParts(today.toISOString()).date;
  fromEl.value = prParts(monthAgo.toISOString()).date;
  try {
    const [stores, regions, merchs] = await Promise.all([
      apiGet('/stores/'), apiGet('/dashboard/regions'), apiGet('/users/?role=merchandiser'),
    ]);
    detalleData.stores = stores;
    document.getElementById('detalle-store-list').innerHTML =
      stores.map(s => `<option value="${escapeHtml(s.name)}"></option>`).join('');
    document.getElementById('detalle-region').innerHTML = '<option value="">Todas</option>' +
      regions.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
    document.getElementById('detalle-merch').innerHTML = '<option value="">Todos</option>' +
      merchs.map(m => `<option value="${m.id}">${escapeHtml(m.full_name)}</option>`).join('');
    detalleData.loadedFilters = true;
  } catch (err) {
    console.error('Error loading report filters:', err);
  }
}

function detalleQuery() {
  const params = new URLSearchParams();
  const val = id => document.getElementById(id).value.trim();
  if (val('detalle-from')) params.set('date_from', val('detalle-from'));
  if (val('detalle-to')) params.set('date_to', val('detalle-to'));
  if (val('detalle-region')) params.set('region', val('detalle-region'));
  if (val('detalle-merch')) params.set('merchandiser_id', val('detalle-merch'));
  if (val('detalle-section')) params.set('section', val('detalle-section'));
  const storeName = val('detalle-store');
  if (storeName) {
    const store = detalleData.stores.find(s => s.name.toLowerCase() === storeName.toLowerCase());
    if (!store) return { error: `No se encontró la tienda "${storeName}". Elíjala de la lista.` };
    params.set('store_id', store.id);
  }
  return { qs: params.toString() };
}

async function loadDetalleReport() {
  const body = document.getElementById('detalle-body');
  const summary = document.getElementById('detalle-summary');
  const { qs, error } = detalleQuery();
  if (error) { summary.textContent = error; return; }
  body.innerHTML = '<tr><td colspan="7" class="meta">Cargando…</td></tr>';
  try {
    const records = await apiGet(`/reports/cajas/records?${qs}`);
    detalleData.records = records;
    renderDetalleReport(records);
  } catch (err) {
    body.innerHTML = `<tr><td colspan="7" class="meta">No se pudo cargar el reporte: ${escapeHtml(err.message)}</td></tr>`;
    summary.textContent = '';
  }
}

function renderDetalleReport(records) {
  const body = document.getElementById('detalle-body');
  const summary = document.getElementById('detalle-summary');
  const visits = new Map();
  for (const r of records) {
    if (!visits.has(r.visit_id)) visits.set(r.visit_id, { first: r, rows: [], p: 0, f: 0 });
    const v = visits.get(r.visit_id);
    v.rows.push(r); v.p += r.cajas_puestas || 0; v.f += r.cajas_faltaron || 0;
  }
  const totP = records.reduce((t, r) => t + (r.cajas_puestas || 0), 0);
  const totF = records.reduce((t, r) => t + (r.cajas_faltaron || 0), 0);
  summary.innerHTML = `<span><b>${visits.size}</b> visitas</span><span><b>${records.length}</b> filas (SKU × visita)</span>
    <span><b class="skr-p">${totP}</b> puestas</span><span><b class="skr-f">${totF}</b> para ordenar</span>
    ${records.length > DETALLE_SCREEN_LIMIT ? `<span class="detalle-note">Mostrando ${DETALLE_SCREEN_LIMIT} filas; la descarga incluye todas.</span>` : ''}`;
  document.getElementById('detalle-download').disabled = records.length === 0;

  if (!records.length) {
    body.innerHTML = '<tr><td colspan="7" class="meta">No hay visitas enviadas con estos filtros.</td></tr>';
    return;
  }
  let shown = 0;
  const html = [];
  for (const v of visits.values()) {
    if (shown >= DETALLE_SCREEN_LIMIT) break;
    const r = v.first;
    const start = prParts(r.arrival_photo_at || r.visit_started_at);
    const end = prParts(r.visit_submitted_at);
    html.push(`<tr class="detalle-visit"><th colspan="7" scope="rowgroup">
      <span class="detalle-visit-store">${escapeHtml(r.store_name || '')}</span>
      <span>${start.date} · ${start.time}–${end.time}</span>
      <span class="detalle-time">Tiempo total en tienda: <b>${r.minutes_in_store !== null ? formatMinutes(r.minutes_in_store) + ' h' : 'sin foto de tienda'}</b></span>
      <span>${escapeHtml(r.merchandiser_name || '')}</span>
      <span class="${r.communication_status === 'pending' ? 'detalle-pending' : ''}">${COMM_STATUS_LABELS[r.communication_status] || ''}</span>
      <span><b class="skr-p">${v.p}</b> puestas · <b class="skr-f">${v.f}</b> para ordenar</span>
      <button type="button" class="detalle-open" onclick="showVisitDetail(${r.visit_id})">Ver visita →</button>
    </th></tr>`);
    for (const row of v.rows) {
      if (shown++ >= DETALLE_SCREEN_LIMIT) break;
      html.push(`<tr>
        <td>${escapeHtml(SEGMENT_LABELS_NEW[row.section_id] || row.section_id || '')}</td>
        <td>${escapeHtml(row.sku_name || '')}${row.agotado ? ' <span class="detalle-tag is-agotado">agotado</span>' : ''}${row.corrected_by_admin ? ' <span class="detalle-tag">corregido</span>' : ''}</td>
        ${row.no_se_compra
          ? '<td class="num detalle-nsc" colspan="3">No se compra</td>'
          : `<td class="num">${row.cajas_puestas}</td>
        <td class="num ${row.cajas_faltaron ? 'skr-f' : ''}">${row.cajas_faltaron}</td>
        <td class="num">${row.inventario ?? '—'}</td>`}
        <td>${prParts(row.foto_antes_at).time || '—'}</td>
        <td>${prParts(row.foto_despues_at).time || '—'}</td>
      </tr>`);
    }
  }
  body.innerHTML = html.join('');
}

function downloadDetalleCsv() {
  const records = detalleData.records;
  if (!records.length) { toast('No hay datos para descargar'); return; }
  const columns = [
    ['Fecha', r => prParts(r.arrival_photo_at || r.visit_started_at).date],
    ['Hora llegada (foto tienda)', r => prParts(r.arrival_photo_at).time],
    ['Hora envío', r => prParts(r.visit_submitted_at).time],
    ['Tiempo total en tienda (h:mm)', r => formatMinutes(r.minutes_in_store)],
    ['Minutos en tienda', r => r.minutes_in_store ?? ''],
    ['ID visita', r => r.visit_id],
    ['Tienda', r => r.store_name], ['Cadena', r => r.chain], ['Pueblo', r => r.pueblo], ['Región', r => r.region],
    ['Mercaderista', r => r.merchandiser_name],
    ['Estado de la visita', r => COMM_STATUS_LABELS[r.communication_status] || 'Finalizada'],
    ['Distribuidor', r => r.distributor || ''],
    ['Mensaje enviado', r => { const p = prParts(r.message_sent_at); return p.date ? `${p.date} ${p.time}` : ''; }],
    ['Respuesta del distribuidor', r => { const p = prParts(r.distributor_response_at); return p.date ? `${p.date} ${p.time}` : (r.message_sent_at ? 'Pendiente' : ''); }],
    ['Sección', r => SEGMENT_LABELS_NEW[r.section_id] || r.section_id],
    ['Encargado (nombre)', r => r.encargado_nombre || ''],
    ['Encargado (apellido)', r => r.encargado_apellido || ''],
    ['Código SKU', r => r.sku_code], ['SKU', r => r.sku_name],
    ['No se compra', r => (r.no_se_compra ? 'Sí' : 'No')],
    ['Agotado', r => (r.agotado ? 'Sí' : 'No')],
    ['Cajas puestas', r => r.cajas_puestas ?? ''], ['Cajas para ordenar', r => r.cajas_faltaron ?? ''],
    ['Inventario (cajas)', r => r.inventario ?? ''],
    ['Hora conteo puestas', r => prParts(r.cajas_puestas_at).time],
    ['Hora conteo para ordenar', r => prParts(r.cajas_faltaron_at).time],
    ['Hora foto antes', r => prParts(r.foto_antes_at).time],
    ['Hora foto después', r => prParts(r.foto_despues_at).time],
    ['Corregido por admin', r => (r.corrected_by_admin ? 'Sí' : 'No')],
    ['Observaciones de la visita', r => r.visit_notes],
  ];
  const cell = v => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map(c => cell(c[0])).join(',')]
    .concat(records.map(r => columns.map(c => cell(c[1](r))).join(',')));
  const from = document.getElementById('detalle-from').value || 'inicio';
  const to = document.getElementById('detalle-to').value || 'hoy';
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `detalle_visitas_${from}_a_${to}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function loadReportFilterOptions() {
  try {
    const options = await apiGet('/reports/filter-options');
    reportsData.filterOptions = options;

    // Populate quarter filter
    const quarterSelect = document.getElementById('report-filter-quarter');
    if (quarterSelect) {
      quarterSelect.innerHTML = '<option value="">Todos los trimestres</option>' +
        options.quarters.map(q => `<option value="${q}">${q}</option>`).join('');
    }

    // Populate chain filter
    const chainSelect = document.getElementById('report-filter-chain');
    if (chainSelect) {
      chainSelect.innerHTML = '<option value="">Todas las cadenas</option>' +
        options.chains.map(c => `<option value="${c}">${c}</option>`).join('');
    }

    // Populate region filter
    const regionSelect = document.getElementById('report-filter-region');
    if (regionSelect) {
      regionSelect.innerHTML = '<option value="">Todas las regiones</option>' +
        options.regions.map(r => `<option value="${r}">${r}</option>`).join('');
    }
  } catch (err) {
    console.error('Error loading filter options:', err);
  }
}

async function loadApprovedSkusReport() {
  const quarter = document.getElementById('report-filter-quarter')?.value || '';
  const chain = document.getElementById('report-filter-chain')?.value || '';
  const region = document.getElementById('report-filter-region')?.value || '';

  try {
    let url = '/reports/approved-skus/flat?';
    if (quarter) url += `quarter=${encodeURIComponent(quarter)}&`;
    if (chain) url += `chain=${encodeURIComponent(chain)}&`;
    if (region) url += `region=${encodeURIComponent(region)}&`;

    const data = await apiGet(url);
    reportsData.approvedSkus = data;

    // Update summary
    const uniqueStores = new Set(data.rows.map(r => r.tienda)).size;
    document.getElementById('report-total-stores').textContent = uniqueStores;
    document.getElementById('report-total-approvals').textContent = data.rows.length;

    // Render table
    const tbody = document.getElementById('report-approved-skus-table');
    if (tbody) {
      if (data.rows.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:#666;">No hay datos para los filtros seleccionados</td></tr>';
      } else {
        tbody.innerHTML = data.rows.map(r => `
          <tr>
            <td>${r.tienda}</td>
            <td>${r.cadena}</td>
            <td>${r.pueblo}</td>
            <td>${r.region}</td>
            <td>${r.sku}</td>
            <td>${r.marca}</td>
            <td>${r.categoria}</td>
            <td>${r.seccion}</td>
            <td>${r.trimestre}</td>
          </tr>
        `).join('');
      }
    }
  } catch (err) {
    toast('Error cargando reporte');
    console.error(err);
  }
}

function downloadApprovedSkusExcel() {
  const data = reportsData.approvedSkus;
  if (!data || data.rows.length === 0) {
    toast('No hay datos para descargar');
    return;
  }

  // Create CSV content (Excel-compatible)
  const headers = data.columns.map(c => c.label);
  const rows = data.rows.map(row =>
    data.columns.map(c => {
      const val = row[c.key] || '';
      // Escape quotes and wrap in quotes if contains comma or quote
      if (val.includes(',') || val.includes('"') || val.includes('\n')) {
        return `"${val.replace(/"/g, '""')}"`;
      }
      return val;
    }).join(',')
  );

  // Add BOM for Excel UTF-8 compatibility
  const BOM = '\uFEFF';
  const csv = BOM + headers.join(',') + '\n' + rows.join('\n');

  // Create download link
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;

  // Generate filename with date
  const date = new Date().toISOString().split('T')[0];
  a.download = `SKUs_Aprobados_${date}.csv`;

  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  toast('Descarga iniciada');
}

// ── Modal Helpers ────────────────────────────────────────────────────────

function closeModal(modalId) {
  document.getElementById(modalId).style.display = 'none';
}

// Close modal on backdrop click
document.addEventListener('click', (e) => {
  if (e.target.classList.contains('modal')) {
    e.target.style.display = 'none';
  }
});


// ══════════════════════════════════════════════════════════════════════════
// ═══ MERCHANDISER CHAT ════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════

/**
 * Merchandiser chat state (separate from admin chat)
 */
let merchChatState = {
  ws: null,
  connected: false,
  routeId: null,
  messages: [],
  lastMessageId: null,
  taggedReference: null,
  reconnectAttempts: 0,
  maxReconnectAttempts: 5,
};

/**
 * Load merchandiser chat page
 */
// ── Route chat (everyone): one chat per route, for its merchandiser, members and admins ──

let chatTarget = null;  // { routeId, reference } set when a chat is opened from a visit or photo
let chatRoutes = [];

function getUserId() {
  const id = parseInt(localStorage.getItem('ito_user_id'), 10);
  return Number.isNaN(id) ? null : id;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text ?? '';
  return div.innerHTML;
}

async function refreshChatBadge(routes = null) {
  const badge = document.getElementById('chat-badge');
  if (!badge) return;
  try {
    const list = routes || await apiGet('/chat/routes');
    const n = list.reduce((t, r) => t + r.unread, 0);
    badge.textContent = n;
    badge.hidden = n === 0;
  } catch (err) { /* optional */ }
}

async function loadChatPage() {
  const container = document.getElementById('merch-chat-messages');
  try {
    chatRoutes = await apiGet('/chat/routes');
  } catch (err) {
    container.innerHTML = `<div class="chat-empty-state"><p>No se pudo cargar el chat</p><p class="meta">${escapeHtml(err.message)}</p></div>`;
    return;
  }
  if (!chatRoutes.length) {
    document.getElementById('chat-title').textContent = 'Chat';
    document.getElementById('chat-route-bar').innerHTML = '';
    document.getElementById('chat-members').textContent = '';
    container.innerHTML = `<div class="chat-empty-state"><p>No pertenece a ninguna ruta</p>
      <p class="meta">Pida al administrador que lo agregue a una ruta en Admin → Rutas.</p></div>`;
    updateMerchChatWsStatus('', '');
    return;
  }
  const wanted = chatTarget?.routeId || merchChatState.routeId;
  const route = chatRoutes.find(r => r.id === wanted) || chatRoutes[0];
  await openRouteChat(route.id);
}

async function openRouteChat(routeId) {
  const route = chatRoutes.find(r => r.id === routeId);
  if (merchChatState.routeId !== routeId) {
    closeMerchChatWebSocket();
    merchChatState.lastMessageId = null;
    clearMerchTaggedReference();
  }
  merchChatState.routeId = routeId;
  document.getElementById('chat-title').textContent = `Chat · Ruta ${route.name}`;
  document.getElementById('chat-members').textContent = route.members.length
    ? 'Miembros: ' + route.members.map(m => m.name).join(', ') + ' · y administradores'
    : 'Sin mercaderistas asignados · administradores';
  renderChatRouteBar();
  await loadMerchChatMessages(routeId);
  initMerchChatWebSocket(routeId);
  setupMerchChatInput();
  markRouteChatRead();
  if (chatTarget?.routeId === routeId && chatTarget.reference) setMerchTaggedReference(chatTarget.reference);
  chatTarget = null;
}

function renderChatRouteBar() {
  const bar = document.getElementById('chat-route-bar');
  bar.innerHTML = chatRoutes.length > 1 ? chatRoutes.map(r => `
    <button type="button" class="chat-route-chip ${r.id === merchChatState.routeId ? 'is-active' : ''}" onclick="openRouteChat(${r.id})">
      Ruta ${escapeHtml(r.name)}${r.unread && r.id !== merchChatState.routeId ? `<span class="nav-badge">${r.unread}</span>` : ''}
    </button>`).join('') : '';
}

async function markRouteChatRead() {
  const routeId = merchChatState.routeId;
  if (!routeId || !merchChatState.lastMessageId) return;
  try {
    await apiPost(`/chat/routes/${routeId}/read?last_message_id=${merchChatState.lastMessageId}`, {});
    const r = chatRoutes.find(x => x.id === routeId);
    if (r) r.unread = 0;
    refreshChatBadge(chatRoutes.length ? chatRoutes : null);
  } catch (err) { /* optional */ }
}

// Opens the route chat with a visit or photo attached, ready to type the question.
function openChatWith(routeId, reference) {
  chatTarget = { routeId, reference };
  closeVisitDetail();
  navigateTo('chat');
}

async function chatRouteForVisit(visitId) {
  try {
    return (await apiGet(`/chat/visit-route/${visitId}`)).route_id;
  } catch (err) {
    toast(err.message, 5000);
    return null;
  }
}

async function askAboutVisit(visitId, storeId, storeName) {
  const routeId = await chatRouteForVisit(visitId);
  if (routeId) openChatWith(routeId, { visit_id: visitId, store_id: storeId, store_name: storeName });
}

async function commentOnImage(visitId, storeId, storeName, photoId, photoType, gondolaGroupId, photoUrl, capturedAt) {
  const routeId = await chatRouteForVisit(visitId);
  if (!routeId) return;
  openChatWith(routeId, {
    visit_id: visitId, store_id: storeId, store_name: storeName, photo_id: photoId, photo_type: photoType,
    gondola_group_id: gondolaGroupId || null, photo_url: photoUrl, captured_at: capturedAt || null,
  });
}

// Draw on a photo (circle/arrow/text) and send it to the visit's route chat.
async function annotatePhoto(photoData) {
  if (!photoData.routeId) photoData.routeId = await chatRouteForVisit(photoData.visitId);
  if (!photoData.routeId) return;
  openAnnotationEditor(photoData);
}

function openChatReference(visitId, photoUrl) {
  if (photoUrl) openPhotoViewer(photoUrl);
  else showVisitDetail(visitId);
}

/**
 * Initialize merchandiser chat WebSocket
 */
function initMerchChatWebSocket(routeId) {
  if (merchChatState.ws && merchChatState.connected && merchChatState.routeId === routeId) return;

  if (merchChatState.ws && merchChatState.routeId !== routeId) {
    closeMerchChatWebSocket();
  }

  merchChatState.routeId = routeId;

  const token = getToken();
  if (!token) return;

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = window.location.host;
  let wsUrl = `${protocol}//${host}/api/chat/ws/${routeId}?token=${token}`;

  if (merchChatState.lastMessageId) {
    wsUrl += `&last_message_id=${merchChatState.lastMessageId}`;
  }

  try {
    merchChatState.ws = new WebSocket(wsUrl);

    merchChatState.ws.onopen = () => {
      merchChatState.connected = true;
      merchChatState.reconnectAttempts = 0;
      updateMerchChatWsStatus('connected', 'Conectado');
    };

    merchChatState.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        handleMerchChatMessage(msg);
      } catch (e) {
        console.error('Error parsing merch chat message:', e);
      }
    };

    merchChatState.ws.onclose = (event) => {
      merchChatState.connected = false;
      updateMerchChatWsStatus('disconnected', 'Desconectado');

      // Auto-reconnect
      if (event.code !== 1000 && merchChatState.reconnectAttempts < merchChatState.maxReconnectAttempts) {
        const delay = Math.min(1000 * Math.pow(2, merchChatState.reconnectAttempts), 30000);
        merchChatState.reconnectAttempts++;
        setTimeout(() => {
          if (document.getElementById('page-chat')?.classList.contains('active')) {
            initMerchChatWebSocket(routeId);
          }
        }, delay);
      }
    };

    merchChatState.ws.onerror = () => {
      updateMerchChatWsStatus('error', 'Error');
    };

  } catch (e) {
    console.error('Failed to create merch chat WebSocket:', e);
  }
}

function closeMerchChatWebSocket() {
  if (merchChatState.ws) {
    merchChatState.ws.close(1000, 'User navigated away');
    merchChatState.ws = null;
  }
  merchChatState.connected = false;
}

function updateMerchChatWsStatus(status, text) {
  const statusEl = document.getElementById('merch-chat-ws-status');
  if (statusEl) {
    statusEl.textContent = text;
    statusEl.className = 'chat-ws-status ' + status;
  }
}

/**
 * Handle incoming merchandiser chat messages
 */
function handleMerchChatMessage(msg) {
  switch (msg.type) {
    case 'connected':
      console.log('Merch chat connected:', msg.data);
      break;

    case 'chat_message':
      handleIncomingMerchChatMessage(msg.data);
      break;

    case 'chat_sync':
      if (msg.data.messages && msg.data.messages.length > 0) {
        msg.data.messages.forEach(m => {
          if (!merchChatState.messages.find(existing => existing.id === m.id)) {
            merchChatState.messages.push(m);
          }
        });
        merchChatState.messages.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
        renderMerchChatMessages();
      }
      break;

    case 'pong':
      break;
  }
}

function handleIncomingMerchChatMessage(message) {
  merchChatState.messages.push(message);
  merchChatState.lastMessageId = message.id;
  renderNewMerchChatMessage(message);

  if (document.getElementById('page-chat')?.classList.contains('active')) markRouteChatRead();
}

/**
 * Load chat messages for merchandiser's route
 */
async function loadMerchChatMessages(routeId) {
  try {
    const messages = await apiGet(`/chat/routes/${routeId}/messages?limit=50`);
    merchChatState.messages = messages.reverse();
    if (messages.length > 0) {
      merchChatState.lastMessageId = Math.max(...messages.map(m => m.id));
    }
    renderMerchChatMessages();
  } catch (e) {
    console.error('Error loading merch chat messages:', e);
  }
}

/**
 * Render all merchandiser chat messages
 */
function renderMerchChatMessages() {
  const container = document.getElementById('merch-chat-messages');
  if (!container) return;

  const currentUserId = getUserId();

  if (merchChatState.messages.length === 0) {
    container.innerHTML = `
      <div class="chat-empty-state">
        <p>No hay mensajes aún</p>
        <p class="meta">Los mensajes del supervisor aparecerán aquí</p>
      </div>
    `;
    return;
  }

  let html = '';
  let lastDate = null;

  merchChatState.messages.forEach(msg => {
    const msgDate = new Date(msg.created_at).toLocaleDateString();
    if (msgDate !== lastDate) {
      html += `<div class="chat-date-separator"><span>${msgDate}</span></div>`;
      lastDate = msgDate;
    }
    html += renderMerchChatMessage(msg, currentUserId);
  });

  container.innerHTML = html;
  container.scrollTop = container.scrollHeight;
}

// The visit a message talks about: store, date, times, merchandiser, totals, and a button to open it.
function chatVisitBlock(msg) {
  if (!msg.ref_visit_id) return '';
  const start = msg.ref_visit_started_at ? formatPrDate(msg.ref_visit_started_at, { weekday: 'short', day: 'numeric', month: 'short' }) : '';
  const from = msg.ref_visit_started_at ? formatPrDate(msg.ref_visit_started_at, { timeStyle: 'short' }) : '';
  const to = msg.ref_visit_submitted_at ? formatPrDate(msg.ref_visit_submitted_at, { timeStyle: 'short' }) : '';
  return `
    <div class="chat-ref-visit-info">
      <div class="chat-ref-visit-store">📋 ${escapeHtml(msg.ref_store_name || 'Tienda')}</div>
      <div class="chat-ref-visit-meta">Visita del ${escapeHtml(start)}${from ? ` · ${from}${to ? '–' + to : ''}` : ''}</div>
      ${msg.ref_visit_merchandiser ? `<div class="chat-ref-visit-meta">${escapeHtml(msg.ref_visit_merchandiser)}</div>` : ''}
      ${msg.ref_visit_started_at ? `<div class="chat-ref-visit-meta">${msg.ref_visit_cajas_puestas} puestas · ${msg.ref_visit_cajas_faltaron} para ordenar</div>` : ''}
      <button type="button" class="chat-ref-open" onclick="showVisitDetail(${msg.ref_visit_id})">Abrir visita →</button>
    </div>`;
}

function renderMerchChatMessage(msg, currentUserId) {
  const isSent = msg.sender_user_id === currentUserId;
  const time = formatPrDate(msg.created_at.endsWith('Z') ? msg.created_at : msg.created_at + 'Z',
    { dateStyle: 'short', timeStyle: 'short' });
  const kind = msg.ref_photo_type === 'BEFORE' ? 'Foto antes' : msg.ref_photo_type === 'AFTER' ? 'Foto después' : 'Foto';
  const photo = (url, label) => `
    <button type="button" class="chat-ref-photo" onclick="openPhotoViewer('${escapeHtml(url)}', '${escapeHtml(label)} · ${escapeHtml((msg.ref_store_name || '').replace(/'/g, ''))}')"
      aria-label="${escapeHtml(label)}: toque para ampliar">
      <img src="${escapeHtml(url)}" alt="${escapeHtml(label)}">
      <span class="chat-ref-photo-tag">${escapeHtml(label)}</span>
      <span class="chat-ref-photo-zoom">🔍 Toque para ampliar</span>
    </button>`;
  let referenceHtml = '';
  if (msg.message_type === 'ANNOTATED_REFERENCE') {
    referenceHtml = `<div class="chat-ref">${photo(msg.ref_annotation_preview_url || msg.ref_photo_url, `✏️ ${kind} marcada`)}${chatVisitBlock(msg)}</div>`;
  } else if (msg.message_type === 'TAGGED_REFERENCE' && msg.ref_photo_url) {
    referenceHtml = `<div class="chat-ref">${photo(msg.ref_photo_url, kind)}${chatVisitBlock(msg)}</div>`;
  } else if (msg.message_type === 'TAGGED_REFERENCE' && msg.ref_visit_id) {
    referenceHtml = `<div class="chat-ref">${chatVisitBlock(msg)}</div>`;
  }
  return `
    <div class="chat-message ${isSent ? 'sent' : 'received'} ${referenceHtml ? 'has-ref' : ''}" data-message-id="${msg.id}">
      ${!isSent ? `<div class="chat-message-sender">${escapeHtml(msg.sender_name || '')}</div>` : ''}
      <div class="chat-message-bubble">
        ${referenceHtml}
        ${escapeHtml(msg.text)}
      </div>
      <div class="chat-message-meta">${time}</div>
    </div>
  `;
}

function renderNewMerchChatMessage(msg) {
  const container = document.getElementById('merch-chat-messages');
  if (!container) return;

  const emptyState = container.querySelector('.chat-empty-state');
  if (emptyState) emptyState.remove();

  const currentUserId = getUserId();
  const html = renderMerchChatMessage(msg, currentUserId);

  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  container.appendChild(wrapper.firstElementChild);
  container.scrollTop = container.scrollHeight;
}

/**
 * Send merchandiser chat message
 */
async function sendMerchChatMessage() {
  const input = document.getElementById('merch-chat-input');
  const text = input?.value?.trim();

  if (!text) return;
  if (!merchChatState.routeId) {
    toast('No hay ruta asignada');
    return;
  }

  const messageData = {
    route_id: merchChatState.routeId,
    text: text,
    message_type: merchChatState.taggedReference ? 'TAGGED_REFERENCE' : 'TEXT',
  };

  if (merchChatState.taggedReference) {
    messageData.reference = merchChatState.taggedReference;
  }

  if (merchChatState.ws && merchChatState.connected) {
    merchChatState.ws.send(JSON.stringify({
      type: 'send_message',
      data: messageData
    }));
    input.value = '';
    input.style.height = '';
    clearMerchTaggedReference();
  } else {
    try {
      const response = await apiPost(`/chat/routes/${merchChatState.routeId}/messages`, messageData);
      input.value = '';
      input.style.height = '';
    input.style.height = '';
      clearMerchTaggedReference();
      handleIncomingMerchChatMessage(response);
    } catch (e) {
      toast('Error al enviar mensaje');
    }
  }
}

function markMerchChatMessagesRead(messageIds) {
  if (!merchChatState.routeId || messageIds.length === 0) return;

  if (merchChatState.ws && merchChatState.connected) {
    merchChatState.ws.send(JSON.stringify({
      type: 'mark_read',
      data: { message_ids: messageIds }
    }));
  }
}

// ── Merchandiser Tagged Reference ─────────────────────────────────────────

function setMerchTaggedReference(reference) {
  merchChatState.taggedReference = reference;
  const previewEl = document.getElementById('merch-chat-reference-preview');
  const thumbnailEl = document.getElementById('merch-reference-thumbnail');
  document.getElementById('merch-reference-store').textContent = reference.store_name || 'Tienda';
  document.getElementById('merch-reference-meta').textContent = !reference.photo_id ? 'Pregunta sobre la visita'
    : reference.photo_type === 'BEFORE' ? 'Foto antes' : reference.photo_type === 'AFTER' ? 'Foto después' : 'Foto';
  thumbnailEl.hidden = !reference.photo_url;
  thumbnailEl.src = reference.photo_url || '';
  previewEl.style.display = 'block';
  const input = document.getElementById('merch-chat-input');
  if (input) {
    input.placeholder = reference.photo_id ? 'Escriba su comentario sobre la foto…' : 'Escriba su pregunta sobre la visita…';
    input.focus();
  }
}

function removeMerchTaggedReference() {
  clearMerchTaggedReference();
}

function clearMerchTaggedReference() {
  merchChatState.taggedReference = null;
  const previewEl = document.getElementById('merch-chat-reference-preview');
  if (previewEl) previewEl.style.display = 'none';
}

function navigateToTaggedPhotoMerch(visitId) {
  showVisitDetail(visitId);
}


/**
 * Setup merchandiser chat input handlers
 */
function setupMerchChatInput() {
  const input = document.getElementById('merch-chat-input');
  if (!input) return;

  // Remove existing listeners by cloning
  const newInput = input.cloneNode(true);
  input.parentNode.replaceChild(newInput, input);

  newInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMerchChatMessage();
    }
  });

  newInput.addEventListener('input', () => {
    newInput.style.height = 'auto';
    newInput.style.height = Math.min(newInput.scrollHeight + 2, 160) + 'px';
  });
}

// ══════════════════════════════════════════════════════════════════════════
// ═══ IMAGE ANNOTATION EDITOR ══════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════

const annotationState = {
  // Context
  visitId: null,
  storeId: null,
  storeName: '',
  photoId: null,
  photoType: '',  // BEFORE | AFTER
  gondolaGroupId: null,
  originalPhotoUrl: '',
  capturedAt: null,
  routeId: null,

  // Canvas
  canvas: null,
  ctx: null,
  image: null,
  imageLoaded: false,

  // Drawing state
  isDrawing: false,
  currentTool: 'pen',
  currentColor: '#ff0000',
  currentStroke: 4,
  startX: 0,
  startY: 0,

  // History for undo/redo
  shapes: [],      // Committed shapes
  undoStack: [],   // For redo
  currentPath: [], // Current freehand path being drawn

  // Scale factor for canvas
  scale: 1,
  offsetX: 0,
  offsetY: 0,
};

/**
 * Open the annotation editor for a specific photo.
 */
function openAnnotationEditor(photoData) {
  // Store context
  annotationState.visitId = photoData.visitId;
  annotationState.storeId = photoData.storeId;
  annotationState.storeName = photoData.storeName || '';
  annotationState.photoId = photoData.photoId;
  annotationState.photoType = photoData.photoType;
  annotationState.gondolaGroupId = photoData.gondolaGroupId;
  annotationState.originalPhotoUrl = photoData.photoUrl;
  annotationState.capturedAt = photoData.capturedAt;
  annotationState.routeId = photoData.routeId;

  // Reset state
  annotationState.shapes = [];
  annotationState.undoStack = [];
  annotationState.currentPath = [];
  annotationState.isDrawing = false;
  annotationState.currentTool = 'pen';
  annotationState.currentColor = '#ff0000';
  annotationState.currentStroke = 4;

  // Update UI
  document.getElementById('annotation-photo-type').textContent =
    photoData.photoType === 'BEFORE' ? 'Foto antes' : photoData.photoType === 'AFTER' ? 'Foto después' : photoData.photoType;
  document.getElementById('annotation-store-name').textContent = photoData.storeName || '';

  // Reset tool buttons
  document.querySelectorAll('.tool-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelector('.tool-btn[data-tool="pen"]').classList.add('active');
  document.querySelectorAll('.color-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelector('.color-btn[data-color="#ff0000"]').classList.add('active');
  document.querySelectorAll('.stroke-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelector('.stroke-btn[data-stroke="4"]').classList.add('active');

  // Show modal
  document.getElementById('modal-annotation').style.display = 'flex';

  // Initialize canvas
  initAnnotationCanvas(photoData.photoUrl);
}

/**
 * Initialize the annotation canvas with the image.
 */
function initAnnotationCanvas(imageUrl) {
  const container = document.getElementById('annotation-canvas-container');
  const canvas = document.getElementById('annotation-canvas');
  const ctx = canvas.getContext('2d');

  annotationState.canvas = canvas;
  annotationState.ctx = ctx;
  annotationState.imageLoaded = false;

  // Load image
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    annotationState.image = img;
    annotationState.imageLoaded = true;

    // Calculate size to fit container
    const containerWidth = container.clientWidth;
    const containerHeight = container.clientHeight;

    let scale = Math.min(
      containerWidth / img.width,
      containerHeight / img.height,
      1 // Don't upscale
    );

    const displayWidth = img.width * scale;
    const displayHeight = img.height * scale;

    // Set canvas size to match image display size
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.style.width = displayWidth + 'px';
    canvas.style.height = displayHeight + 'px';

    annotationState.scale = scale;

    // Draw initial image
    redrawAnnotationCanvas();

    // Setup event listeners
    setupAnnotationEvents();
  };

  img.onerror = () => {
    toast('Error cargando imagen');
    closeAnnotationEditor();
  };

  img.src = imageUrl;
}

/**
 * Set up touch and mouse events for drawing.
 */
function setupAnnotationEvents() {
  const canvas = annotationState.canvas;

  // Remove existing listeners
  canvas.onmousedown = null;
  canvas.onmousemove = null;
  canvas.onmouseup = null;
  canvas.ontouchstart = null;
  canvas.ontouchmove = null;
  canvas.ontouchend = null;

  // Mouse events
  canvas.onmousedown = handleAnnotationStart;
  canvas.onmousemove = handleAnnotationMove;
  canvas.onmouseup = handleAnnotationEnd;
  canvas.onmouseleave = handleAnnotationEnd;

  // Touch events
  canvas.ontouchstart = (e) => {
    e.preventDefault();
    const touch = e.touches[0];
    handleAnnotationStart(touch);
  };
  canvas.ontouchmove = (e) => {
    e.preventDefault();
    const touch = e.touches[0];
    handleAnnotationMove(touch);
  };
  canvas.ontouchend = (e) => {
    e.preventDefault();
    handleAnnotationEnd();
  };
}

/**
 * Get canvas coordinates from event.
 */
function getAnnotationCoords(e) {
  const canvas = annotationState.canvas;
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;

  const clientX = e.clientX !== undefined ? e.clientX : e.pageX;
  const clientY = e.clientY !== undefined ? e.clientY : e.pageY;

  return {
    x: (clientX - rect.left) * scaleX,
    y: (clientY - rect.top) * scaleY,
  };
}

/**
 * Handle drawing start.
 */
function handleAnnotationStart(e) {
  if (!annotationState.imageLoaded) return;

  const coords = getAnnotationCoords(e);
  annotationState.isDrawing = true;
  annotationState.startX = coords.x;
  annotationState.startY = coords.y;

  if (annotationState.currentTool === 'pen') {
    annotationState.currentPath = [{x: coords.x, y: coords.y}];
  }
}

/**
 * Handle drawing move.
 */
function handleAnnotationMove(e) {
  if (!annotationState.isDrawing || !annotationState.imageLoaded) return;

  const coords = getAnnotationCoords(e);

  if (annotationState.currentTool === 'pen') {
    // Add point to path
    annotationState.currentPath.push({x: coords.x, y: coords.y});
    // Redraw with current path
    redrawAnnotationCanvas();
    drawCurrentPath();
  } else {
    // Preview shape
    redrawAnnotationCanvas();
    drawShapePreview(coords.x, coords.y);
  }
}

/**
 * Handle drawing end.
 */
function handleAnnotationEnd() {
  if (!annotationState.isDrawing) return;

  annotationState.isDrawing = false;

  if (annotationState.currentTool === 'pen' && annotationState.currentPath.length > 1) {
    // Commit freehand path
    annotationState.shapes.push({
      type: 'pen',
      points: [...annotationState.currentPath],
      color: annotationState.currentColor,
      stroke: annotationState.currentStroke,
    });
    annotationState.currentPath = [];
    annotationState.undoStack = []; // Clear redo on new action
  } else if (annotationState.currentTool !== 'pen') {
    // Commit shape (using last mouse position - we need to get it somehow)
    // Actually, for shapes we commit on mouseup with the final position
    // The shape was drawn in preview, now we commit it
  }

  redrawAnnotationCanvas();
  updateUndoRedoButtons();
}

/**
 * Draw current freehand path (while drawing).
 */
function drawCurrentPath() {
  const ctx = annotationState.ctx;
  const path = annotationState.currentPath;

  if (path.length < 2) return;

  ctx.strokeStyle = annotationState.currentColor;
  ctx.lineWidth = annotationState.currentStroke;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  ctx.moveTo(path[0].x, path[0].y);
  for (let i = 1; i < path.length; i++) {
    ctx.lineTo(path[i].x, path[i].y);
  }
  ctx.stroke();
}

/**
 * Draw shape preview while dragging.
 */
function drawShapePreview(endX, endY) {
  const ctx = annotationState.ctx;
  const startX = annotationState.startX;
  const startY = annotationState.startY;
  const tool = annotationState.currentTool;

  ctx.strokeStyle = annotationState.currentColor;
  ctx.lineWidth = annotationState.currentStroke;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (tool === 'circle') {
    const radiusX = Math.abs(endX - startX) / 2;
    const radiusY = Math.abs(endY - startY) / 2;
    const centerX = (startX + endX) / 2;
    const centerY = (startY + endY) / 2;

    ctx.beginPath();
    ctx.ellipse(centerX, centerY, radiusX, radiusY, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (tool === 'rect') {
    ctx.strokeRect(startX, startY, endX - startX, endY - startY);
  } else if (tool === 'arrow') {
    drawArrow(ctx, startX, startY, endX, endY);
  }

  // We'll commit the shape here instead of in handleAnnotationEnd
  // Store end coordinates for commit
  annotationState.endX = endX;
  annotationState.endY = endY;
}

/**
 * Draw an arrow from (x1,y1) to (x2,y2).
 */
function drawArrow(ctx, x1, y1, x2, y2) {
  const headLen = 15;
  const angle = Math.atan2(y2 - y1, x2 - x1);

  // Line
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  // Arrowhead
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLen * Math.cos(angle - Math.PI / 6),
    y2 - headLen * Math.sin(angle - Math.PI / 6)
  );
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLen * Math.cos(angle + Math.PI / 6),
    y2 - headLen * Math.sin(angle + Math.PI / 6)
  );
  ctx.stroke();
}

/**
 * Commit shape when mouse up (for non-pen tools).
 */
function handleAnnotationEnd() {
  if (!annotationState.isDrawing) return;
  annotationState.isDrawing = false;

  const tool = annotationState.currentTool;

  if (tool === 'pen' && annotationState.currentPath.length > 1) {
    annotationState.shapes.push({
      type: 'pen',
      points: [...annotationState.currentPath],
      color: annotationState.currentColor,
      stroke: annotationState.currentStroke,
    });
    annotationState.currentPath = [];
  } else if (tool !== 'pen' && annotationState.endX !== undefined) {
    const startX = annotationState.startX;
    const startY = annotationState.startY;
    const endX = annotationState.endX;
    const endY = annotationState.endY;

    // Only commit if there's actual movement
    if (Math.abs(endX - startX) > 5 || Math.abs(endY - startY) > 5) {
      annotationState.shapes.push({
        type: tool,
        startX, startY, endX, endY,
        color: annotationState.currentColor,
        stroke: annotationState.currentStroke,
      });
    }

    annotationState.endX = undefined;
    annotationState.endY = undefined;
  }

  annotationState.undoStack = []; // Clear redo on new action
  redrawAnnotationCanvas();
  updateUndoRedoButtons();
}

/**
 * Redraw the canvas with image and all shapes.
 */
function redrawAnnotationCanvas() {
  const ctx = annotationState.ctx;
  const canvas = annotationState.canvas;
  const img = annotationState.image;

  if (!img) return;

  // Clear and draw image
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);

  // Draw all committed shapes
  for (const shape of annotationState.shapes) {
    ctx.strokeStyle = shape.color;
    ctx.lineWidth = shape.stroke;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (shape.type === 'pen') {
      if (shape.points.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(shape.points[0].x, shape.points[0].y);
      for (let i = 1; i < shape.points.length; i++) {
        ctx.lineTo(shape.points[i].x, shape.points[i].y);
      }
      ctx.stroke();
    } else if (shape.type === 'circle') {
      const radiusX = Math.abs(shape.endX - shape.startX) / 2;
      const radiusY = Math.abs(shape.endY - shape.startY) / 2;
      const centerX = (shape.startX + shape.endX) / 2;
      const centerY = (shape.startY + shape.endY) / 2;
      ctx.beginPath();
      ctx.ellipse(centerX, centerY, radiusX, radiusY, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (shape.type === 'rect') {
      ctx.strokeRect(shape.startX, shape.startY, shape.endX - shape.startX, shape.endY - shape.startY);
    } else if (shape.type === 'arrow') {
      drawArrow(ctx, shape.startX, shape.startY, shape.endX, shape.endY);
    }
  }
}

/**
 * Set the current drawing tool.
 */
function setAnnotationTool(tool) {
  annotationState.currentTool = tool;
  document.querySelectorAll('.tool-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelector(`.tool-btn[data-tool="${tool}"]`).classList.add('active');
}

/**
 * Set the current drawing color.
 */
function setAnnotationColor(color) {
  annotationState.currentColor = color;
  document.querySelectorAll('.color-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelector(`.color-btn[data-color="${color}"]`).classList.add('active');
}

/**
 * Set the current stroke width.
 */
function setAnnotationStroke(width) {
  annotationState.currentStroke = width;
  document.querySelectorAll('.stroke-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelector(`.stroke-btn[data-stroke="${width}"]`).classList.add('active');
}

/**
 * Undo the last drawing action.
 */
function annotationUndo() {
  if (annotationState.shapes.length === 0) return;

  const shape = annotationState.shapes.pop();
  annotationState.undoStack.push(shape);
  redrawAnnotationCanvas();
  updateUndoRedoButtons();
}

/**
 * Redo the last undone action.
 */
function annotationRedo() {
  if (annotationState.undoStack.length === 0) return;

  const shape = annotationState.undoStack.pop();
  annotationState.shapes.push(shape);
  redrawAnnotationCanvas();
  updateUndoRedoButtons();
}

/**
 * Clear all annotations.
 */
function annotationClear() {
  if (annotationState.shapes.length === 0) return;

  if (confirm('¿Borrar todas las anotaciones?')) {
    annotationState.undoStack.push(...annotationState.shapes);
    annotationState.shapes = [];
    redrawAnnotationCanvas();
    updateUndoRedoButtons();
  }
}

/**
 * Update undo/redo button states.
 */
function updateUndoRedoButtons() {
  const undoBtn = document.getElementById('btn-annotation-undo');
  const redoBtn = document.getElementById('btn-annotation-redo');

  undoBtn.disabled = annotationState.shapes.length === 0;
  redoBtn.disabled = annotationState.undoStack.length === 0;
}

/**
 * Close the annotation editor.
 */
function closeAnnotationEditor() {
  document.getElementById('modal-annotation').style.display = 'none';
  annotationState.canvas = null;
  annotationState.ctx = null;
  annotationState.image = null;
}

/**
 * Show the share dialog with preview.
 */
function showAnnotationShareDialog() {
  if (annotationState.shapes.length === 0) {
    toast('Agregue anotaciones antes de compartir');
    return;
  }

  // Generate preview image
  const previewDataUrl = annotationState.canvas.toDataURL('image/png');
  document.getElementById('annotation-share-preview-img').src = previewDataUrl;
  document.getElementById('annotation-share-badge').textContent = annotationState.photoType;
  document.getElementById('annotation-share-message').value = '';

  document.getElementById('modal-annotation-share').style.display = 'flex';
}

/**
 * Send the annotated image to chat.
 */
async function sendAnnotationToChat() {
  const message = document.getElementById('annotation-share-message').value.trim();

  if (!message) {
    toast('Por favor escriba un mensaje');
    return;
  }

  try {
    // 1. Save annotation to backend
    const annotationData = JSON.stringify(annotationState.shapes);
    const annotation = await apiPost('/annotations/', {
      photo_id: annotationState.photoId,
      visit_id: annotationState.visitId,
      photo_type: annotationState.photoType,
      gondola_group_id: annotationState.gondolaGroupId,
      annotation_data: annotationData,
    });

    // 2. Save preview image
    const previewDataUrl = annotationState.canvas.toDataURL('image/png');
    await apiPost(`/annotations/${annotation.id}/preview`, {
      image_data: previewDataUrl,
    });

    // Get updated annotation with preview path
    const updatedAnnotation = await apiGet(`/annotations/${annotation.id}`);

    // 3. Send chat message with annotation reference
    const routeId = annotationState.routeId;
    if (!routeId) {
      toast('No se puede determinar la ruta para el chat');
      return;
    }

    const chatMessage = {
      route_id: routeId,
      text: message,
      message_type: 'ANNOTATED_REFERENCE',
      annotated_reference: {
        annotation_id: annotation.id,
        visit_id: annotationState.visitId,
        store_id: annotationState.storeId,
        store_name: annotationState.storeName,
        photo_id: annotationState.photoId,
        photo_type: annotationState.photoType,
        gondola_group_id: annotationState.gondolaGroupId,
        original_photo_url: annotationState.originalPhotoUrl,
        annotation_preview_url: updatedAnnotation.preview_path,
        captured_at: annotationState.capturedAt,
      },
    };

    await apiPost(`/chat/routes/${routeId}/messages`, chatMessage);

    toast('Foto marcada enviada al chat');
    closeModal('modal-annotation-share');
    closeAnnotationEditor();
    openChatWith(routeId, null);

  } catch (err) {
    console.error('Error sending annotation:', err);
    toast('Error al enviar anotación: ' + err.message);
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ═══ NEW WORKFLOW: Segment-based Photo-first Work Items ═══════════════════
// ══════════════════════════════════════════════════════════════════════════

const SEGMENT_LABELS_NEW = {
  produce: 'Produce',
  provisiones: 'Provisiones',
  congelados: 'Congelados',
};

const ESTADO_OPTIONS = [
  { value: 'llena', label: 'Llena' },
  { value: 'semi', label: 'Semi' },
  { value: 'agotada', label: 'Agotada' },
];

const TRABAJO_OPTIONS = [
  { value: 'organice', label: 'Organicé' },
  { value: 'rellene', label: 'Rellené' },
  { value: 'ordene', label: 'Ordené' },
];

let workflowState = {
  currentSegment: null,
  workItems: [],
  currentWorkItemId: null,
  currentWorkItem: null,
  expandedWorkItemId: null,
  availableSkus: [],
  workItemSkuSelections: {},
};

function resetWorkflowState() {
  workflowState = {
    currentSegment: null,
    workItems: [],
    currentWorkItemId: null,
    currentWorkItem: null,
    expandedWorkItemId: null,
    availableSkus: [],
    workItemSkuSelections: {},
  };
  resetSkuReport();
}

const SEGMENT_STATUS_LABELS = {
  pendiente: 'Pendiente',
  en_progreso: 'En progreso',
  completado: '✓ Completado',
};

// Sections whose store has no approved SKUs ("no_aplica") are hidden and don't block submission.
function segmentsReady(summaries) {
  const applicable = summaries.filter(s => s.status !== 'no_aplica');
  return applicable.every(s => s.status === 'completado');
}

async function updateSegmentStatuses() {
  if (!visitState.visitKey) return;
  const submitBtn = document.getElementById('btn-go-submit');
  const hint = document.getElementById('segment-submit-hint');

  try {
    const summaries = await getSkuReportSummary();
    workflowState.segmentSummaries = Object.fromEntries(summaries.map(s => [s.segment, s]));
    for (const summary of summaries) {
      const card = document.querySelector(`.segment-card[data-segment="${summary.segment}"]`);
      const tab = document.querySelector(`.segment-tab[data-segment="${summary.segment}"]`);
      const applicable = summary.status !== 'no_aplica';
      if (card) card.hidden = !applicable;
      if (tab) tab.hidden = !applicable;
      if (!card || !applicable) continue;

      card.dataset.status = summary.status;
      const progress = summary.status !== 'en_progreso' ? ''
        : summary.skus_pending_photo > 0
          ? ` · fotos antes ${summary.skus_total - summary.skus_pending_photo} de ${summary.skus_total}`
          : ` · ${summary.skus_complete} de ${summary.skus_total}`;
      document.getElementById(`segment-status-${summary.segment}`).textContent =
        SEGMENT_STATUS_LABELS[summary.status] + progress;
      card.setAttribute('aria-label',
        `${SEGMENT_LABELS_NEW[summary.segment]}: ${SEGMENT_STATUS_LABELS[summary.status].replace('✓ ', '')}${progress}`);
    }

    const ready = segmentsReady(summaries);
    const noneApply = summaries.every(s => s.status === 'no_aplica');
    submitBtn.disabled = !ready;
    hint.textContent = noneApply
      ? 'Esta tienda no tiene SKUs aprobados este trimestre.'
      : ready ? '' : 'Complete todas las secciones para enviar la visita.';
  } catch (err) {
    console.error('Error updating segment statuses:', err);
    hint.textContent = 'No se pudo cargar el estado de las secciones. Revise su conexión.';
  }
}

async function enterSegment(segment) {
  workflowState.currentSegment = segment;
  skuReport.filter = 'all';
  skuReport.filterIds = null;
  skuReport.query = '';
  document.getElementById('skr-search').hidden = true;
  document.getElementById('skr-search-input').value = '';

  updateSegmentTabs();
  renderSkuReportHeader();
  showStep(3);
  saveVisitProgress();
  updateSegmentTabStatuses();

  if (!skuReport.bySegment[segment]) {
    document.getElementById('skr-gate').innerHTML = '';
    document.getElementById('skr-pairs').innerHTML = '';
    document.getElementById('skr-list').innerHTML = '<p class="skr-empty">Cargando SKUs…</p>';
    try {
      await ensureSkuReport(segment);
    } catch (err) {
      if (workflowState.currentSegment === segment) {
        document.getElementById('skr-list').innerHTML =
          `<p class="skr-empty">No se pudieron cargar los SKUs: ${escapeHtml(err.message)}</p>`;
      }
      return;
    }
  }
  if (workflowState.currentSegment === segment) renderSkuReport();
}

// Tapping a section card: if its SKUs still need fotos antes, open the camera right away.
// The camera must open inside the tap itself (browsers block it after any waiting).
function openSegment(segment) {
  const summary = workflowState.segmentSummaries?.[segment];
  const needsPhotos = summary ? summary.skus_pending_photo > 0 : false;
  enterSegment(segment);
  if (needsPhotos) startPhotoPair();
}

async function switchSegment(segment) {
  if (workflowState.currentSegment === segment) return;
  saveSkuReports().catch(err => console.error('Error saving SKU report:', err));
  await enterSegment(segment);
}

async function exitSegment() {
  try {
    await saveSkuReports();
    await saveEncargado();
  } catch (err) {
    toast('Error guardando el reporte: ' + err.message);
  }
  workflowState.currentSegment = null;
  showStep(2);
}

function updateSegmentTabs() {
  const tabs = document.querySelectorAll('.segment-tab');
  tabs.forEach(tab => {
    const seg = tab.dataset.segment;
    tab.classList.toggle('active', seg === workflowState.currentSegment);
  });
}

async function updateSegmentTabStatuses() {
  if (!visitState.visitKey) return;

  try {
    const summaries = await getSkuReportSummary();
    for (const summary of summaries) {
      if (!skuReport.bySegment[summary.segment]) {
        setSegmentTabStatus(summary.segment, summary.skus_complete);
      }
    }
  } catch (err) {
    console.error('Error updating segment tab statuses:', err);
  }
}

function setSegmentTabStatus(segment, count) {
  const statusEl = document.getElementById(`segment-tab-status-${segment}`);
  if (statusEl) statusEl.textContent = String(count);
}

async function loadWorkItemsForSegment() {
  const segment = workflowState.currentSegment;
  if (!segment) return;

  try {
    workflowState.workItems = await getWorkItems(visitState.visitId, segment);

    const countEl = document.getElementById('segment-work-item-count');
    const completed = workflowState.workItems.filter(w => w.status === 'completed').length;
    countEl.textContent = `${completed}/${workflowState.workItems.length} completados`;

    renderWorkItemList();
  } catch (err) {
    toast('Error cargando trabajos');
    console.error(err);
  }
}

function renderWorkItemList() {
  const listEl = document.getElementById('work-item-list');

  if (workflowState.workItems.length === 0) {
    listEl.innerHTML = '<p class="meta">No hay trabajos aún. Tome una foto para comenzar.</p>';
    return;
  }

  listEl.innerHTML = workflowState.workItems.map((item, idx) => {
    const statusClass = item.status === 'completed' ? 'completed' : item.status === 'in_progress' ? 'in-progress' : '';
    const statusLabel = item.status === 'completed' ? 'Completado' : item.status === 'in_progress' ? 'En progreso' : 'Pendiente';
    const skuCount = item.sku_actions ? item.sku_actions.length : 0;
    const photoUrl = item.before_photo ? item.before_photo.file_path : '';
    const isExpanded = workflowState.expandedWorkItemId === item.id;

    return `
      <div class="work-item-card ${statusClass} ${isExpanded ? 'expanded' : ''}" data-work-item-id="${item.id}">
        <div class="work-item-card-header" onclick="toggleWorkItemExpand(${item.id})">
          <img class="work-item-thumbnail" src="${photoUrl}" alt="Foto ${idx + 1}">
          <div class="work-item-info">
            <div class="work-item-title">Trabajo ${idx + 1}</div>
            <div class="work-item-meta">${skuCount} SKU(s) documentados</div>
          </div>
          <span class="work-item-status ${item.status}">${statusLabel}</span>
          <button class="work-item-delete-btn" onclick="confirmDeleteWorkItem(${item.id}, event)" title="Eliminar">×</button>
          <span class="work-item-expand-icon">${isExpanded ? '▼' : '›'}</span>
        </div>
        <div class="work-item-card-body" style="display: ${isExpanded ? 'block' : 'none'};">
          <div class="work-item-photo-inline" onclick="openWorkItemPhotoViewer(${item.id})">
            <img src="${photoUrl}" alt="Foto antes">
            <span class="photo-expand-hint">Toca para ampliar</span>
          </div>
          <div class="section-preview" onclick="openSkuModalForItem(${item.id})">
            <span class="section-preview-title">SKUs en esta foto</span>
            <span class="section-preview-summary" id="sku-summary-${item.id}">${skuCount} seleccionados</span>
            <span class="section-preview-arrow">›</span>
          </div>
          <div class="section-preview" onclick="openConditionsModalForItem(${item.id})">
            <span class="section-preview-title">Condiciones</span>
            <span class="section-preview-summary" id="conditions-summary-${item.id}">${getConditionsSummaryText(item)}</span>
            <span class="section-preview-arrow">›</span>
          </div>
          <div class="work-item-inline-actions">
            <button class="btn btn-primary" onclick="captureAfterPhotoForItem(${item.id})">📷 Foto Después</button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function getConditionsSummaryText(item) {
  const conditions = [
    item.prices_on_gondola,
    item.pop_material_present,
    item.product_presentable,
    item.gondola_space_gained
  ];
  const answered = conditions.filter(c => c !== null && c !== undefined).length;
  if (answered === 0) return 'Sin completar';
  if (answered === 4) return 'Completado';
  return `${answered}/4 respondidas`;
}

async function toggleWorkItemExpand(workItemId) {
  const wasExpanded = workflowState.expandedWorkItemId === workItemId;

  if (wasExpanded) {
    workflowState.expandedWorkItemId = null;
    workflowState.currentWorkItemId = null;
    workflowState.currentWorkItem = null;
  } else {
    workflowState.expandedWorkItemId = workItemId;
    workflowState.currentWorkItemId = workItemId;
    workItemConditions = {};

    try {
      const workItem = await getWorkItem(workItemId);
      workflowState.currentWorkItem = workItem;

      const availableData = await getAvailableSKUs(visitState.visitId, workflowState.currentSegment);
      workflowState.availableSkus = availableData.skus;

      const currentSkus = workItem.sku_actions || [];
      workflowState.workItemSkuSelections = {};
      for (const action of currentSkus) {
        let trabajoArr = action.trabajo || [];
        if (typeof trabajoArr === 'string' && trabajoArr) {
          trabajoArr = [trabajoArr];
        }
        workflowState.workItemSkuSelections[action.sku_id] = {
          estado_gondola: action.estado_gondola || '',
          trabajo: trabajoArr,
          orden_cantidad_cajas: action.orden_cantidad_cajas || '',
          orden_fecha_llegada: action.orden_fecha_llegada ? action.orden_fecha_llegada.split('T')[0] : '',
          notes: action.notes || '',
        };
      }

      restoreWorkItemConditions(workItem);
    } catch (err) {
      toast('Error al cargar trabajo: ' + err.message);
      return;
    }
  }

  renderWorkItemList();
}

function openWorkItemPhotoViewer(workItemId) {
  const item = workflowState.workItems.find(w => w.id === workItemId);
  if (!item || !item.before_photo) return;
  openImageViewer(item.before_photo.file_path);
}

async function openSkuModalForItem(workItemId) {
  if (workflowState.currentWorkItemId !== workItemId) {
    await toggleWorkItemExpand(workItemId);
  }
  openSkuModal();
}

async function openConditionsModalForItem(workItemId) {
  if (workflowState.currentWorkItemId !== workItemId) {
    await toggleWorkItemExpand(workItemId);
  }
  openConditionsModal();
}

async function saveExpandedWorkItem(workItemId) {
  if (workflowState.currentWorkItemId !== workItemId) return;

  try {
    await doSaveWorkItem();
    toast('Progreso guardado');

    const updatedItem = await getWorkItem(workItemId);
    const idx = workflowState.workItems.findIndex(w => w.id === workItemId);
    if (idx >= 0) {
      workflowState.workItems[idx] = updatedItem;
      workflowState.currentWorkItem = updatedItem;
    }
    renderWorkItemList();
    updateSegmentCount();
  } catch (err) {
    toast('Error al guardar: ' + err.message);
  }
}

function validateWorkItemCompletion() {
  const skuSelections = workflowState.workItemSkuSelections;
  const skuEntries = Object.entries(skuSelections);

  // Check 1: At least one SKU must be selected
  if (skuEntries.length === 0) {
    return { valid: false, message: 'Seleccione al menos un SKU' };
  }

  // Check 2: Every selected SKU must have all required fields
  for (const [skuId, sel] of skuEntries) {
    const hasEstado = sel.estado_gondola && sel.estado_gondola.length > 0;
    const hasTrabajo = sel.trabajo && sel.trabajo.length > 0;
    const hasFilasEstado = sel.filas_estado && sel.filas_estado > 0;
    const hasFilasNuevas = sel.filas_nuevas && sel.filas_nuevas > 0;

    if (!hasEstado) {
      return { valid: false, message: 'Cada SKU debe tener un estado de góndola seleccionado' };
    }
    if (!hasTrabajo) {
      return { valid: false, message: 'Cada SKU debe tener al menos un trabajo seleccionado' };
    }
    if (!hasFilasEstado) {
      return { valid: false, message: 'Ingrese el número de filas en estado de góndola para cada SKU' };
    }
    if (!hasFilasNuevas) {
      return { valid: false, message: 'Ingrese el número de filas adicionales (mas filas) para cada SKU' };
    }
  }

  // Check 3: All 4 conditions have been answered
  const requiredConditions = ['prices', 'pop', 'presentable', 'gondola_space'];
  const answeredConditions = requiredConditions.filter(c => workItemConditions[c] !== undefined && workItemConditions[c] !== null);

  if (answeredConditions.length < 4) {
    return { valid: false, message: 'Complete todas las condiciones antes de tomar la foto' };
  }

  return { valid: true };
}

function captureAfterPhotoForItem(workItemId) {
  // Validate before allowing photo capture
  const validation = validateWorkItemCompletion();
  if (!validation.valid) {
    toast(validation.message);
    return;
  }

  workflowState.currentWorkItemId = workItemId;
  const input = document.getElementById('camera-work-item-after');
  input.onchange = (e) => onAfterPhotoSelectedForItem(e.target, workItemId);
  input.click();
}

async function onAfterPhotoSelectedForItem(input, workItemId) {
  const file = input.files[0];
  if (!file) return;

  try {
    await doSaveWorkItem();

    const formData = new FormData();
    formData.append('file', file);
    formData.append('photo_type', 'work_item_after');
    formData.append('latitude', visitState.gps.lat || '');
    formData.append('longitude', visitState.gps.lng || '');
    formData.append('gps_accuracy', visitState.gps.accuracy || '');
    formData.append('captured_at', new Date().toISOString());

    const photo = await api(`/visits/${visitState.visitId}/photos`, { method: 'POST', body: formData });
    await completeWorkItem(workItemId, photo.id);

    const updatedItem = await getWorkItem(workItemId);
    const idx = workflowState.workItems.findIndex(w => w.id === workItemId);
    if (idx >= 0) {
      workflowState.workItems[idx] = updatedItem;
    }

    workflowState.expandedWorkItemId = null;
    renderWorkItemList();
    updateSegmentCount();
    saveVisitProgress();

    toast('Trabajo completado');
    input.value = '';
  } catch (err) {
    toast('Error: ' + err.message);
    console.error(err);
  }
}

function updateSegmentCount() {
  const countEl = document.getElementById('segment-work-item-count');
  const completed = workflowState.workItems.filter(w => w.status === 'completed').length;
  const total = workflowState.workItems.length;
  countEl.textContent = `${completed}/${total} completados`;

  // Also update the tab status for current segment
  const segment = workflowState.currentSegment;
  if (segment) {
    const tabStatusEl = document.getElementById(`segment-tab-status-${segment}`);
    if (tabStatusEl) {
      tabStatusEl.textContent = total === 0 ? '0' : `${completed}/${total}`;
    }
  }
}

async function confirmDeleteWorkItem(workItemId, event) {
  event.stopPropagation();

  if (!confirm('¿Eliminar este trabajo?')) {
    return;
  }

  try {
    await deleteWorkItem(workItemId);

    // Remove from local state
    workflowState.workItems = workflowState.workItems.filter(w => w.id !== workItemId);
    renderWorkItemList();

    // Update count
    const countEl = document.getElementById('segment-work-item-count');
    const completed = workflowState.workItems.filter(w => w.status === 'completed').length;
    countEl.textContent = `${completed}/${workflowState.workItems.length} completados`;

    toast('Trabajo eliminado');
  } catch (err) {
    toast('Error al eliminar: ' + err.message);
  }
}

function captureWorkItemPhoto() {
  const input = document.getElementById('camera-work-item');
  input.onchange = (e) => onWorkItemPhotoSelected(e.target);
  input.click();
}

async function onWorkItemPhotoSelected(input) {
  const file = input.files[0];
  if (!file) return;

  const segment = workflowState.currentSegment;

  try {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('photo_type', 'work_item_before');
    formData.append('latitude', visitState.gps.lat || '');
    formData.append('longitude', visitState.gps.lng || '');
    formData.append('gps_accuracy', visitState.gps.accuracy || '');
    formData.append('captured_at', new Date().toISOString());

    const photo = await api(`/visits/${visitState.visitId}/photos`, { method: 'POST', body: formData });

    const workItem = await createWorkItem(visitState.visitId, segment, photo.id);

    workflowState.workItems.push(workItem);
    renderWorkItemList();

    const countEl = document.getElementById('segment-work-item-count');
    const completed = workflowState.workItems.filter(w => w.status === 'completed').length;
    countEl.textContent = `${completed}/${workflowState.workItems.length} completados`;

    toast('Foto guardada. Toque para documentar.');

    input.value = '';

  } catch (err) {
    toast('Error al crear trabajo: ' + err.message);
    console.error(err);
  }
}

async function openWorkItem(workItemId) {
  workflowState.currentWorkItemId = workItemId;
  workItemConditions = {};

  try {
    const workItem = await getWorkItem(workItemId);
    workflowState.currentWorkItem = workItem;

    const photoImg = document.getElementById('work-item-photo-img');
    if (workItem.before_photo && workItem.before_photo.file_path) {
      photoImg.src = workItem.before_photo.file_path;
    } else {
      photoImg.src = '';
    }

    const statusBadge = document.getElementById('work-item-status-badge');
    statusBadge.textContent = workItem.status === 'completed' ? 'Completado' : workItem.status === 'in_progress' ? 'En progreso' : 'Pendiente';
    statusBadge.className = 'work-item-status-badge ' + (workItem.status === 'completed' ? 'completed' : '');

    const availableData = await getAvailableSKUs(visitState.visitId, workflowState.currentSegment);
    workflowState.availableSkus = availableData.skus;

    const currentSkuIds = workItem.sku_actions ? workItem.sku_actions.map(a => a.sku_id) : [];
    const currentSkus = workItem.sku_actions || [];

    workflowState.workItemSkuSelections = {};
    for (const action of currentSkus) {
      let trabajoArr = action.trabajo || [];
      if (typeof trabajoArr === 'string' && trabajoArr) {
        trabajoArr = [trabajoArr];
      }
      workflowState.workItemSkuSelections[action.sku_id] = {
        estado_gondola: action.estado_gondola || '',
        trabajo: trabajoArr,
        orden_cantidad_cajas: action.orden_cantidad_cajas || '',
        orden_fecha_llegada: action.orden_fecha_llegada ? action.orden_fecha_llegada.split('T')[0] : '',
        notes: action.notes || '',
      };
    }

    const allSkus = [...workflowState.availableSkus];
    for (const action of currentSkus) {
      if (!allSkus.find(s => s.id === action.sku_id) && action.sku) {
        allSkus.push(action.sku);
      }
    }

    renderWorkItemSkuList(allSkus, currentSkuIds);
    updateSkuSummary();

    restoreWorkItemConditions(workItem);
    updateConditionsSummary();

    showStep(4);

  } catch (err) {
    toast('Error al abrir trabajo: ' + err.message);
    console.error(err);
  }
}

function toggleWorkItemPhoto() {
  const photoImg = document.getElementById('work-item-photo-img');
  if (!photoImg.src) return;

  const modal = document.createElement('div');
  modal.className = 'photo-modal';
  modal.innerHTML = `<img src="${photoImg.src}" alt="Foto ampliada">`;
  modal.onclick = () => modal.remove();
  document.body.appendChild(modal);
}

function openSkuModal() {
  const skus = [...workflowState.availableSkus];
  const currentSkuIds = Object.keys(workflowState.workItemSkuSelections).map(id => parseInt(id));

  // Add any SKUs from current selections that aren't in available
  if (workflowState.currentWorkItem && workflowState.currentWorkItem.sku_actions) {
    for (const action of workflowState.currentWorkItem.sku_actions) {
      if (!skus.find(s => s.id === action.sku_id) && action.sku) {
        skus.push(action.sku);
      }
    }
  }

  const modal = document.createElement('div');
  modal.className = 'fullscreen-modal';
  modal.id = 'sku-modal';
  modal.innerHTML = `
    <div class="fullscreen-modal-header">
      <h3>SKUs en esta foto</h3>
      <button class="fullscreen-modal-close" onclick="closeSkuModal()">×</button>
    </div>
    <div class="fullscreen-modal-body">
      <ul class="sku-list" id="modal-sku-list"></ul>
    </div>
    <div class="fullscreen-modal-footer">
      <button class="btn btn-secondary" onclick="goToConditionsFromSku()">Condiciones →</button>
      <button class="btn btn-primary" onclick="closeSkuModal()">Listo</button>
    </div>
  `;
  document.body.appendChild(modal);

  // Render SKU list directly in modal
  renderModalSkuList(skus, currentSkuIds);
}

function renderModalSkuList(skus, selectedIds) {
  const listEl = document.getElementById('modal-sku-list');
  if (!listEl) return;

  if (skus.length === 0) {
    listEl.innerHTML = '<p class="meta">No hay SKUs disponibles para este segmento.</p>';
    return;
  }

  listEl.innerHTML = skus.map(sku => {
    const isSelected = selectedIds.includes(sku.id) || !!workflowState.workItemSkuSelections[sku.id];
    const selection = workflowState.workItemSkuSelections[sku.id] || {};
    const filasEstado = selection.filas_estado || 0;
    const filasNuevas = selection.filas_nuevas || 0;

    return `
      <li class="sku-item ${isSelected ? 'selected' : ''}" data-sku-id="${sku.id}">
        <div class="sku-header">
          <div class="sku-info">
            <span class="sku-name">${sku.name}</span>
            <span class="sku-meta">${sku.brand || ''}</span>
          </div>
        </div>
        <div class="sku-estado-trabajo">
          <div class="sku-chips-group">
            <label>Estado góndola</label>
            <div class="chip-buttons">
              ${ESTADO_OPTIONS.map(o => `<span class="chip chip-estado ${selection.estado_gondola === o.value ? 'active' : ''}" data-sku="${sku.id}" data-field="estado_gondola" data-value="${o.value}">${o.label}</span>`).join('')}
              <div class="filas-counter" data-sku="${sku.id}" data-field="filas_estado">
                <button class="filas-btn minus" onclick="adjustFilas(${sku.id}, 'filas_estado', -1, event)">−</button>
                <span class="filas-value">${filasEstado > 0 ? filasEstado : 'filas'}</span>
                <button class="filas-btn plus" onclick="adjustFilas(${sku.id}, 'filas_estado', 1, event)">+</button>
              </div>
            </div>
          </div>
          <div class="sku-chips-group">
            <label>Trabajo</label>
            <div class="chip-buttons chip-buttons-multi">
              ${TRABAJO_OPTIONS.map(o => `<span class="chip chip-trabajo ${(selection.trabajo || []).includes(o.value) ? 'active' : ''}" data-sku="${sku.id}" data-field="trabajo" data-value="${o.value}">${o.label}</span>`).join('')}
              <div class="filas-counter" data-sku="${sku.id}" data-field="filas_nuevas">
                <button class="filas-btn minus" onclick="adjustFilas(${sku.id}, 'filas_nuevas', -1, event)">−</button>
                <span class="filas-value">${filasNuevas > 0 ? filasNuevas : 'mas filas'}</span>
                <button class="filas-btn plus" onclick="adjustFilas(${sku.id}, 'filas_nuevas', 1, event)">+</button>
              </div>
            </div>
          </div>
        </div>
        <div class="ordene-fields" id="modal-ordene-fields-${sku.id}" style="display:${(selection.trabajo || []).includes('ordene') ? 'flex' : 'none'};">
          <div class="sku-field-group">
            <label>Cantidad cajas</label>
            <div class="filas-counter ordene-counter" data-sku="${sku.id}" data-field="orden_cantidad_cajas">
              <button class="filas-btn minus" onclick="adjustFilas(${sku.id}, 'orden_cantidad_cajas', -1, event)">−</button>
              <span class="filas-value">${selection.orden_cantidad_cajas > 0 ? selection.orden_cantidad_cajas : 'cajas'}</span>
              <button class="filas-btn plus" onclick="adjustFilas(${sku.id}, 'orden_cantidad_cajas', 1, event)">+</button>
            </div>
          </div>
          <div class="sku-field-group">
            <label>Fecha llegada</label>
            <input type="date" value="${selection.orden_fecha_llegada || ''}" data-sku="${sku.id}" data-field="orden_fecha_llegada">
          </div>
        </div>
      </li>
    `;
  }).join('');

  // Attach event listeners using delegation
  listEl.addEventListener('click', handleModalSkuClick);
  listEl.addEventListener('change', handleModalSkuChange);
}

function adjustFilas(skuId, field, delta, event) {
  event.stopPropagation();

  if (!workflowState.workItemSkuSelections[skuId]) {
    workflowState.workItemSkuSelections[skuId] = {
      estado_gondola: '',
      trabajo: [],
      orden_cantidad_cajas: 0,
      orden_fecha_llegada: '',
      filas_estado: 0,
      filas_nuevas: 0,
      notes: '',
    };
    const itemEl = event.target.closest('.sku-item');
    if (itemEl) itemEl.classList.add('selected');
  }

  const current = workflowState.workItemSkuSelections[skuId][field] || 0;
  const newValue = Math.max(0, current + delta);
  workflowState.workItemSkuSelections[skuId][field] = newValue;

  // Update display
  const counter = event.target.closest('.filas-counter');
  const valueEl = counter.querySelector('.filas-value');
  const placeholders = {
    filas_estado: 'filas',
    filas_nuevas: 'mas filas',
    orden_cantidad_cajas: 'cajas'
  };
  const placeholder = placeholders[field] || '0';
  valueEl.textContent = newValue > 0 ? newValue : placeholder;
}

function handleModalSkuClick(e) {
  const chip = e.target.closest('.chip');
  if (!chip) return;

  const skuId = parseInt(chip.dataset.sku);
  const field = chip.dataset.field;
  const value = chip.dataset.value;

  // Initialize selection if needed
  if (!workflowState.workItemSkuSelections[skuId]) {
    workflowState.workItemSkuSelections[skuId] = {
      estado_gondola: '',
      trabajo: [],
      orden_cantidad_cajas: 0,
      orden_fecha_llegada: '',
      filas_estado: 0,
      filas_nuevas: 0,
      notes: '',
    };
    const itemEl = chip.closest('.sku-item');
    if (itemEl) itemEl.classList.add('selected');
  }

  if (field === 'trabajo') {
    const trabajoArr = workflowState.workItemSkuSelections[skuId].trabajo || [];
    const idx = trabajoArr.indexOf(value);
    if (idx >= 0) {
      trabajoArr.splice(idx, 1);
      chip.classList.remove('active');
    } else {
      trabajoArr.push(value);
      chip.classList.add('active');
    }
    workflowState.workItemSkuSelections[skuId].trabajo = trabajoArr;

    const ordeneFieldsEl = document.getElementById(`modal-ordene-fields-${skuId}`);
    if (ordeneFieldsEl) {
      ordeneFieldsEl.style.display = trabajoArr.includes('ordene') ? 'flex' : 'none';
    }
  } else {
    // Single-select for estado_gondola - toggle off if clicking same value
    const currentValue = workflowState.workItemSkuSelections[skuId][field];
    if (currentValue === value) {
      // Clicking same chip - deselect it
      workflowState.workItemSkuSelections[skuId][field] = '';
      chip.classList.remove('active');
    } else {
      // Selecting a different chip
      workflowState.workItemSkuSelections[skuId][field] = value;
      chip.parentElement.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
    }
  }
}

function handleModalSkuChange(e) {
  const input = e.target;
  if (!input.dataset.sku) return;

  const skuId = parseInt(input.dataset.sku);
  const field = input.dataset.field;

  if (!workflowState.workItemSkuSelections[skuId]) {
    workflowState.workItemSkuSelections[skuId] = {};
  }
  workflowState.workItemSkuSelections[skuId][field] = input.value;
}

function closeSkuModal() {
  const modal = document.getElementById('sku-modal');
  if (modal) {
    modal.remove();
    updateSkuSummary();
    // Re-render the hidden original list to stay in sync
    const allSkus = [...workflowState.availableSkus];
    if (workflowState.currentWorkItem && workflowState.currentWorkItem.sku_actions) {
      for (const action of workflowState.currentWorkItem.sku_actions) {
        if (!allSkus.find(s => s.id === action.sku_id) && action.sku) {
          allSkus.push(action.sku);
        }
      }
    }
    const currentSkuIds = Object.keys(workflowState.workItemSkuSelections).map(id => parseInt(id));
    renderWorkItemSkuList(allSkus, currentSkuIds);

    // Auto-save when closing modal
    autoSaveWorkItem();
  }
}

function goToConditionsFromSku() {
  closeSkuModal();
  openConditionsModal();
}

function updateSkuSummary() {
  const count = Object.keys(workflowState.workItemSkuSelections).length;
  const text = count > 0 ? `${count} seleccionado${count > 1 ? 's' : ''}` : '0 seleccionados';

  const summaryEl = document.getElementById('sku-summary');
  if (summaryEl) {
    summaryEl.textContent = text;
  }

  if (workflowState.currentWorkItemId) {
    const itemSummaryEl = document.getElementById(`sku-summary-${workflowState.currentWorkItemId}`);
    if (itemSummaryEl) {
      itemSummaryEl.textContent = text;
    }
  }
}

function openConditionsModal() {
  const content = document.getElementById('conditions-modal-content').innerHTML;

  const modal = document.createElement('div');
  modal.className = 'fullscreen-modal';
  modal.id = 'conditions-modal';
  modal.innerHTML = `
    <div class="fullscreen-modal-header">
      <h3>Condiciones</h3>
      <button class="fullscreen-modal-close" onclick="closeConditionsModal()">×</button>
    </div>
    <div class="fullscreen-modal-body">
      ${content}
    </div>
    <div class="fullscreen-modal-footer">
      <button class="btn btn-primary" onclick="closeConditionsModal()">Listo</button>
    </div>
  `;
  document.body.appendChild(modal);

  // Restore toggle button states and inline notes
  restoreConditionButtonStates(modal);

  // Re-bind event handlers for toggle buttons
  modal.querySelectorAll('.toggle-btn').forEach(btn => {
    const onclick = btn.getAttribute('onclick');
    if (onclick) {
      btn.onclick = function() { eval(onclick); };
    }
  });

  // Re-bind event handlers for inline notes textareas
  modal.querySelectorAll('.condition-notes-inline textarea').forEach(textarea => {
    const oninput = textarea.getAttribute('oninput');
    if (oninput) {
      textarea.oninput = function() { eval(oninput); };
    }
  });
}

function restoreConditionButtonStates(container) {
  const conditions = [
    { field: 'prices', labelMatch: 'precios' },
    { field: 'pop', labelMatch: 'PoP' },
    { field: 'presentable', labelMatch: 'presentable' },
    { field: 'gondola_space', labelMatch: 'espacio' },
  ];

  for (const cond of conditions) {
    const value = workItemConditions[cond.field];
    if (value !== undefined) {
      container.querySelectorAll('.condition-check').forEach(check => {
        const label = check.querySelector('label').textContent;
        if (label.includes(cond.labelMatch)) {
          check.querySelectorAll('.toggle-btn').forEach(btn => {
            const isYes = btn.textContent.trim() === 'Sí';
            if ((value && isYes) || (!value && !isYes)) {
              btn.classList.add(value ? 'selected-yes' : 'selected-no');
            }
          });

          // Show/hide and populate inline notes
          const inlineNotes = check.querySelector('.condition-notes-inline');
          if (inlineNotes) {
            inlineNotes.style.display = value === false ? 'block' : 'none';
            const textarea = inlineNotes.querySelector('textarea');
            if (textarea && workItemConditionNotes[cond.field]) {
              textarea.value = workItemConditionNotes[cond.field];
            }
          }
        }
      });
    }
  }
}

function closeConditionsModal() {
  const modal = document.getElementById('conditions-modal');
  if (modal) {
    // Sync inline notes from modal to state
    const fields = ['prices', 'pop', 'presentable', 'gondola_space'];
    fields.forEach(field => {
      const inlineNotes = modal.querySelector(`#condition-notes-${field} textarea`);
      if (inlineNotes) {
        workItemConditionNotes[field] = inlineNotes.value;
      }
      // Also sync back to hidden template
      const originalInlineNotes = document.querySelector(`#conditions-modal-content #condition-notes-${field} textarea`);
      if (originalInlineNotes && inlineNotes) {
        originalInlineNotes.value = inlineNotes.value;
      }
    });

    modal.remove();
    updateConditionsSummary();

    // Auto-save when closing modal
    autoSaveWorkItem();
  }
}

function updateConditionsSummary() {
  const total = 4;
  const answered = Object.keys(workItemConditions).length;
  let text;
  if (answered === 0) {
    text = 'Sin completar';
  } else if (answered < total) {
    text = `${answered}/${total} respondidas`;
  } else {
    text = 'Completado';
  }

  const summaryEl = document.getElementById('conditions-summary');
  if (summaryEl) {
    summaryEl.textContent = text;
  }

  if (workflowState.currentWorkItemId) {
    const itemSummaryEl = document.getElementById(`conditions-summary-${workflowState.currentWorkItemId}`);
    if (itemSummaryEl) {
      itemSummaryEl.textContent = text;
    }
  }
}

function renderWorkItemSkuList(skus, selectedIds) {
  const listEl = document.getElementById('work-item-sku-list');

  if (skus.length === 0) {
    listEl.innerHTML = '<p class="meta">No hay SKUs disponibles para este segmento.</p>';
    return;
  }

  listEl.innerHTML = skus.map(sku => {
    const isSelected = selectedIds.includes(sku.id);
    const selection = workflowState.workItemSkuSelections[sku.id] || {};

    return `
      <li class="sku-item ${isSelected ? 'selected' : ''}" data-sku-id="${sku.id}">
        <div class="sku-header">
          <div class="sku-info">
            <span class="sku-name">${sku.name}</span>
            <span class="sku-meta">${sku.brand || ''}</span>
          </div>
        </div>
        <div class="sku-estado-trabajo" id="sku-fields-${sku.id}">
          <div class="sku-chips-group">
            <label>Estado góndola</label>
            <div class="chip-buttons">
              ${ESTADO_OPTIONS.map(o => `<span class="chip chip-estado ${selection.estado_gondola === o.value ? 'active' : ''}" onclick="selectSkuChip(${sku.id}, 'estado_gondola', '${o.value}', this)">${o.label}</span>`).join('')}
            </div>
          </div>
          <div class="sku-chips-group">
            <label>Trabajo</label>
            <div class="chip-buttons chip-buttons-multi">
              ${TRABAJO_OPTIONS.map(o => `<span class="chip chip-trabajo ${(selection.trabajo || []).includes(o.value) ? 'active' : ''}" onclick="selectSkuChip(${sku.id}, 'trabajo', '${o.value}', this)">${o.label}</span>`).join('')}
            </div>
          </div>
        </div>
        <div class="ordene-fields" id="ordene-fields-${sku.id}" style="display:${(selection.trabajo || []).includes('ordene') ? 'flex' : 'none'};">
          <div class="sku-field-group">
            <label>Cantidad cajas</label>
            <input type="number" min="1" value="${selection.orden_cantidad_cajas || ''}" onchange="updateSkuField(${sku.id}, 'orden_cantidad_cajas', this.value)">
          </div>
          <div class="sku-field-group">
            <label>Fecha llegada</label>
            <input type="date" value="${selection.orden_fecha_llegada || ''}" onchange="updateSkuField(${sku.id}, 'orden_fecha_llegada', this.value)">
          </div>
        </div>
      </li>
    `;
  }).join('');
}

function selectSkuChip(skuId, field, value, chipEl) {
  // Auto-select the SKU when any chip is clicked
  if (!workflowState.workItemSkuSelections[skuId]) {
    workflowState.workItemSkuSelections[skuId] = {
      estado_gondola: '',
      trabajo: [],
      orden_cantidad_cajas: '',
      orden_fecha_llegada: '',
      notes: '',
    };
    // Mark item as selected visually
    const itemEl = chipEl.closest('.sku-item');
    if (itemEl) itemEl.classList.add('selected');
  }

  if (field === 'trabajo') {
    // Multi-select: toggle value in array
    const trabajoArr = workflowState.workItemSkuSelections[skuId].trabajo || [];
    const idx = trabajoArr.indexOf(value);
    if (idx >= 0) {
      trabajoArr.splice(idx, 1);
      chipEl.classList.remove('active');
    } else {
      trabajoArr.push(value);
      chipEl.classList.add('active');
    }
    workflowState.workItemSkuSelections[skuId].trabajo = trabajoArr;

    // Show/hide ordene fields based on whether 'ordene' is selected
    const ordeneFieldsEl = document.getElementById(`ordene-fields-${skuId}`);
    ordeneFieldsEl.style.display = trabajoArr.includes('ordene') ? 'flex' : 'none';
  } else {
    // Single-select for estado_gondola - toggle off if clicking same value
    const currentValue = workflowState.workItemSkuSelections[skuId][field];
    if (currentValue === value) {
      // Clicking same chip - deselect it
      workflowState.workItemSkuSelections[skuId][field] = '';
      chipEl.classList.remove('active');
    } else {
      // Selecting a different chip
      workflowState.workItemSkuSelections[skuId][field] = value;
      chipEl.parentElement.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
      chipEl.classList.add('active');
    }
  }
}

function toggleWorkItemSku(skuId, isChecked) {
  const fieldsEl = document.getElementById(`sku-fields-${skuId}`);
  const itemEl = fieldsEl.closest('.sku-item');

  if (isChecked) {
    itemEl.classList.add('selected');
    fieldsEl.style.display = 'flex';
    if (!workflowState.workItemSkuSelections[skuId]) {
      workflowState.workItemSkuSelections[skuId] = {
        estado_gondola: '',
        trabajo: [],
        orden_cantidad_cajas: '',
        orden_fecha_llegada: '',
        notes: '',
      };
    }
  } else {
    itemEl.classList.remove('selected');
    fieldsEl.style.display = 'none';
    document.getElementById(`ordene-fields-${skuId}`).style.display = 'none';
    delete workflowState.workItemSkuSelections[skuId];
  }
}

function updateSkuField(skuId, field, value) {
  if (!workflowState.workItemSkuSelections[skuId]) {
    workflowState.workItemSkuSelections[skuId] = {};
  }
  workflowState.workItemSkuSelections[skuId][field] = value;
}

function restoreWorkItemConditions(workItem) {
  const conditions = [
    { field: 'prices', dbField: 'prices_on_gondola', value: workItem.prices_on_gondola, labelMatch: 'precios', noteLabel: 'Precios' },
    { field: 'pop', dbField: 'pop_material_present', value: workItem.pop_material_present, labelMatch: 'PoP', noteLabel: 'Material PoP' },
    { field: 'presentable', dbField: 'product_presentable', value: workItem.product_presentable, labelMatch: 'presentable', noteLabel: 'Presentable' },
    { field: 'gondola_space', dbField: 'gondola_space_gained', value: workItem.gondola_space_gained, labelMatch: 'espacio', noteLabel: 'Espacio góndola' },
  ];

  // Clear all toggle buttons and notes
  document.querySelectorAll('#conditions-modal-content .toggle-btn').forEach(btn => {
    btn.classList.remove('selected-yes', 'selected-no');
  });
  workItemConditionNotes = {};

  // Parse combined notes back into individual fields
  const combinedNotes = workItem.condition_notes || '';
  for (const cond of conditions) {
    const regex = new RegExp(`${cond.noteLabel}: (.+?)(?=\\n|$)`);
    const match = combinedNotes.match(regex);
    if (match) {
      workItemConditionNotes[cond.field] = match[1];
    }
  }

  for (const cond of conditions) {
    if (cond.value !== null) {
      workItemConditions[cond.field] = cond.value;
      const btns = document.querySelectorAll(`#conditions-modal-content .condition-check .toggle-btn`);
      btns.forEach(btn => {
        const label = btn.closest('.condition-check').querySelector('label').textContent;
        if (label.includes(cond.labelMatch)) {
          const isYes = btn.textContent.trim() === 'Sí';
          if ((cond.value && isYes) || (!cond.value && !isYes)) {
            btn.classList.add(cond.value ? 'selected-yes' : 'selected-no');
          }
        }
      });

      // Show/hide inline notes
      const inlineNotesEl = document.getElementById(`condition-notes-${cond.field}`);
      if (inlineNotesEl) {
        inlineNotesEl.style.display = cond.value === false ? 'block' : 'none';
        const textarea = inlineNotesEl.querySelector('textarea');
        if (textarea) {
          textarea.value = workItemConditionNotes[cond.field] || '';
        }
      }
    }
  }
}

let workItemConditions = {};
let workItemConditionNotes = {};

function setWorkItemCondition(field, value, btn) {
  workItemConditions[field] = value;

  btn.parentElement.querySelectorAll('.toggle-btn').forEach(b => {
    b.classList.remove('selected-yes', 'selected-no');
  });
  btn.classList.add(value ? 'selected-yes' : 'selected-no');

  // Show/hide inline notes field for this specific condition
  // Find the inline notes element relative to the button's condition-check container
  const conditionCheck = btn.closest('.condition-check');
  const inlineNotesEl = conditionCheck ? conditionCheck.querySelector('.condition-notes-inline') : null;
  if (inlineNotesEl) {
    inlineNotesEl.style.display = value === false ? 'block' : 'none';
    if (value !== false) {
      // Clear notes when switching to Yes
      workItemConditionNotes[field] = '';
      const textarea = inlineNotesEl.querySelector('textarea');
      if (textarea) textarea.value = '';
    }
  }

  // Auto-save
  autoSaveWorkItem();
}

function updateConditionNote(field, value) {
  workItemConditionNotes[field] = value;
}

let autoSaveTimeout = null;

async function autoSaveWorkItem() {
  if (!workflowState.currentWorkItemId) return;

  // Debounce: wait 500ms after last action before saving
  if (autoSaveTimeout) clearTimeout(autoSaveTimeout);

  autoSaveTimeout = setTimeout(async () => {
    try {
      await doSaveWorkItem();

      // Update the work item in local state
      const workItemId = workflowState.currentWorkItemId;
      const updatedItem = await getWorkItem(workItemId);
      const idx = workflowState.workItems.findIndex(w => w.id === workItemId);
      if (idx >= 0) {
        workflowState.workItems[idx] = updatedItem;
        workflowState.currentWorkItem = updatedItem;
      }

      // Re-render to update status
      renderWorkItemList();
      updateSegmentCount();
    } catch (err) {
      console.error('Auto-save error:', err);
    }
  }, 500);
}

async function doSaveWorkItem() {
  const workItemId = workflowState.currentWorkItemId;
  if (!workItemId) return;

  const skuActions = [];
  for (const [skuIdStr, data] of Object.entries(workflowState.workItemSkuSelections)) {
    const skuId = parseInt(skuIdStr);
    const trabajoArr = data.trabajo || [];

    if (!data.estado_gondola && trabajoArr.length === 0) {
      continue;
    }

    const action = {
      sku_id: skuId,
      estado_gondola: data.estado_gondola || null,
      trabajo: trabajoArr,
      notes: data.notes || null,
    };

    if (trabajoArr.includes('ordene')) {
      action.orden_cantidad_cajas = parseInt(data.orden_cantidad_cajas) || null;
      action.orden_fecha_llegada = data.orden_fecha_llegada ? new Date(data.orden_fecha_llegada).toISOString() : null;
    }

    skuActions.push(action);
  }

  // Combine all condition notes into a single string
  const noteLabels = {
    prices: 'Precios',
    pop: 'Material PoP',
    presentable: 'Presentable',
    gondola_space: 'Espacio góndola'
  };
  const combinedNotes = Object.entries(workItemConditionNotes)
    .filter(([field, note]) => note && note.trim())
    .map(([field, note]) => `${noteLabels[field]}: ${note}`)
    .join('\n');

  await updateWorkItem(workItemId, {
    sku_actions: skuActions,
    prices_on_gondola: workItemConditions.prices ?? null,
    pop_material_present: workItemConditions.pop ?? null,
    product_presentable: workItemConditions.presentable ?? null,
    gondola_space_gained: workItemConditions.gondola_space ?? null,
    condition_notes: combinedNotes || null,
  });

  saveVisitProgress();
}

async function saveWorkItemProgress() {
  try {
    await doSaveWorkItem();
    toast('Progreso guardado');
  } catch (err) {
    toast('Error al guardar: ' + err.message);
    console.error(err);
  }
}

function captureAfterPhoto() {
  saveWorkItemProgress();

  const input = document.getElementById('camera-work-item-after');
  input.onchange = (e) => onAfterPhotoSelected(e.target);
  input.click();
}

async function onAfterPhotoSelected(input) {
  const file = input.files[0];
  if (!file) return;

  const workItemId = workflowState.currentWorkItemId;

  try {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('photo_type', 'work_item_after');
    formData.append('latitude', visitState.gps.lat || '');
    formData.append('longitude', visitState.gps.lng || '');
    formData.append('gps_accuracy', visitState.gps.accuracy || '');
    formData.append('captured_at', new Date().toISOString());

    const photo = await api(`/visits/${visitState.visitId}/photos`, { method: 'POST', body: formData });

    await completeWorkItem(workItemId, photo.id);

    toast('Trabajo completado');

    input.value = '';
    workflowState.currentWorkItemId = null;
    workflowState.currentWorkItem = null;
    workItemConditions = {};

    await loadWorkItemsForSegment();
    showStep(3);
    saveVisitProgress();

  } catch (err) {
    toast('Error al completar trabajo: ' + err.message);
    console.error(err);
  }
}

function exitWorkItem() {
  workflowState.currentWorkItemId = null;
  workflowState.currentWorkItem = null;
  workItemConditions = {};
  showStep(3);
}

async function goToSubmit() {
  try {
    await saveSkuReports();
    const summaries = await getSkuReportSummary();
    if (!segmentsReady(summaries)) {
      toast('Complete todas las secciones antes de enviar la visita');
      workflowState.currentSegment = null;
      showStep(2);
      return;
    }
  } catch (err) {
    toast('Error guardando el reporte: ' + err.message);
    return;
  }
  showStep(5);
  saveVisitProgress();
}

function backToSegmentWork() {
  workflowState.currentSegment = null;
  showStep(2);
}

// ══════════════════════════════════════════════════════════════════════════
// ═══ SEGMENT SKU REPORT (cajas puestas / cajas para ordenar + fotos) ═════
// ══════════════════════════════════════════════════════════════════════════

let skuReport = { filter: 'all', query: '', bySegment: {} };
let skuReportSaveTimer = null;
let skuReportSaving = Promise.resolve();
let photoSheet = null;

const SKR_ICON_MINUS = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14"></path></svg>';
const SKR_ICON_PLUS = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14"></path><path d="M5 12h14"></path></svg>';
const SKR_ICON_CAMERA = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V9a1 1 0 011-1z"></path><circle cx="12" cy="13.5" r="3.5"></circle></svg>';

function resetSkuReport() {
  clearTimeout(skuReportSaveTimer);
  skuReport = { filter: 'all', query: '', bySegment: {}, allLocal: false };
}

function currentSkuReport() {
  return skuReport.bySegment[workflowState.currentSegment];
}

// Per-section status. A visit worked on this phone has all its sections here, so it's
// computed on the phone (same rules as the server); otherwise it's asked from the server.
function getSkuReportSummary() {
  if (skuReport.allLocal && SEGMENTS_ALL.every(seg => skuReport.bySegment[seg])) {
    return Promise.resolve(SEGMENTS_ALL.map(seg => localSegmentSummary(seg, skuReport.bySegment[seg])));
  }
  return apiGet(`/visits/${visitState.visitId}/sku-report/summary`);
}

function localSegmentSummary(segment, report) {
  const ids = report.skus.map(s => s.id);
  const registered = ids.filter(id => isSkuRegistered(report.counts[id]));
  const notBought = ids.filter(id => isNotBought(report, id));
  const agotado = ids.filter(id => isAgotado(report, id));
  const complete = ids.filter(id => isSkuComplete(report, id));
  const inPair = new Set(report.pairs.flatMap(p => p.sku_ids));
  const withAfter = new Set(report.pairs.filter(p => p.despues).flatMap(p => p.sku_ids));
  const pending = unclassifiedSkus(report).length;
  const encOk = !encargadoProblem(report);
  let status = !ids.length ? 'no_aplica'
    : complete.length === ids.length ? 'completado'
    : (registered.length || report.pairs.length || notBought.length || agotado.length) ? 'en_progreso' : 'pendiente';
  if (status === 'completado' && !encOk) status = 'en_progreso';
  const sum = key => registered.reduce((t, id) => t + (report.counts[id][key] || 0), 0);
  return {
    segment, status,
    encargado: encOk ? `${report.encargadoNombre.trim()} ${report.encargadoApellido.trim()}` : null,
    encargado_nombre: report.encargadoNombre, encargado_apellido: report.encargadoApellido,
    skus_total: ids.length, skus_pending_photo: pending, skus_no_se_compra: notBought.length,
    skus_agotado: agotado.length,
    skus_agotado_sin_cajas: agotado.filter(id => !isSkuComplete(report, id)).length,
    skus_reported: registered.length, skus_with_before_photo: ids.filter(id => inPair.has(id)).length,
    skus_with_after_photo: ids.filter(id => withAfter.has(id)).length, skus_complete: complete.length,
    cajas_puestas: sum('p'), cajas_faltaron: sum('f'), pairs: report.pairs.length,
    pairs_without_after: report.pairs.filter(p => !p.despues).length,
    pairs_flagged: report.pairs.filter(p => (p.flags || []).length).length,
  };
}

// counts[skuId] = { p, f }: both null until the SKU is registered (0 is a real entry).
async function loadSkuReport(segment, visitId = visitState.visitId) {
  const data = await apiGet(`/visits/${visitId}/sku-report?segment=${segment}`);
  return {
    skus: data.skus,
    editable: data.editable,
    // i: optional inventory count (null = not counted)
    counts: Object.fromEntries(data.skus.map(s => [s.id, { p: s.cajas_puestas, f: s.cajas_faltaron, i: s.inventario ?? null }])),
    notBought: new Set(data.skus.filter(s => s.no_se_compra).map(s => s.id)),
    agotado: new Set(data.skus.filter(s => s.agotado).map(s => s.id)),
    encargadoNombre: data.encargado_nombre || '',
    encargadoApellido: data.encargado_apellido || '',
    pairs: data.pairs,
    dirty: false,
  };
}

// The section's report, loading it if needed (shared by the camera that opens on entering a section).
function ensureSkuReport(segment) {
  if (skuReport.bySegment[segment]) return Promise.resolve(skuReport.bySegment[segment]);
  if (!visitState.visitId) {
    return Promise.reject(new Error('la visita aún no se ha subido. Espere a tener señal.'));
  }
  skuReport.loading = skuReport.loading || {};
  if (!skuReport.loading[segment]) {
    skuReport.loading[segment] = loadSkuReport(segment)
      .then(report => { skuReport.bySegment[segment] = report; return report; })
      .finally(() => { delete skuReport.loading[segment]; });
  }
  return skuReport.loading[segment];
}

function isNotBought(report, skuId) {
  return report.notBought.has(skuId);
}

// Agotado: the store carries it but has no inventory, so it can't be in a photo.
// 0 cajas puestas and at least 1 caja para ordenar.
function isAgotado(report, skuId) {
  return !!report.agotado?.has(skuId);
}

// "No está en la foto": why a SKU has no góndola — 'no_se_compra', 'agotado' or null.
function sinFotoMotivo(report, skuId) {
  return isNotBought(report, skuId) ? 'no_se_compra' : isAgotado(report, skuId) ? 'agotado' : null;
}

function sinFotoMap(report) {
  return new Map(report.skus.map(s => [s.id, sinFotoMotivo(report, s.id)]).filter(([, m]) => m));
}

const SIN_FOTO_LABELS = { no_se_compra: '🚫 No se compra', agotado: '📦 Agotado' };

// The "No está en la foto" button; when open (whyOpen) it shows the two reasons underneath.
// onChoose(motivo) is the name of a global function taking (skuId, motivo); onToggle(skuId) opens/closes it.
function sinFotoControl(skuId, motivo, whyOpen, onChoose, onToggle) {
  const btn = `<button type="button" class="skr-nsc ${motivo ? 'is-on' : ''} ${motivo === 'agotado' ? 'is-agotado' : ''}"
    aria-expanded="${whyOpen}" onclick="${onToggle}(${skuId})">${motivo ? SIN_FOTO_LABELS[motivo] : 'No está en la foto'}</button>`;
  if (!whyOpen) return { btn, panel: '' };
  const opt = (m, text, sub) => `<button type="button" class="skr-why-opt ${motivo === m ? 'is-on' : ''}"
    aria-pressed="${motivo === m}" onclick="${onChoose}(${skuId}, ${m ? `'${m}'` : 'null'})"><b>${text}</b>${sub ? `<span>${sub}</span>` : ''}</button>`;
  return {
    btn,
    panel: `<div class="skr-why" role="group" aria-label="¿Por qué no está en la foto?">
      <div class="skr-why-q">¿Por qué no está en la foto?</div>
      ${opt('no_se_compra', '🚫 No se compra', 'La tienda no lo trae')}
      ${opt('agotado', '📦 Agotado', 'La tienda lo trae, pero no hay inventario')}
      ${motivo ? opt(null, 'Quitar marca', 'Sí va en una foto') : ''}
    </div>`,
  };
}

// Photo gate: before any counting, every SKU needs a foto antes (a góndola) or a
// "No está en la foto" mark (No se compra or Agotado).
function unclassifiedSkus(report) {
  return report.skus.filter(s => !sinFotoMotivo(report, s.id) && !pairOfSku(report, s.id));
}

function isSkuRegistered(c) {
  return c.p !== null && c.f !== null;
}

// Before/after photo pairs ("góndolas"): foto antes picks the SKUs, foto después covers the same ones.
function pairOfSku(report, skuId) {
  return report.pairs.find(p => p.sku_ids.includes(skuId)) || null;
}

// What a SKU still needs before its section can be completed.
function skuMissingSteps(report, skuId) {
  if (isNotBought(report, skuId)) return [];
  if (isAgotado(report, skuId)) {
    const c = report.counts[skuId];
    return isSkuRegistered(c) && c.f >= 1 ? [] : ['para ordenar'];
  }
  const missing = [];
  const pair = pairOfSku(report, skuId);
  if (!isSkuRegistered(report.counts[skuId])) missing.push('conteo');
  if (!pair) missing.push('foto antes');
  if (!pair?.despues) missing.push('foto después');
  return missing;
}

function isSkuComplete(report, skuId) {
  return skuMissingSteps(report, skuId).length === 0;
}

function skuReportItems(report) {
  return report.skus.map(sku => {
    const c = report.counts[sku.id];
    if (isNotBought(report, sku.id)) return { sku_id: sku.id, cajas_puestas: null, cajas_faltaron: null };
    if (isAgotado(report, sku.id)) {  // nothing could go on the shelf
      return { sku_id: sku.id, cajas_puestas: c.f === null ? null : 0, cajas_faltaron: c.f };
    }
    return { sku_id: sku.id, cajas_puestas: c.p, cajas_faltaron: c.f, inventario: c.i ?? null };
  });
}

// Counts go to the phone's outbox (sent in order, when there's signal). A newer save of the
// same section replaces one that hasn't been sent yet.
async function saveDirtySkuReports() {
  if (visitState.readOnly && getUserRole() !== 'admin') return;
  for (const [segment, report] of Object.entries(skuReport.bySegment)) {
    if (!report.dirty) continue;
    report.dirty = false;
    try {
      await visitOp({
        kind: 'counts', label: `Cajas · ${SECTION_LABELS[segment]}`, method: 'PUT', path: '/sku-report',
        json: { segment, items: skuReportItems(report) }, coalesce: `counts:${segment}`,
      });
    } catch (err) {
      report.dirty = true;
      throw err;
    }
  }
  saveVisitProgress();
  setSaveWarning(false);
}

// Saves run one after another so a debounced save never races an explicit one.
function saveSkuReports() {
  clearTimeout(skuReportSaveTimer);
  skuReportSaving = skuReportSaving.catch(() => {}).then(saveDirtySkuReports);
  return skuReportSaving;
}

function scheduleSkuReportSave(delay) {
  clearTimeout(skuReportSaveTimer);
  skuReportSaveTimer = setTimeout(() => {
    saveSkuReports().catch(err => {
      console.error('Error saving SKU report:', err);
      setSaveWarning(err);
      // No connection or a server hiccup: keep the entries on the phone and retry.
      // A rejected request (4xx) won't succeed by retrying, so wait for the next change.
      if (!err.status || err.status >= 500) scheduleSkuReportSave(err.status ? 15000 : 5000);
    });
  }, delay);
}

function markSkuReportDirty() {
  currentSkuReport().dirty = true;
  scheduleSkuReportSave(1200);
}

// err: false hides the banner; an Error shows why saving failed.
function setSaveWarning(err) {
  let el = document.getElementById('skr-save-warning');
  if (!el && !err) return;
  if (!el) {
    el = document.createElement('div');
    el.id = 'skr-save-warning';
    el.className = 'skr-save-warning';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  if (err) {
    el.textContent = !err.status
      ? 'Sin conexión — sus conteos están en el teléfono y se guardarán al reconectar. Reintentando…'
      : `No se pudo guardar: ${err.message}`;
  }
  el.hidden = !err;
}

async function completarSeccion(btn) {
  const report = currentSkuReport();
  if (!report) return;
  const encProblem = encargadoProblem(report);
  if (encProblem) {
    const input = document.getElementById(validNamePart(report.encargadoNombre) ? 'encargado-apellido' : 'encargado-nombre');
    toast(encProblem, 4000);
    updateEncargadoState(report, true);
    input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    input.focus();
    return;
  }
  const pendingSkus = report.skus.filter(s => !isSkuComplete(report, s.id));
  const pending = pendingSkus.length;
  if (pending > 0) {
    const need = step => pendingSkus.filter(s => skuMissingSteps(report, s.id).includes(step)).length;
    const parts = [
      need('conteo') && `${need('conteo')} sin conteo`,
      need('foto antes') && `${need('foto antes')} sin góndola (foto antes)`,
      need('para ordenar') && `${need('para ordenar')} agotado${need('para ordenar') === 1 ? '' : 's'} sin cajas para ordenar (mínimo 1)`,
      report.pairs.some(p => !p.despues) &&
        `góndola ${report.pairs.filter(p => !p.despues).map(p => p.number).join(', ')} sin foto después`,
    ].filter(Boolean).join(', ');
    toast(`Faltan ${pending} SKU${pending === 1 ? '' : 's'} por completar: ${parts}.`, 4500);
    setSkuFilter('pending');
    document.getElementById('skr-list').scrollIntoView({ behavior: 'smooth' });
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  try {
    report.dirty = true;
    await saveSkuReports();
    await saveEncargado();
    toast(`${SEGMENT_LABELS_NEW[workflowState.currentSegment]} completado ✓`);
    workflowState.currentSegment = null;
    showStep(2);
  } catch (err) {
    setSaveWarning(err);
    toast(err.status ? `No se pudo guardar: ${err.message}` : 'No se pudo guardar. Revise su conexión e intente de nuevo.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Completar sección';
  }
}

function renderSkuReportHeader() {
  const date = new Date().toLocaleDateString('es-PR', { weekday: 'short', day: 'numeric', month: 'short' });
  document.getElementById('skr-eyebrow').textContent = `Visita · ${date}`;
  document.getElementById('skr-store').textContent = visitState.storeName || '';
  document.getElementById('skr-sub').textContent = SEGMENT_LABELS_NEW[workflowState.currentSegment] || '';
}

function skuCode(sku) {
  return sku.barcode || String(sku.id);
}

function skuMatchesQuery(sku, query) {
  if (!query) return true;
  return sku.name.toLowerCase().includes(query) || skuCode(sku).toLowerCase().includes(query);
}

function renderSkuReport() {
  const report = currentSkuReport();
  if (!report) return;

  let totP = 0, totF = 0, nMissing = 0, nTouched = 0;
  report.skus.forEach(sku => {
    const c = report.counts[sku.id];
    if (!isSkuRegistered(c)) return;
    totP += c.p;
    totF += c.f;
    if (c.f > 0) nMissing++;
    nTouched++;
  });
  const nComplete = report.skus.filter(s => isSkuComplete(report, s.id)).length;
  const nPending = report.skus.length - nComplete;

  document.getElementById('skr-n-all').textContent = report.skus.length;
  document.getElementById('skr-n-missing').textContent = nMissing;
  document.getElementById('skr-n-pending').textContent = nPending;
  document.getElementById('skr-chip-pending').hidden = nPending === 0 && skuReport.filter !== 'pending';
  document.getElementById('skr-touched').textContent = `${nComplete} de ${report.skus.length} SKUs completos`;
  document.getElementById('btn-completar-seccion').classList.toggle('is-ready', nPending === 0);
  document.getElementById('skr-foot-p').textContent = `${totP} puestas`;
  document.getElementById('skr-foot-f').textContent = `${totF} para ordenar`;
  document.getElementById('skr-chip-all').setAttribute('aria-pressed', String(skuReport.filter === 'all'));
  document.getElementById('skr-chip-missing').setAttribute('aria-pressed', String(skuReport.filter === 'missing'));
  document.getElementById('skr-chip-pending').setAttribute('aria-pressed', String(skuReport.filter === 'pending'));
  setSegmentTabStatus(workflowState.currentSegment, nComplete);

  const query = skuReport.query.trim().toLowerCase();
  // The filtered list is fixed when the filter is chosen, so a card stays put while it's
  // being edited (e.g. tapping + on an unregistered SKU doesn't make it vanish mid-tap).
  const visible = report.skus.filter(sku =>
    (skuReport.filter === 'all' || skuReport.filterIds?.has(sku.id)) && skuMatchesQuery(sku, query));

  const listEl = document.getElementById('skr-list');
  const focusKey = document.activeElement?.dataset?.focusKey;

  // Gate: until every SKU has a foto antes or "No se compra", show only the photo step.
  const pendingPhoto = unclassifiedSkus(report);
  skuReport.gated = pendingPhoto.length > 0;
  renderEncargadoField(report);
  renderPhotoPairs(report);
  document.querySelector('.skr').classList.toggle('is-gated', skuReport.gated);
  renderPhotoGate(report, pendingPhoto);
  if (skuReport.gated) {
    listEl.innerHTML = '';
    renderWizardNav();
    return;
  }

  const visibleIds = new Set(visible.map(s => s.id));
  if (report.skus.length === 0) {
    listEl.innerHTML = `<p class="skr-empty">Esta tienda no tiene SKUs aprobados en ${escapeHtml(SEGMENT_LABELS_NEW[workflowState.currentSegment])}. Apruébelos en la pestaña SKUs.</p>`;
  } else if (visible.length === 0) {
    const emptyMsg = query ? 'Ningún SKU coincide con la búsqueda.'
      : skuReport.filter === 'pending' ? 'Todos los SKUs están completos.'
      : 'Ningún SKU tiene cajas para ordenar.';
    listEl.innerHTML = `<p class="skr-empty">${emptyMsg}</p>`;
  } else {
    const notBought = visible.filter(s => isNotBought(report, s.id));
    const agotados = visible.filter(s => isAgotado(report, s.id));
    listEl.innerHTML = report.pairs.map(pair => renderGondola(pair, report, visibleIds)).join('') +
      (agotados.length ? `
        <section class="gnd gnd-agotado" aria-label="Agotados">
          <div class="gnd-head"><div><div class="gnd-title">📦 Agotados</div>
            <div class="gnd-sub">Sin inventario en la tienda: indique las cajas para ordenar (mínimo 1)</div></div></div>
          <div class="gnd-skus">${agotados.map(sku => renderSkuCard(sku, report)).join('')}</div>
        </section>` : '') +
      (notBought.length ? `
        <section class="gnd gnd-nsc" aria-label="No se compra">
          <div class="gnd-head"><div><div class="gnd-title">No se compra</div>
            <div class="gnd-sub">Aprobados, pero la tienda no los compra</div></div></div>
          <div class="gnd-skus">${notBought.map(sku => renderSkuCard(sku, report)).join('')}</div>
        </section>` : '');
  }

  if (focusKey) listEl.querySelector(`[data-focus-key="${focusKey}"]`)?.focus();
  renderWizardNav();
}

function renderPhotoGate(report, pendingPhoto) {
  const el = document.getElementById('skr-gate');
  if (!pendingPhoto.length) { el.innerHTML = ''; return; }
  const total = report.skus.length;
  const done = total - pendingPhoto.length;
  const nsc = report.skus.filter(s => isNotBought(report, s.id)).length;
  const ago = report.skus.filter(s => isAgotado(report, s.id)).length;
  const marked = report.skus.filter(s => sinFotoMotivo(report, s.id));
  const row = sku => {
    const ctl = sinFotoControl(sku.id, sinFotoMotivo(report, sku.id), skuReport.whyFor === sku.id, 'setSinFoto', 'toggleGateWhy');
    return `<li class="skr-left-item ${ctl.panel ? 'is-open' : ''}">
      <div class="skr-left-row"><span class="skr-check-name">${escapeHtml(sku.name)}</span>${ctl.btn}</div>${ctl.panel}</li>`;
  };
  el.innerHTML = `
    <section class="skr-gate-card" aria-labelledby="skr-gate-title">
      <div class="skr-gate-step">Fotos antes</div>
      <h3 id="skr-gate-title">Fotografíe cada góndola antes de trabajar</h3>
      <p>Tome una foto y marque los SKUs que aparecen en ella. Si un SKU no aparece en ninguna foto, toque
        <b>No está en la foto</b> y escoja <b>No se compra</b> o <b>Agotado</b>. No hace falta tomar otra foto.</p>
      <div class="skr-gate-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}"
        aria-label="SKUs listos"><span style="width:${total ? (done / total) * 100 : 0}%"></span></div>
      <div class="skr-gate-count"><b>${done} de ${total}</b> SKUs listos${nsc ? ` · ${nsc} no se compra${nsc === 1 ? '' : 'n'}` : ''}${ago ? ` · ${ago} agotado${ago === 1 ? '' : 's'}` : ''}</div>
      <button type="button" class="skr-save is-ready skr-gate-cta" onclick="startPhotoPair()">${SKR_ICON_CAMERA} Tomar foto antes</button>
      <div class="skr-gate-left"><b>Faltan ${pendingPhoto.length}</b> · si alguno no está en la foto, márquelo aquí:</div>
      <ul class="skr-left-list">${pendingPhoto.map(row).join('')}</ul>
      ${marked.length ? `<div class="skr-gate-left">Marcados sin foto:</div><ul class="skr-left-list">${marked.map(row).join('')}</ul>` : ''}
    </section>
    ${report.pairs.length ? `<ul class="skr-gate-list">${report.pairs.map(pair => `
      <li class="skr-gate-item">
        <div class="skr-gate-sku"><span class="skr-check-name">Góndola ${pair.number}</span>
          <span class="skr-check-code">${pair.sku_ids.length} SKU${pair.sku_ids.length === 1 ? '' : 's'}</span></div>
        <div class="skr-gate-actions">
          <button type="button" class="skr-btn-ghost" onclick="editPairSkus('${pair.group_id}')">Cambiar SKUs</button>
          <button type="button" class="skr-btn-ghost is-danger" onclick="deletePhotoPair('${pair.group_id}')">Eliminar</button>
        </div>
      </li>`).join('')}</ul>` : ''}`;
}

// A góndola: its before/after photos and the box counts of the SKUs it covers, all in one place.
function renderGondola(pair, report, visibleIds) {
  const skus = pair.sku_ids.map(id => report.skus.find(s => s.id === id)).filter(Boolean);
  const shown = skus.filter(s => visibleIds.has(s.id));
  if (!shown.length) return '';
  const counted = skus.filter(s => isSkuRegistered(report.counts[s.id])).length;
  const allCounted = counted === skus.length;
  const done = allCounted && pair.despues;
  const thumb = (photo, label) => photo
    ? `<button type="button" class="gnd-photo" onclick="openPhotoViewer('${escapeHtml(photo.url)}', '${label} · Góndola ${pair.number}')"><img src="${escapeHtml(photo.url)}" alt="${label}"><span>${label}</span></button>`
    : `<div class="gnd-photo is-empty"><span>${label}</span></div>`;
  const status = done ? '✓ Completa'
    : !allCounted ? `Cajas: ${counted} de ${skus.length}`
    : 'Falta foto después';
  const options = pair.despues
    ? `<button class="skr-btn-ghost" onclick="takeFotoDespues('${pair.group_id}')">Repetir foto después</button>
       <button class="skr-btn-ghost" onclick="deleteFotoDespues('${pair.group_id}')">Eliminar foto después</button>
       <p class="skr-pair-hint">Para cambiar los SKUs, primero elimine la foto después.</p>`
    : `<button class="skr-btn-ghost" onclick="editPairSkus('${pair.group_id}')">Cambiar SKUs</button>
       <button class="skr-btn-ghost" onclick="retakeFotoAntes('${pair.group_id}')">Repetir foto antes</button>`;
  return `
    <section class="gnd ${done ? 'is-done' : ''}" id="pair-${pair.group_id}" aria-label="Góndola ${pair.number}">
      <div class="gnd-head">
        <div>
          <div class="gnd-title">Góndola ${pair.number}</div>
          <div class="gnd-sub">${skus.length} SKU${skus.length === 1 ? '' : 's'} · <span class="gnd-status">${status}</span></div>
        </div>
        <div class="gnd-photos">${thumb(pair.antes, 'Antes')}${thumb(pair.despues, 'Después')}</div>
      </div>
      <div class="gnd-skus">${shown.map(sku => renderSkuCard(sku, report)).join('')}</div>
      <div class="gnd-foot">
        ${pair.despues ? '' : `
          <button type="button" class="skr-save is-ready gnd-despues" ${allCounted ? '' : 'disabled'} onclick="takeFotoDespues('${pair.group_id}')">
            ${SKR_ICON_CAMERA} Tomar foto después</button>
          ${allCounted ? '' : `<p class="skr-pair-hint">Para tomar la foto después, registre cajas puestas o para ordenar de cada SKU de esta góndola (faltan ${skus.length - counted}).</p>`}`}
        <details class="gnd-more">
          <summary>Más opciones</summary>
          <div class="gnd-more-actions">
            ${options}
            <button class="skr-btn-ghost is-danger" onclick="deletePhotoPair('${pair.group_id}')">Eliminar góndola</button>
          </div>
        </details>
      </div>
    </section>`;
}

// "¿Quién es el encargado del área?" — first and last name, one per section, required to complete it.
let encargadoTimer = null;
const NAME_PART_RE = /^[A-Za-zÀ-ÖØ-öø-ÿÑñ][A-Za-zÀ-ÖØ-öø-ÿÑñ'’ .-]*$/;

function validNamePart(value) {
  const v = (value || '').trim();
  return NAME_PART_RE.test(v) && [...v].filter(ch => /\p{L}/u.test(ch)).length >= 2;
}

function encargadoProblem(report) {
  const n = report.encargadoNombre, a = report.encargadoApellido;
  if (!(n || '').trim() && !(a || '').trim()) return 'Escriba el nombre y el apellido del encargado del área.';
  if (!validNamePart(n)) return 'Escriba el nombre del encargado (al menos 2 letras, sin números).';
  if (!validNamePart(a)) return 'Escriba el apellido del encargado (al menos 2 letras, sin números).';
  return null;
}

function renderEncargadoField(report) {
  const box = document.getElementById('skr-encargado');
  box.hidden = skuReport.gated || !report.skus.length;
  for (const [id, key] of [['encargado-nombre', 'encargadoNombre'], ['encargado-apellido', 'encargadoApellido']]) {
    const input = document.getElementById(id);
    if (document.activeElement !== input) input.value = report[key] || '';
    input.disabled = !!visitState.readOnly;
  }
  updateEncargadoState(report, false);
}

function updateEncargadoState(report, showErrors) {
  const box = document.getElementById('skr-encargado');
  const problem = encargadoProblem(report);
  box.classList.toggle('is-done', !problem);
  if (!problem) box.classList.remove('is-missing');
  if (showErrors && problem) box.classList.add('is-missing');
  document.getElementById('encargado-hint').textContent = problem && box.classList.contains('is-missing')
    ? problem : problem ? 'Nombre y apellido requeridos para completar la sección.' : '✓ Encargado registrado';
  document.getElementById('encargado-nombre').setAttribute('aria-invalid', String(box.classList.contains('is-missing') && !validNamePart(report.encargadoNombre)));
  document.getElementById('encargado-apellido').setAttribute('aria-invalid', String(box.classList.contains('is-missing') && !validNamePart(report.encargadoApellido)));
}

function onEncargadoInput(part, value) {
  const report = currentSkuReport();
  if (!report) return;
  report[part === 'nombre' ? 'encargadoNombre' : 'encargadoApellido'] = value;
  report.encargadoDirty = true;
  updateEncargadoState(report, false);
  clearTimeout(encargadoTimer);
  encargadoTimer = setTimeout(() => saveEncargado().catch(() => {}), 800);
}

async function saveEncargado() {
  clearTimeout(encargadoTimer);
  const report = currentSkuReport();
  const segment = workflowState.currentSegment;
  if (!report || !report.encargadoDirty || visitState.readOnly) return;
  report.encargadoDirty = false;
  try {
    await visitOp({
      kind: 'encargado', label: `Encargado · ${SECTION_LABELS[segment]}`, method: 'PUT', path: '/sku-report/encargado',
      json: { segment, nombre: report.encargadoNombre, apellido: report.encargadoApellido }, coalesce: `enc:${segment}`,
    });
    saveVisitProgress();
  } catch (err) {
    report.encargadoDirty = true;
    setSaveWarning(err);
    throw err;
  }
}

function renderSkuCard(sku, report) {
  const c = report.counts[sku.id];
  const name = escapeHtml(sku.name);
  const pack = escapeHtml([sku.brand, sku.category].filter(Boolean).join(' · '));
  if (isNotBought(report, sku.id)) {
    return `
    <section class="skr-card is-not-bought" aria-label="${name}: no se compra">
      <div class="skr-card-top">
        <div class="skr-card-id">
          <div class="skr-code">SKU ${escapeHtml(skuCode(sku))}</div>
          <div class="skr-name">${name}</div>
          <div class="skr-pending-label">Aprobado, pero la tienda no lo compra</div>
        </div>
        <button type="button" class="skr-zero" onclick="setSinFoto(${sku.id}, null)">Deshacer</button>
      </div>
    </section>`;
  }
  if (isAgotado(report, sku.id)) {
    const f = isSkuRegistered(c) ? c.f : null;
    const ok = f !== null && f >= 1;
    return `
    <section class="skr-card is-agotado ${ok ? 'is-missing is-registered' : 'is-pending'}" aria-label="${name}: agotado">
      <div class="skr-card-top">
        <div class="skr-card-id">
          <div class="skr-code">SKU ${escapeHtml(skuCode(sku))}</div>
          <div class="skr-name">${name}</div>
          <div class="skr-pending-label">📦 Agotado · 0 cajas puestas</div>
        </div>
        <button type="button" class="skr-zero" onclick="setSinFoto(${sku.id}, null)" aria-label="Quitar marca Agotado de ${name}">Quitar Agotado</button>
      </div>
      <div class="skr-steppers skr-steppers-one">
        <div class="skr-stepper skr-stepper-f">
          <label class="skr-stepper-label" for="skr-in-${sku.id}-f">Cajas para ordenar (mínimo 1)</label>
          <div class="skr-stepper-row">
            <button class="skr-dec" data-focus-key="${sku.id}-f-dec" aria-label="Restar caja para ordenar" ${!f ? 'disabled' : ''} onclick="bumpSkuCount(${sku.id}, 'f', -1)">${SKR_ICON_MINUS}</button>
            <input class="skr-val" id="skr-in-${sku.id}-f" data-focus-key="${sku.id}-f-val" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4"
              value="${f ?? ''}" placeholder="0" onfocus="this.select()" onchange="setSkuCount(${sku.id}, 'f', this)">
            <button class="skr-inc" data-focus-key="${sku.id}-f-inc" aria-label="Sumar caja para ordenar" onclick="bumpSkuCount(${sku.id}, 'f', 1)">${SKR_ICON_PLUS}</button>
          </div>
          ${ok ? '' : '<p class="skr-agotado-hint">Indique cuántas cajas hay que ordenar.</p>'}
        </div>
      </div>
    </section>`;
  }
  const registered = isSkuRegistered(c);
  const missing = registered && c.f > 0;

  // Unregistered SKUs show a grey 0 placeholder; tapping +/− or typing registers both counts.
  const stepper = (key, label, decLabel, incLabel) => `
    <div class="skr-stepper skr-stepper-${key}">
      <label class="skr-stepper-label" for="skr-in-${sku.id}-${key}">${label}</label>
      <div class="skr-stepper-row">
        <button class="skr-dec" data-focus-key="${sku.id}-${key}-dec" aria-label="${decLabel}" ${!c[key] ? 'disabled' : ''} onclick="bumpSkuCount(${sku.id}, '${key}', -1)">${SKR_ICON_MINUS}</button>
        <input class="skr-val" id="skr-in-${sku.id}-${key}" data-focus-key="${sku.id}-${key}-val" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4"
          value="${registered ? c[key] : ''}" placeholder="0" onfocus="this.select()" onchange="setSkuCount(${sku.id}, '${key}', this)">
        <button class="skr-inc" data-focus-key="${sku.id}-${key}-inc" aria-label="${incLabel}" onclick="bumpSkuCount(${sku.id}, '${key}', 1)">${SKR_ICON_PLUS}</button>
      </div>
    </div>`;

  const status = registered
    ? (missing ? '<div class="skr-badge">Para ordenar</div>' : '<div class="skr-badge skr-badge-ok">✓ Registrado</div>')
    : `<button class="skr-zero" data-focus-key="${sku.id}-zero" onclick="registerSkuZero(${sku.id})" aria-label="Registrar ${name} sin trabajo: 0 puestas y 0 para ordenar">✓ 0 / 0</button>`;

  return `
    <section class="skr-card ${missing ? 'is-missing' : ''} ${registered ? 'is-registered' : 'is-pending'}" aria-label="${name}">
      <div class="skr-card-top">
        <div class="skr-card-id">
          <div class="skr-code">SKU ${escapeHtml(skuCode(sku))}</div>
          <div class="skr-name">${name}</div>

        </div>
        ${status}
      </div>
      <div class="skr-steppers">
        ${stepper('p', 'Cajas puestas', 'Restar caja puesta', 'Sumar caja puesta')}
        ${stepper('f', 'Cajas para ordenar', 'Restar caja para ordenar', 'Sumar caja para ordenar')}
        <div class="skr-stepper skr-stepper-i">
          <label class="skr-stepper-label" for="skr-in-${sku.id}-i">Inventario</label>
          <div class="skr-stepper-row">
            <button class="skr-dec" data-focus-key="${sku.id}-i-dec" aria-label="Restar caja de inventario" ${!c.i ? 'disabled' : ''} onclick="bumpInventario(${sku.id}, -1)">${SKR_ICON_MINUS}</button>
            <input class="skr-val" id="skr-in-${sku.id}-i" data-focus-key="${sku.id}-i-val" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4"
              value="${c.i ?? ''}" placeholder="—" onfocus="this.select()" onchange="setInventario(${sku.id}, this)">
            <button class="skr-inc" data-focus-key="${sku.id}-i-inc" aria-label="Sumar caja de inventario" onclick="bumpInventario(${sku.id}, 1)">${SKR_ICON_PLUS}</button>
          </div>
        </div>
      </div>
    </section>`;
}

function registerSkuCounts(counts) {
  if (counts.p === null) counts.p = 0;
  if (counts.f === null) counts.f = 0;
}

function bumpSkuCount(skuId, key, delta) {
  const counts = currentSkuReport().counts[skuId];
  registerSkuCounts(counts);
  counts[key] = Math.max(0, counts[key] + delta);
  markSkuReportDirty();
  renderSkuReport();
}

// Inventory is optional: empty means "not counted"; it never registers the box counts.
function bumpInventario(skuId, delta) {
  const counts = currentSkuReport().counts[skuId];
  counts.i = Math.max(0, (counts.i ?? 0) + delta);
  markSkuReportDirty();
  renderSkuReport();
}

function setInventario(skuId, input) {
  const counts = currentSkuReport().counts[skuId];
  const raw = input.value.trim();
  if (raw !== '' && !/^\d+$/.test(raw)) {
    toast('Ingrese un número entero (0 o más), o déjelo vacío si no contó inventario');
    renderSkuReport();
    return;
  }
  counts.i = raw === '' ? null : parseInt(raw, 10);
  markSkuReportDirty();
  renderSkuReport();
}

function registerSkuZero(skuId) {
  registerSkuCounts(currentSkuReport().counts[skuId]);
  markSkuReportDirty();
  renderSkuReport();
}

function setSkuCount(skuId, key, input) {
  const counts = currentSkuReport().counts[skuId];
  const raw = input.value.trim();
  if (raw === '' && !isSkuRegistered(counts)) return;
  if (!/^\d+$/.test(raw)) {
    toast('Ingrese un número entero (0 o más)');
    renderSkuReport();
    return;
  }
  registerSkuCounts(counts);
  counts[key] = parseInt(raw, 10);
  markSkuReportDirty();
  renderSkuReport();
}

function skuPassesFilter(filter, c) {
  return filter === 'all' ||
    (filter === 'missing' && isSkuRegistered(c) && c.f > 0) ||
    (filter === 'pending' && !isSkuComplete(currentSkuReport(), c.skuId));
}

function setSkuFilter(filter) {
  const report = currentSkuReport();
  skuReport.filter = filter;
  skuReport.filterIds = report && filter !== 'all'
    ? new Set(report.skus.filter(s => skuPassesFilter(filter, { ...report.counts[s.id], skuId: s.id })).map(s => s.id))
    : null;
  renderSkuReport();
}

function toggleSkuSearch() {
  const box = document.getElementById('skr-search');
  box.hidden = !box.hidden;
  if (box.hidden) {
    skuReport.query = '';
    document.getElementById('skr-search-input').value = '';
    renderSkuReport();
  } else {
    document.getElementById('skr-search-input').focus();
  }
}

function onSkuSearch(value) {
  skuReport.query = value;
  renderSkuReport();
}

// ── Before/after photo pairs ("góndolas") ───────────────────────────────

// Camera only: a photo whose file is older than this came from the photo library.
const MAX_PHOTO_AGE_MS = 2 * 60 * 1000;

function pickCameraPhoto(onPhoto) {
  const input = document.getElementById('camera-sku-photo');
  input.value = '';
  input.onchange = () => {
    const file = input.files[0];
    if (!file) return;
    if (file.lastModified && Date.now() - file.lastModified > MAX_PHOTO_AGE_MS) {
      toast('Use la cámara para tomar una foto nueva. No se permiten fotos de la galería.', 4500);
      return;
    }
    onPhoto(file);
  };
  input.click();
}

// Fields sent with a góndola photo; taken_at is the phone's time (the photo may upload later).
function pairPhotoFields(file, takenAt) {
  return {
    file_modified_at: String(file.lastModified || ''), taken_at: takenAt,
    latitude: visitState.gps.lat || '', longitude: visitState.gps.lng || '', gps_accuracy: visitState.gps.accuracy || '',
  };
}

// A góndola photo as the phone shows it until (and after) it's uploaded.
function localPhoto(file, takenAt, blobId) {
  return { id: null, url: URL.createObjectURL(file), captured_at: takenAt, blobId };
}

function updatePairTiming(pair) {
  if (!pair.despues) { pair.minutes_between = null; pair.flags = []; return; }
  const secs = (new Date(pair.despues.captured_at) - new Date(pair.antes.captured_at)) / 1000;
  pair.minutes_between = Math.round(secs / 6) / 10;
  pair.flags = secs < 60 ? ['despues_rapida'] : [];
}

// Queues a góndola photo (with the file) and returns the op's photo blob id.
async function queuePairPhoto(kind, groupId, file, takenAt, extra = {}) {
  const op = await visitOp({
    kind: 'pair-photo', label: kind === 'new' ? 'Foto antes' : kind === 'antes' ? 'Foto antes (repetida)' : 'Foto después',
    method: 'POST', path: kind === 'new' ? '/photo-pairs' : `/photo-pairs/${groupId}/${kind}`, blob: file,
    form: { ...pairPhotoFields(file, takenAt), ...extra },
  });
  return op.blobId;
}

// When a photo reaches the server, the phone's copy switches to the server's.
Outbox.onSynced((op, result) => {
  if (op.kind === 'pair-photo' && result?.group_id) {
    for (const report of Object.values(op.visitKey === visitState.visitKey ? skuReport.bySegment : {})) {
      const pair = report.pairs.find(p => p.group_id === result.group_id);
      if (!pair) continue;
      for (const kind of ['antes', 'despues']) {
        if (pair[kind] && result[kind] && pair[kind].blobId === op.blobId) {
          // keep showing the phone's copy now; after a reload the server's copy is used
          pair[kind] = { ...result[kind], url: pair[kind].url, serverUrl: result[kind].url, blobId: null };
        }
      }
      saveVisitProgress();
    }
  }
  if (op.kind === 'arrival' && result?.file_path && op.visitKey === visitState.visitKey) {
    visitState.photos.arrival = result.file_path;
    saveVisitProgress();
  }
  if (op.kind === 'complete') {
    refreshPendientesBadge();
    if (result?.communication_status === 'pending' && !visitState.visitKey && visitState.step === 0
        && document.getElementById('page-visit')?.classList.contains('active')) {
      loadVisitPage();
    }
  }
});

function upsertPair(report, pair) {
  const i = report.pairs.findIndex(p => p.group_id === pair.group_id);
  if (i >= 0) report.pairs[i] = pair; else report.pairs.push(pair);
}

function renderPhotoPairs() {
  // Góndolas are rendered as containers in the SKU list (renderGondola); nothing on the side.
  document.getElementById('skr-pairs').innerHTML = '';
}

// Full-screen photo viewer with a close button (opening the image as its own page
// leaves an installed app with no way back).
function openPhotoViewer(url, caption = '') {
  let el = document.getElementById('photo-viewer');
  if (!el) {
    el = document.createElement('div');
    el.id = 'photo-viewer';
    el.className = 'photo-viewer';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML = `
      <button type="button" class="photo-viewer-close" aria-label="Cerrar foto" onclick="closePhotoViewer()">✕ Cerrar</button>
      <img alt="">
      <div class="photo-viewer-caption"></div>`;
    el.addEventListener('click', e => { if (e.target === el) closePhotoViewer(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closePhotoViewer(); });
    document.body.appendChild(el);
  }
  el.querySelector('img').src = url;
  el.querySelector('img').alt = caption;
  el.querySelector('.photo-viewer-caption').textContent = caption;
  el.hidden = false;
  el.querySelector('.photo-viewer-close').focus();
}

function closePhotoViewer() {
  const el = document.getElementById('photo-viewer');
  if (el) el.hidden = true;
}

function scrollToPair(groupId) {
  document.getElementById(`pair-${groupId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function startPhotoPair(skuId = null) {
  const segment = workflowState.currentSegment;
  pickCameraPhoto(async file => {
    try {
      await skuReport.pendingSave;  // the previous photo's selections must be saved first
      await ensureSkuReport(segment);
    } catch (err) {
      toast('No se pudieron cargar los SKUs: ' + err.message);
      return;
    }
    if (workflowState.currentSegment !== segment) return;
    openPhotoSheet({
      mode: 'new', file, takenAt: new Date().toISOString(), url: URL.createObjectURL(file), originSkuId: skuId,
      selected: new Set(skuId ? [skuId] : []),
      motivo: sinFotoMap(currentSkuReport()),
    });
  });
}

function queueSinFoto(segment, skuId, motivo) {
  return visitOp({
    kind: 'sin-foto', label: 'No está en la foto', method: 'PUT', path: '/sku-report/sin-foto',
    json: { segment, sku_id: skuId, motivo },
  });
}

// Updates the phone's copy of a "No está en la foto" mark (or its removal).
function applySinFoto(report, skuId, motivo) {
  report.notBought.delete(skuId);
  report.agotado.delete(skuId);
  if (motivo === 'no_se_compra') report.notBought.add(skuId);
  if (motivo === 'agotado') report.agotado.add(skuId);
  report.counts[skuId] = { p: null, f: null, i: null };  // a new or removed mark starts the counts over
}

function toggleGateWhy(skuId) {
  skuReport.whyFor = skuReport.whyFor === skuId ? null : skuId;
  renderSkuReport();
}

async function setSinFoto(skuId, motivo) {
  const report = currentSkuReport();
  const segment = workflowState.currentSegment;
  skuReport.whyFor = null;
  if (sinFotoMotivo(report, skuId) === motivo) { renderSkuReport(); return; }
  if (pairOfSku(report, skuId) && motivo) {
    toast(`Este SKU está en la Góndola ${pairOfSku(report, skuId).number}. Quítelo de la góndola primero.`, 4500);
    renderSkuReport();
    return;
  }
  try {
    await saveSkuReports().catch(() => {});  // pending counts go first, so they can't overwrite the reset
    await queueSinFoto(segment, skuId, motivo);
  } catch (err) {
    toast('Error: ' + err.message, 4500);
    renderSkuReport();
    return;
  }
  applySinFoto(report, skuId, motivo);
  saveVisitProgress();
  if (motivo === 'agotado' && !skuReport.gated) toast('Agotado: indique las cajas para ordenar (mínimo 1).', 3500);
  const wasGated = skuReport.gated;
  renderSkuReport();
  if (wasGated && !skuReport.gated) toast('¡Fotos antes completas! Ahora registre las cajas.', 4000);
}

function editPairSkus(groupId) {
  const pair = currentSkuReport().pairs.find(p => p.group_id === groupId);
  openPhotoSheet({ mode: 'edit', groupId, url: pair.antes.url, selected: new Set(pair.sku_ids) });
}

// A góndola change: saved on the phone right away, sent to the server in order.
async function pairChange(op, apply, okMessage) {
  try {
    await visitOp(op);
  } catch (err) {
    toast('No se pudo guardar en el teléfono: ' + err.message, 4500);
    return false;
  }
  apply(currentSkuReport());
  saveVisitProgress();
  if (okMessage) toast(okMessage);
  renderSkuReport();
  return true;
}

function takeFotoDespues(groupId) {
  const segment = workflowState.currentSegment;
  const report = currentSkuReport();
  const pair = report.pairs.find(p => p.group_id === groupId);
  const missing = pair.sku_ids.filter(id => !isSkuRegistered(report.counts[id]));
  if (missing.length) {
    toast(`Registre las cajas puestas o para ordenar de ${missing.length} SKU(s) de la Góndola ${pair.number} antes de tomar la foto después.`, 4500);
    return;
  }
  pickCameraPhoto(async file => {
    const takenAt = new Date().toISOString();
    try {
      await saveSkuReports();  // the server checks the góndola's counts, so they go first
      const blobId = await queuePairPhoto('despues', groupId, file, takenAt);
      const r = skuReport.bySegment[segment];
      const p = r.pairs.find(x => x.group_id === groupId);
      p.despues = localPhoto(file, takenAt, blobId);
      updatePairTiming(p);
    } catch (err) {
      toast('No se pudo guardar la foto en el teléfono: ' + err.message, 4500);
      return;
    }
    saveVisitProgress();
    toast(`Foto después guardada · Góndola ${pair.number}`);
    if (workflowState.currentSegment === segment) renderSkuReport();
  });
}

function retakeFotoAntes(groupId) {
  const segment = workflowState.currentSegment;
  pickCameraPhoto(async file => {
    const takenAt = new Date().toISOString();
    try {
      const blobId = await queuePairPhoto('antes', groupId, file, takenAt);
      const p = skuReport.bySegment[segment].pairs.find(x => x.group_id === groupId);
      p.antes = localPhoto(file, takenAt, blobId);
    } catch (err) {
      toast('No se pudo guardar la foto en el teléfono: ' + err.message, 4500);
      return;
    }
    saveVisitProgress();
    toast('Foto antes reemplazada');
    if (workflowState.currentSegment === segment) renderSkuReport();
  });
}

function deleteFotoDespues(groupId) {
  if (!confirm('¿Eliminar la foto después? Podrá tomarla de nuevo.')) return;
  pairChange({ kind: 'pair-delete', label: 'Eliminar foto después', method: 'DELETE', path: `/photo-pairs/${groupId}?only=despues` },
    report => { const p = report.pairs.find(x => x.group_id === groupId); p.despues = null; updatePairTiming(p); },
    'Foto después eliminada');
}

async function deletePhotoPair(groupId) {
  const report = currentSkuReport();
  const pair = report.pairs.find(p => p.group_id === groupId);
  if (!confirm(`¿Eliminar la Góndola ${pair.number} y sus fotos? Sus SKUs quedarán sin góndola.`)) return;
  await pairChange({ kind: 'pair-delete', label: `Eliminar Góndola ${pair.number}`, method: 'DELETE', path: `/photo-pairs/${groupId}` },
    r => {
      r.pairs = r.pairs.filter(p => p.group_id !== groupId);
      r.pairs.forEach((p, i) => { p.number = i + 1; });  // renumber like the server does (order taken)
    },
    `Góndola ${pair.number} eliminada`);
}

// The SKU list shown after a foto antes (mode 'new') or to change a góndola's SKUs (mode 'edit').
// In 'new' mode each free SKU can be ticked as "in this photo" or marked "No se compra".
function openPhotoSheet(sheet) {
  const report = currentSkuReport();
  const inOtherPair = id => report.pairs.find(p => p.group_id !== sheet.groupId && p.sku_ids.includes(id));
  const markLocked = id => sheet.mode === 'edit' && sinFotoMotivo(report, id);
  const rank = sku => sheet.selected.has(sku.id) ? 0
    : inOtherPair(sku.id) ? 3
    : (sheet.motivo?.has(sku.id) || markLocked(sku.id)) ? 2 : 1;
  sheet.order = [...report.skus].sort((a, b) => rank(a) - rank(b));
  sheet.inOtherPair = inOtherPair;
  photoSheet = sheet;

  document.getElementById('skr-sheet-title').textContent =
    sheet.mode === 'new' ? 'Foto antes: ¿qué SKUs aparecen?' : 'Cambiar SKUs de la góndola';
  document.querySelector('#skr-photo-sheet .skr-sheet-hint').textContent = sheet.mode === 'new'
    ? 'Marque los productos que se ven en la foto. Si un SKU no aparece en ninguna foto, toque "No está en la foto" y escoja No se compra o Agotado.'
    : 'Marque los productos de esta góndola.';
  document.getElementById('skr-sheet-photo').src = sheet.url;
  renderPhotoSheetList();
  document.getElementById('skr-photo-sheet').hidden = false;
  document.body.classList.add('skr-sheet-open');
}

function renderPhotoSheetList() {
  const sheet = photoSheet;
  const report = currentSkuReport();
  document.getElementById('skr-sheet-list').innerHTML = sheet.order.map(sku => {
    const other = sheet.inOtherPair(sku.id);
    const motivo = sheet.mode === 'new' ? (sheet.motivo.get(sku.id) || null) : sinFotoMotivo(report, sku.id);
    const nsc = !!motivo;
    const locked = other || (nsc && sheet.mode === 'edit');
    const ctl = sheet.mode === 'new' && !other && !sheet.selected.has(sku.id)
      ? sinFotoControl(sku.id, motivo, sheet.whyFor === sku.id, 'choosePhotoSheetMotivo', 'togglePhotoSheetWhy') : null;
    const tag = other ? `<span class="skr-photo-tag has-photo">📷 Góndola ${other.number}</span>`
      : sheet.mode === 'edit' && nsc ? `<span class="skr-photo-tag">${SIN_FOTO_LABELS[motivo]}</span>`
      : ctl ? ctl.btn : '';
    return `
    <li class="${ctl?.panel ? 'is-open' : ''}">
      <div class="skr-check ${locked ? 'is-taken' : ''} ${nsc && !other ? (motivo === 'agotado' ? 'is-nsc is-agotado' : 'is-nsc') : ''}">
        <label class="skr-check-main">
          <input type="checkbox" ${sheet.selected.has(sku.id) ? 'checked' : ''} ${locked || nsc ? 'disabled' : ''}
            onchange="togglePhotoSheetSku(${sku.id}, this.checked)">
          <span class="skr-check-text">
            <span class="skr-check-name">${escapeHtml(sku.name)}</span>
            <span class="skr-check-code">SKU ${escapeHtml(skuCode(sku))}</span>
          </span>
        </label>
        ${tag}
      </div>
      ${ctl?.panel || ''}
    </li>`;
  }).join('');
  updatePhotoSheetConfirm();
}

function togglePhotoSheetSku(skuId, checked) {
  if (checked) photoSheet.selected.add(skuId);
  else photoSheet.selected.delete(skuId);
  if (photoSheet.whyFor === skuId) photoSheet.whyFor = null;
  renderPhotoSheetList();  // a ticked SKU is in the photo: its "No está en la foto" button goes away
}

function togglePhotoSheetWhy(skuId) {
  photoSheet.whyFor = photoSheet.whyFor === skuId ? null : skuId;
  renderPhotoSheetList();
}

// Choices here are saved with the photo (savePhotoSheetChoices).
function choosePhotoSheetMotivo(skuId, motivo) {
  if (motivo) { photoSheet.motivo.set(skuId, motivo); photoSheet.selected.delete(skuId); }
  else photoSheet.motivo.delete(skuId);
  photoSheet.whyFor = null;
  renderPhotoSheetList();
}

function sameMap(a, b) {
  return a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
}

// SKUs still without a góndola or "No se compra" once this sheet's choices are saved.
function photoSheetRemaining() {
  const report = currentSkuReport();
  return report.skus.filter(s => !photoSheet.inOtherPair(s.id) && !photoSheet.selected.has(s.id)
    && !photoSheet.motivo.has(s.id)).length;
}

function updatePhotoSheetConfirm() {
  const btn = document.getElementById('skr-sheet-confirm');
  const progress = document.getElementById('skr-sheet-progress');
  const n = photoSheet.selected.size;
  if (photoSheet.mode === 'edit') {
    btn.textContent = `Guardar (${n} SKU${n === 1 ? '' : 's'})`;
    btn.disabled = n === 0;
    progress.textContent = '';
    return;
  }
  const left = photoSheetRemaining();
  const nscChanged = !sameMap(photoSheet.motivo, sinFotoMap(currentSkuReport()));
  progress.textContent = left
    ? `En esta foto: ${n} · Quedan ${left} SKU${left === 1 ? '' : 's'} para la próxima foto`
    : `En esta foto: ${n} · Todos los SKUs quedan listos`;
  btn.textContent = left ? `Siguiente foto (quedan ${left}) →` : 'Listo · registrar cajas';
  btn.disabled = n === 0 && !nscChanged && left > 0;
}

function sameSet(a, b) {
  return a.size === b.size && [...a].every(x => b.has(x));
}

function closePhotoSheet() {
  if (photoSheet?.mode === 'new') URL.revokeObjectURL(photoSheet.url);
  photoSheet = null;
  document.getElementById('skr-photo-sheet').hidden = true;
  document.body.classList.remove('skr-sheet-open');
}

// Saves the photo's góndola and any "No está en la foto" changes. Returns true on success.
async function savePhotoSheetChoices(sheet, segment) {
  const report = skuReport.bySegment[segment];
  try {
    for (const id of report.skus.map(s => s.id)) {
      const want = sheet.motivo.get(id) || null;
      if (want !== sinFotoMotivo(report, id)) {
        await queueSinFoto(segment, id, want);
        applySinFoto(report, id, want);
      }
    }
    if (sheet.selected.size) {
      const groupId = Outbox.uuid();
      const skuIds = [...sheet.selected].sort((a, b) => a - b);
      const blobId = await queuePairPhoto('new', null, sheet.file, sheet.takenAt,
        { segment, sku_ids: skuIds.join(','), group_id: groupId });
      upsertPair(report, {
        group_id: groupId, number: report.pairs.length + 1, sku_ids: skuIds,
        antes: localPhoto(sheet.file, sheet.takenAt, blobId), despues: null, minutes_between: null, flags: [],
      });
    }
    saveVisitProgress();
    return true;
  } catch (err) {
    toast('No se pudo guardar la foto en el teléfono: ' + err.message, 5000);
    return false;
  } finally {
    if (workflowState.currentSegment === segment) renderSkuReport();
  }
}

async function confirmPhotoSheet() {
  const sheet = photoSheet;
  const btn = document.getElementById('skr-sheet-confirm');

  if (sheet.mode === 'edit') {
    btn.disabled = true;
    btn.textContent = 'Guardando…';
    const ids = [...sheet.selected].sort((a, b) => a - b);
    const ok = await pairChange({ kind: 'pair-skus', label: 'SKUs de la góndola', method: 'PUT',
      path: `/photo-pairs/${sheet.groupId}`, json: { sku_ids: ids } },
      report => { report.pairs.find(p => p.group_id === sheet.groupId).sku_ids = ids; },
      'SKUs de la góndola actualizados');
    if (ok) closePhotoSheet();
    else if (photoSheet === sheet) updatePhotoSheetConfirm();
    return;
  }

  const segment = workflowState.currentSegment;
  const left = photoSheetRemaining();
  const url = sheet.url;
  photoSheet = null;
  document.getElementById('skr-photo-sheet').hidden = true;
  document.body.classList.remove('skr-sheet-open');
  skuReport.pendingSave = savePhotoSheetChoices(sheet, segment).finally(() => URL.revokeObjectURL(url));

  if (left > 0) {
    // Still SKUs to cover: straight back to the camera (it must open within this tap).
    startPhotoPair();
    return;
  }
  if (await skuReport.pendingSave) toast('¡Fotos antes completas! Ahora registre las cajas.', 4000);
}


// ══════════════════════════════════════════════════════════════════════════
// ═══ SELLER COMMUNICATION (after submission) ═════════════════════════════
// ══════════════════════════════════════════════════════════════════════════

let commState = { visitId: null, data: null, evidenceFor: null };

// Links open WhatsApp / SMS with the message typed and no recipient, so the merchandiser
// picks the seller's contact in the app.
function smsLink(text) {
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return `sms:${isIOS ? '&' : '?'}body=${encodeURIComponent(text)}`;
}

// Sending the distributor messages is part of closing a visit: if a submitted visit still
// needs them, the visit page goes straight back to that screen.
async function resumeUnsentCommunication() {
  try {
    // Only the signed-in user's own visits (an admin's list would include everyone's)
    const visits = await apiGet(`/visits/?communication=pending&user_id=${getUserId()}&limit=1`);
    if (!visits.length) return false;
    await openCommunication(visits[0].id);
    toast('Termine de enviar los mensajes para cerrar esta visita.', 4000);
    return true;
  } catch (err) {
    return false;
  }
}

async function openCommunication(visitId) {
  commState = { visitId, data: null, evidenceFor: null };
  await useSubmittedVisit(visitId);
  showStep(6);
  const el = document.getElementById('comm-screen');
  el.innerHTML = '<div class="card"><p class="meta">Cargando mensajes…</p></div>';
  try {
    commState.data = await apiGet(`/visits/${visitId}/communication`);
    renderCommunication();
  } catch (err) {
    el.innerHTML = `<div class="card"><p class="meta">No se pudieron cargar los mensajes: ${escapeHtml(err.message)}</p>
      <button class="btn btn-outline" onclick="loadVisitPage()">Volver</button></div>`;
  }
}

function renderCommunication() {
  const d = commState.data;
  const el = document.getElementById('comm-screen');
  const sellers = d.messages.filter(m => m.seller_id !== null);
  const unassigned = d.messages.filter(m => m.seller_id === null);
  const done = d.status === 'done' || d.status === 'none' || d.status === 'no_aplica';
  const itemsHtml = m => `<ul class="comm-items">${m.items.map(i =>
    `<li><span>${escapeHtml(i.sku_code || '')} – ${escapeHtml(i.sku_name)}</span><b>${i.cajas}</b></li>`).join('')}</ul>`;

  el.innerHTML = `
    <div class="card comm-head">
      <div class="skr-gate-step">${done ? 'Visita finalizada' : 'Último paso · Avisar a distribuidores (requerido)'}</div>
      <h3 style="margin:4px 0;">${escapeHtml(d.store_name || '')}</h3>
      <p class="meta" style="margin:0 0 8px;">Toque WhatsApp o SMS: se abre con el mensaje escrito y usted elige el contacto del vendedor de cada distribuidor. Luego suba una captura de pantalla como evidencia.</p>
      <div class="skr-gate-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${d.required}" aria-valuenow="${d.with_evidence}"
        aria-label="Mensajes con evidencia"><span style="width:${d.required ? (d.with_evidence / d.required) * 100 : 100}%"></span></div>
      <div class="skr-gate-count"><b>${d.with_evidence} de ${d.required}</b> con evidencia</div>
    </div>
    ${sellers.map(m => `
      <section class="card comm-seller ${m.evidence_url ? 'is-done' : ''}">
        <div class="comm-seller-head">
          <div>
            <div class="comm-seller-name">${escapeHtml(m.seller_name)}</div>
            ${m.seller_phone ? `<div class="meta">${escapeHtml(m.seller_phone)}</div>` : '<div class="meta">Distribuidor</div>'}
          </div>
          <span class="comm-badge ${m.evidence_url ? 'is-done' : ''}">${m.evidence_url ? '✓ Evidencia adjunta' : 'Pendiente'}</span>
        </div>
        <div class="comm-summary">${m.items.length} SKU${m.items.length === 1 ? '' : 's'} · <b>${m.total_cajas} cajas para ordenar</b></div>
        <details class="comm-preview"><summary>Ver mensaje</summary><pre>${escapeHtml(m.message_text)}</pre></details>
        <div class="comm-actions">
          <a class="btn comm-wa" href="https://wa.me/?text=${encodeURIComponent(m.message_text)}"
            target="_blank" rel="noopener" onclick="markCommOpened(${m.id}, 'whatsapp')">WhatsApp</a>
          <a class="btn btn-outline" href="${smsLink(m.message_text)}"
            onclick="markCommOpened(${m.id}, 'sms')">SMS</a>
          <button type="button" class="btn btn-outline" onclick="copyCommMessage(${m.id})">Copiar</button>
        </div>
        <div class="comm-evidence">
          ${m.evidence_url
            ? `<button type="button" class="gnd-photo" onclick="openPhotoViewer('${escapeHtml(m.evidence_url)}', 'Evidencia · ${escapeHtml(m.seller_name)}')"><img src="${escapeHtml(m.evidence_url)}" alt="Evidencia"><span>Evidencia</span></button>
               <button type="button" class="btn btn-outline btn-sm" onclick="pickCommEvidence(${m.id})">Cambiar captura</button>`
            : `<button type="button" class="btn btn-primary comm-upload" onclick="pickCommEvidence(${m.id})">📎 Subir captura del mensaje enviado</button>`}
        </div>
      </section>`).join('')}
    ${unassigned.map(m => `
      <section class="card comm-seller comm-unassigned">
        <div class="comm-seller-head"><div class="comm-seller-name">Sin distribuidor asignado</div>
          <span class="comm-badge">Aviso al administrador</span></div>
        <div class="comm-summary">${m.items.length} SKU${m.items.length === 1 ? '' : 's'} · <b>${m.total_cajas} cajas para ordenar</b></div>
        ${itemsHtml(m)}
        <p class="meta" style="margin:6px 0 0;">No se pudo determinar el distribuidor de estos SKUs. No necesita enviar mensaje; el administrador lo verá en la visita.</p>
      </section>`).join('')}
    <div class="comm-foot">
      ${done
        ? `<div class="comm-final">✓ Visita finalizada</div>`
        : `<p class="comm-required">Para cerrar la visita, envíe todos los mensajes y suba la captura de cada uno.
             No podrá iniciar otra visita hasta terminar.</p>`}
    </div>`;
  renderWizardNav();
}

function markCommOpened(messageId, channel) {
  apiPost(`/visits/${commState.visitId}/communication/${messageId}/opened`, { channel }).catch(() => {});
}

async function copyCommMessage(messageId) {
  const m = commState.data.messages.find(x => x.id === messageId);
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(m.message_text);
      ok = true;
    }
  } catch (err) { /* fall back below */ }
  if (!ok) {
    // Phones only allow the clipboard API on https; this works on the local network too
    const ta = document.createElement('textarea');
    ta.value = m.message_text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    ok = document.execCommand('copy');
    ta.remove();
  }
  if (ok) {
    markCommOpened(messageId, 'copy');
    toast('Mensaje copiado. Péguelo en WhatsApp o SMS y luego suba la captura.', 4000);
  } else {
    toast('No se pudo copiar. Abra "Ver mensaje" y cópielo manualmente.', 4500);
  }
}

// Evidence is a screenshot, so the photo library is allowed here (unlike shelf photos).
function pickCommEvidence(messageId) {
  const input = document.getElementById('comm-evidence-input');
  input.value = '';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    toast('Subiendo evidencia…');
    const formData = new FormData();
    formData.append('file', file);
    try {
      const wasDone = commState.data.status === 'done';
      commState.data = await api(`/visits/${commState.visitId}/communication/${messageId}/evidence`, { method: 'POST', body: formData });
      renderCommunication();
      const finished = !wasDone && commState.data.status === 'done';
      toast(finished ? '¡Visita finalizada! Registre la respuesta del distribuidor en "Pendiente".' : 'Evidencia guardada', 4000);
      if (finished) refreshPendientesBadge();
    } catch (err) {
      toast('Error subiendo evidencia: ' + err.message, 4500);
    }
  };
  input.click();
}


// ══════════════════════════════════════════════════════════════════════════
// ═══ PENDIENTE: follow-ups (distributor replies) ═════════════════════════
// ══════════════════════════════════════════════════════════════════════════

async function refreshPendientesBadge(count = null) {
  const badge = document.getElementById('pendientes-badge');
  if (!badge) return;
  try {
    if (count === null) count = (await apiGet('/follow-ups/')).pending.length;
    badge.textContent = count;
    badge.hidden = count === 0;
  } catch (err) { /* badge is optional */ }
}

async function loadPendientesPage() {
  const el = document.getElementById('pendientes-list');
  try {
    const data = await apiGet('/follow-ups/');
    refreshPendientesBadge(data.pending.length);
    const card = (f, done) => `
      <section class="card followup ${done ? 'is-done' : ''}">
        <div class="comm-seller-head">
          <div>
            <div class="comm-seller-name">${escapeHtml(f.distributor || '')}</div>
            <div class="meta">${escapeHtml(f.store_name || '')} · visita ${formatPrDate(f.visit_date, { dateStyle: 'medium' })}</div>
          </div>
          <span class="comm-badge ${done ? 'is-done' : ''}">${done ? '✓ Respuesta' : 'Esperando respuesta'}</span>
        </div>
        <div class="comm-summary">${f.sku_count} SKU${f.sku_count === 1 ? '' : 's'} · <b>${f.total_cajas} cajas para ordenar</b>
          <span class="meta"> · enviado ${formatPrDate(f.sent_at, { dateStyle: 'short', timeStyle: 'short' })}</span></div>
        <details class="comm-preview"><summary>Ver mensaje enviado</summary><pre>${escapeHtml(f.message_text || '')}</pre></details>
        <div class="comm-evidence">
          ${done
            ? `<button type="button" class="gnd-photo" onclick="openPhotoViewer('${escapeHtml(f.response_url)}', 'Respuesta · ${escapeHtml(f.distributor || '')}')"><img src="${escapeHtml(f.response_url)}" alt="Respuesta"><span>Respuesta</span></button>
               <span class="meta">Respuesta registrada ${formatPrDate(f.response_at, { dateStyle: 'short', timeStyle: 'short' })}</span>`
            : `<button type="button" class="btn btn-primary comm-upload" onclick="pickFollowupResponse(${f.visit_id}, ${f.message_id})">📎 Subir captura de la respuesta</button>`}
        </div>
      </section>`;
    el.innerHTML = (data.pending.length
      ? data.pending.map(f => card(f, false)).join('')
      : '<div class="card"><p class="meta" style="margin:0;">No hay respuestas pendientes. 🎉</p></div>')
      + (data.done.length ? `<h3 class="followup-done-title">Completadas recientemente</h3>${data.done.map(f => card(f, true)).join('')}` : '');
  } catch (err) {
    el.innerHTML = `<p class="meta">No se pudo cargar: ${escapeHtml(err.message)}</p>`;
  }
}

// The reply is a screenshot, so the photo library is allowed.
function pickFollowupResponse(visitId, messageId) {
  const input = document.getElementById('followup-input');
  input.value = '';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    toast('Subiendo respuesta…');
    const formData = new FormData();
    formData.append('file', file);
    try {
      await api(`/visits/${visitId}/communication/${messageId}/response`, { method: 'POST', body: formData });
      toast('Respuesta registrada');
      loadPendientesPage();
    } catch (err) {
      toast('Error subiendo respuesta: ' + err.message, 4500);
    }
  };
  input.click();
}


// ══════════════════════════════════════════════════════════════════════════
// ═══ VISIT NAVIGATION: one "← Atrás / Siguiente →" bar for every step ═════
// ══════════════════════════════════════════════════════════════════════════
//
// Order: Tienda (0) → Foto de llegada (1) → Secciones (2) ⇄ una sección (3)
//        → Revisar y enviar (5) → Mensajes (6).
// Before submitting, "Siguiente" performs the step's action (start, complete section, send…).
// After submitting, the visit is read-only and the bar just moves between the screens.

const WIZARD_LABELS = { 0: 'Tienda', 1: 'Foto de llegada', 2: 'Secciones', 3: 'Sección', 5: 'Revisar y enviar', 6: 'Mensajes' };

// Load a submitted visit into the wizard (read-only) so its screens can be reviewed.
async function useSubmittedVisit(visitId) {
  if (visitState.visitId === visitId && visitState.readOnly) return;
  try {
    const v = await apiGet(`/visits/${visitId}`);
    const arrival = (v.photos || []).find(p => p.photo_type === 'arrival_proof');
    resetWorkflowState();
    visitState.visitId = v.id;
    visitState.visitKey = `srv-${v.id}`;
    await Outbox.mapVisit(visitState.visitKey, v.id);
    visitState.storeId = v.store_id;
    visitState.storeName = v.store?.name || '';
    visitState.photos = { arrival: arrival ? arrival.file_path : null };
    visitState.notes = v.notes || '';
    visitState.readOnly = true;
    clearSavedVisitProgress();
    const preview = document.getElementById('arrival-preview');
    if (preview) preview.innerHTML = arrival ? `<img src="${escapeHtml(arrival.file_path)}" alt="Llegada">` : '';
    const notes = document.getElementById('visit-notes');
    if (notes) notes.value = visitState.notes;
  } catch (err) {
    console.error('Could not load submitted visit', err);
  }
}

function wizardButtons() {
  const ro = !!visitState.readOnly;
  const disabledOf = id => document.getElementById(id)?.disabled;
  switch (visitState.step) {
    case 0:
      return { back: null, next: { label: 'Iniciar visita →', enabled: !disabledOf('btn-start-visit'), go: () => startVisit() } };
    case 1:
      return {
        back: ro ? null : { go: () => prevStep() },
        next: { label: 'Siguiente →', enabled: ro || !disabledOf('btn-step1-next'), go: () => showStep(2) },
      };
    case 2:
      return {
        back: { go: () => showStep(1) },
        next: ro
          ? { label: 'Siguiente →', enabled: true, go: () => showStep(5) }
          : { label: 'Revisar y enviar →', enabled: !disabledOf('btn-go-submit'), go: () => goToSubmit() },
      };
    case 3:
      return {
        back: { go: () => exitSegment() },
        next: ro
          ? { label: 'Siguiente →', enabled: true, go: () => exitSegment() }
          : { label: 'Completar sección →', enabled: !skuReport.gated,
              go: () => completarSeccion(document.getElementById('btn-completar-seccion')) },
      };
    case 5:
      return {
        back: { go: () => backToSegmentWork() },
        next: ro
          ? { label: 'Siguiente →', enabled: true, go: () => openCommunication(visitState.visitId) }
          : { label: 'Enviar visita ✓', enabled: !disabledOf('btn-submit-visit'), go: () => submitVisit() },
      };
    case 6: {
      const done = ['done', 'none'].includes(commState.data?.status);
      // Nothing sent yet → going back reopens the visit for corrections; otherwise review it read-only.
      const editable = commState.data?.status === 'pending' && commState.data.with_evidence === 0;
      return {
        back: { go: () => (editable ? reopenVisitForEdit() : showStep(5)) },
        next: { label: done ? 'Terminar ✓' : 'Siguiente →', enabled: done, go: () => loadVisitPage() },
      };
    }
    default:
      return { back: null, next: null };
  }
}

async function reopenVisitForEdit() {
  if (!confirm('¿Volver a editar la visita?\n\nPodrá cambiar cajas y fotos. Al enviarla de nuevo se generarán los mensajes con las cantidades corregidas.')) return;
  try {
    await apiPost(`/visits/${visitState.visitId}/reopen`, {});
  } catch (err) {
    toast('No se pudo abrir la visita para editar: ' + err.message, 5000);
    return;
  }
  visitState.readOnly = false;
  resetWorkflowState();  // reload the sections as editable
  commState = { visitId: null, data: null, evidenceFor: null };
  const step1Next = document.getElementById('btn-step1-next');
  if (step1Next) step1Next.disabled = !visitState.photos.arrival;
  saveVisitProgress();
  showStep(5);
  toast('Visita abierta para editar. Envíela de nuevo cuando termine.', 4000);
}

function renderWizardNav() {
  const nav = document.getElementById('wizard-nav');
  if (!nav) return;
  const { back, next } = wizardButtons();
  const backBtn = document.getElementById('wizard-back');
  const nextBtn = document.getElementById('wizard-next');
  backBtn.disabled = !back;
  backBtn.style.visibility = back ? 'visible' : 'hidden';
  nextBtn.hidden = !next;
  if (next) {
    nextBtn.textContent = next.label;
    nextBtn.disabled = !next.enabled;
  }
  const order = [0, 1, 2, 5, 6];
  const pos = order.indexOf(visitState.step === 3 ? 2 : visitState.step);
  document.getElementById('wizard-step').textContent =
    `${WIZARD_LABELS[visitState.step] || ''}${pos >= 0 ? ` · ${pos + 1} de ${order.length}` : ''}`;
}

function wizardBack() {
  const { back } = wizardButtons();
  if (back) back.go();
}

function wizardNext() {
  const { next } = wizardButtons();
  if (next && next.enabled) next.go();
}

// The bar mirrors the steps' own (hidden) action buttons, so watch their enabled state.
document.addEventListener('DOMContentLoaded', () => {
  const ids = ['btn-start-visit', 'btn-step1-next', 'btn-go-submit', 'btn-submit-visit', 'btn-completar-seccion'];
  const obs = new MutationObserver(() => renderWizardNav());
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (el) obs.observe(el, { attributes: true, attributeFilter: ['disabled', 'class'] });
  });
});


// Version shown on the start screen, taken from the script URL (?v=…), so it's easy to
// check that a phone is running the latest code.
document.addEventListener('DOMContentLoaded', () => {
  const src = document.querySelector('script[src*="/js/app.js"]')?.getAttribute('src') || '';
  const version = (src.split('v=')[1] || '').trim();
  const el = document.getElementById('app-version');
  if (el && version) el.textContent = `Versión ${version}`;
});


// ══════════════════════════════════════════════════════════════════════════
// ═══ MAPA DE RUTAS (admin) ════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════
//
// All stores on a map of Puerto Rico with each route's days drawn in visit order.
// Route changes (move a store to another day, reorder, optimize) are a draft with
// before → after numbers until "Guardar cambios".

const MAP_DAY_COLORS = {  // Okabe–Ito (colorblind-safe); days are also labeled, never color-only
  Lunes: '#0072B2', Martes: '#E69F00', 'Martes A': '#E69F00', 'Martes B': '#56B4E9', 'Miércoles': '#009E73',
  Jueves: '#CC79A7', Viernes: '#D55E00', 'Sábado': '#7F6BB0',
};
const ROAD_FACTOR = 1.3, KMH = 40, MIN_PER_STOP = 30;

let mapState = {
  map: null, layer: null, data: null, routeId: null, day: 'Todos', colorBy: 'day', period: 30,
  original: [], draft: [], selectedStoreId: null, movingStoreId: null, fitted: false,
};

function kmBetween(a, b) {
  const R = 6371, toRad = d => d * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h)) * ROAD_FACTOR;
}

const mapStore = id => mapState.data.stores.find(s => s.id === id);

function dayStops(stops, day) {
  return stops.filter(s => s.day === day).sort((a, b) => a.visit_order - b.visit_order);
}

function dayStats(stops, day) {
  const list = dayStops(stops, day).map(s => mapStore(s.store_id)).filter(s => s && s.lat);
  let km = 0;
  for (let i = 1; i < list.length; i++) km += kmBetween(list[i - 1], list[i]);
  const hours = km / KMH + list.length * MIN_PER_STOP / 60;
  return { stores: dayStops(stops, day).length, km, hours, pueblos: [...new Set(list.map(s => s.pueblo).filter(Boolean))] };
}

async function loadMapaPage(reload = false) {
  if (typeof L === 'undefined') {
    document.getElementById('route-map').innerHTML = '<p class="meta" style="padding:16px;">No se pudo cargar el mapa. Revise la conexión a internet.</p>';
    return;
  }
  if (!mapState.map) {
    mapState.map = L.map('route-map', { zoomControl: true }).setView([18.22, -66.45], 9);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18, attribution: '&copy; colaboradores de OpenStreetMap',
    }).addTo(mapState.map);
    mapState.layer = L.layerGroup().addTo(mapState.map);
  }
  setTimeout(() => mapState.map.invalidateSize(), 50);
  if (mapState.data && !reload) { renderMap(); return; }
  if (mapHasDraft() && reload) {
    if (!confirm('Tiene cambios sin guardar en la ruta. ¿Descartarlos y recargar?')) return;
  }
  try {
    mapState.data = await apiGet(`/route-map/?days=${mapState.period}`);
  } catch (err) {
    toast('Error cargando el mapa: ' + err.message);
    return;
  }
  const routes = mapState.data.routes;
  if (!mapState.routeId || !routes.some(r => r.id === mapState.routeId)) mapState.routeId = routes[0]?.id || null;
  document.getElementById('map-route').innerHTML = routes.map(r =>
    `<option value="${r.id}" ${r.id === mapState.routeId ? 'selected' : ''}>${escapeHtml(r.name)}${r.merchandiser ? ' · ' + escapeHtml(r.merchandiser) : ''}</option>`).join('');
  resetMapDraft();
  renderMap();
}

function resetMapDraft() {
  const stops = mapState.data.stops.filter(s => s.route_id === mapState.routeId);
  mapState.original = stops.map(s => ({ ...s }));
  mapState.draft = stops.map(s => ({ ...s }));
}

function onMapRouteChange(value) {
  if (mapHasDraft() && !confirm('Tiene cambios sin guardar. ¿Descartarlos y cambiar de ruta?')) {
    document.getElementById('map-route').value = mapState.routeId;
    return;
  }
  mapState.routeId = parseInt(value, 10);
  mapState.selectedStoreId = null;
  mapState.fitted = false;
  resetMapDraft();
  renderMap();
}

function setMapDay(day) {
  mapState.day = day;
  mapState.fitted = false;
  renderMap();
}

function mapHasDraft() {
  const key = s => `${s.store_id}:${s.day}:${s.visit_order}`;
  const a = new Set(mapState.original.map(key));
  return mapState.draft.length !== mapState.original.length || mapState.draft.some(s => !a.has(key(s)));
}

const baseDay = d => d.replace(/ [AB]$/, '');
const dayColor = d => MAP_DAY_COLORS[d] || MAP_DAY_COLORS[baseDay(d)] || '#6B7280';

// Days shown for the route: those it uses, plus empty plain weekdays (Mon–Fri) unless the
// route splits that weekday into alternating weeks ("Martes A" / "Martes B").
function routeDays() {
  const used = new Set([...mapState.original, ...mapState.draft].map(s => s.day));
  const split = new Set([...used].filter(d => / [AB]$/.test(d)).map(baseDay));
  return mapState.data.days.filter(d => used.has(d) ||
    (!/ [AB]$/.test(d) && d !== 'Sábado' && !split.has(d)));
}

function currentRoute() {
  return mapState.data.routes.find(r => r.id === mapState.routeId);
}

async function setAltWeek(letter) {
  try {
    const r = await apiPut(`/route-map/routes/${mapState.routeId}/alt-week`, { this_week: letter });
    currentRoute().this_week = r.this_week;
    toast(`Listo: esta semana es semana ${r.this_week}. Las semanas se alternan desde aquí.`, 4000);
    renderMapPanel();
  } catch (err) {
    toast('No se pudo guardar: ' + err.message, 4500);
  }
}

// Marker color: by day, or a one-hue scale for cajas para ordenar / days since the last visit.
function markerColor(store, day) {
  if (mapState.colorBy === 'day') return dayColor(day) || '#6B7280';
  if (mapState.colorBy === 'faltaron') {
    const f = store.cajas_faltaron;
    return f === 0 ? '#F3D9C9' : f <= 5 ? '#E8A07A' : f <= 15 ? '#C4612C' : '#7A2E0B';
  }
  if (!store.last_visit_at) return '#1E1B4B';
  const daysAgo = (Date.now() - new Date(store.last_visit_at)) / 86400000;
  return daysAgo <= 7 ? '#C7D2FE' : daysAgo <= 14 ? '#818CF8' : daysAgo <= 30 ? '#4F46E5' : '#1E1B4B';
}

function isLightColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.65;
}

function renderMapLegend() {
  const el = document.getElementById('map-legend');
  const item = (color, label) => `<span class="map-legend-item"><span class="map-swatch" style="background:${color}"></span>${label}</span>`;
  if (mapState.colorBy === 'day') {
    el.innerHTML = routeDays().map(d => item(dayColor(d), d)).join('') +
      item('#9CA3AF', 'Sin ruta') + '<span class="map-legend-item"><span class="map-swatch is-approx"></span>Ubicación aproximada</span>';
  } else if (mapState.colorBy === 'faltaron') {
    el.innerHTML = `<b>Cajas para ordenar (${mapState.period} días)</b>` +
      item('#F3D9C9', '0') + item('#E8A07A', '1–5') + item('#C4612C', '6–15') + item('#7A2E0B', '16+');
  } else {
    el.innerHTML = '<b>Días desde la última visita</b>' +
      item('#C7D2FE', '≤7') + item('#818CF8', '8–14') + item('#4F46E5', '15–30') + item('#1E1B4B', '30+ / nunca');
  }
}

function renderMap() {
  if (!mapState.data) return;
  const layer = mapState.layer;
  layer.clearLayers();
  const days = routeDays();
  const showDays = mapState.day === 'Todos' ? days : [mapState.day];
  const routed = new Set(mapState.draft.map(s => s.store_id));
  const bounds = [];

  for (const day of showDays) {
    const stops = dayStops(mapState.draft, day);
    const pts = stops.map(s => mapStore(s.store_id)).filter(s => s && s.lat);
    if (pts.length > 1) {
      L.polyline(pts.map(s => [s.lat, s.lng]), {
        color: dayColor(day), weight: mapState.day === 'Todos' ? 3 : 4, opacity: mapState.colorBy === 'day' ? 0.85 : 0.45,
      }).addTo(layer);
    }
    stops.forEach(stop => {
      const s = mapStore(stop.store_id);
      if (!s || !s.lat) return;
      bounds.push([s.lat, s.lng]);
      const selected = mapState.selectedStoreId === s.id;
      const icon = L.divIcon({
        className: '',
        html: `<div class="map-pin ${s.location_source === 'pueblo' ? 'is-approx' : ''} ${selected ? 'is-selected' : ''} ${isLightColor(markerColor(s, day)) ? 'is-light' : ''}"
          style="background:${markerColor(s, day)}" title="${escapeHtml(s.name)}">${stop.visit_order}</div>`,
        iconSize: [26, 26], iconAnchor: [13, 13],
      });
      const marker = L.marker([s.lat, s.lng], { icon, draggable: mapState.movingStoreId === s.id, title: s.name })
        .addTo(layer)
        .bindTooltip(`${escapeHtml(s.name)} · ${day} #${stop.visit_order}`, { direction: 'top', offset: [0, -12] })
        .on('click', () => selectMapStore(s.id));
      if (mapState.movingStoreId === s.id) marker.on('dragend', e => saveStoreLocation(s.id, e.target.getLatLng()));
    });
  }
  // Stores without a route stop (candidates to add)
  if (mapState.day === 'Todos') {
    mapState.data.stores.filter(s => !routed.has(s.id) && s.lat).forEach(s => {
      L.circleMarker([s.lat, s.lng], { radius: 6, color: '#6B7280', weight: 1, fillColor: '#9CA3AF', fillOpacity: 0.8 })
        .addTo(layer).bindTooltip(`${escapeHtml(s.name)} · sin ruta`).on('click', () => selectMapStore(s.id));
    });
  }
  if (!mapState.fitted && bounds.length) {
    mapState.map.fitBounds(bounds, { padding: [30, 30], maxZoom: 13 });
    mapState.fitted = true;
  }
  renderMapLegend();
  renderMapPanel();
}

function renderMapPanel() {
  const days = routeDays();
  document.getElementById('map-days').innerHTML = ['Todos', ...days].map(d => `
    <button type="button" class="map-day ${mapState.day === d ? 'is-active' : ''}" aria-pressed="${mapState.day === d}" onclick="setMapDay('${d}')">
      ${d !== 'Todos' ? `<span class="map-swatch" style="background:${dayColor(d)}"></span>` : ''}${d}</button>`).join('');

  // Alternating weeks (Martes A / Martes B): which one is this week
  const altDays = days.filter(d => / [AB]$/.test(d));
  const thisWeek = currentRoute()?.this_week || 'A';
  document.getElementById('map-altweek').innerHTML = altDays.length ? `
    <div class="map-altweek" role="group" aria-label="Semana A o B">
      <span>Esta semana es</span>
      ${['A', 'B'].map(l => `<button type="button" class="map-day ${thisWeek === l ? 'is-active' : ''}" aria-pressed="${thisWeek === l}"
        onclick="setAltWeek('${l}')">Semana ${l}</button>`).join('')}
      <p class="map-note">${[...new Set(altDays.map(baseDay))].map(b => `${b} A y ${b} B se alternan cada semana`).join('. ')}.
        Esta semana el mercaderista ve <b>${altDays.filter(d => d.endsWith(' ' + thisWeek)).join(', ')}</b> en Ruta de hoy.</p>
    </div>` : '';

  // Draft bar
  const changed = mapHasDraft();
  document.getElementById('map-draft').innerHTML = changed ? `
    <div class="map-draft-bar" role="status">
      <span><b>Cambios sin guardar</b> en la ruta</span>
      <button type="button" class="btn btn-outline btn-sm" onclick="discardMapDraft()">Descartar</button>
      <button type="button" class="btn btn-primary btn-sm" onclick="saveMapDraft()">Guardar cambios</button>
    </div>` : '';

  // Day summary (before → after when there's a draft)
  const fmt = (a, b, f) => (changed && f(a) !== f(b)) ? `<s>${f(a)}</s> → <b>${f(b)}</b>` : f(b);
  const rows = days.map(d => {
    const a = dayStats(mapState.original, d), b = dayStats(mapState.draft, d);
    return `<tr class="${mapState.day === d ? 'is-active' : ''}" onclick="setMapDay('${d}')">
      <th scope="row"><span class="map-swatch" style="background:${dayColor(d)}"></span>${d}
        <span class="map-towns">${escapeHtml(b.pueblos.join(', ') || '—')}</span></th>
      <td class="num">${fmt(a.stores, b.stores, x => x)}</td>
      <td class="num">${fmt(a.km, b.km, x => Math.round(x))}</td>
      <td class="num">${fmt(a.hours, b.hours, x => x.toFixed(1))}</td></tr>`;
  }).join('');
  // A week has only one of each alternating pair: count this week's
  const weekDays = days.filter(d => !/ [AB]$/.test(d) || d.endsWith(' ' + thisWeek));
  const tot = (stops, k) => weekDays.reduce((t, d) => t + dayStats(stops, d)[k], 0);
  document.getElementById('map-day-summary').innerHTML = `
    <table class="map-table">
      <thead><tr><th scope="col">Día · pueblos</th><th scope="col" class="num">Tiendas</th><th scope="col" class="num">km</th><th scope="col" class="num">Horas</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><th scope="row">${altDays.length ? `Semana ${thisWeek}` : 'Semana'}</th><td class="num">${tot(mapState.draft, 'stores')}</td>
        <td class="num">${fmt(tot(mapState.original, 'km'), tot(mapState.draft, 'km'), x => Math.round(x))}</td>
        <td class="num">${fmt(tot(mapState.original, 'hours'), tot(mapState.draft, 'hours'), x => x.toFixed(1))}</td></tr></tfoot>
    </table>`;

  // Selected day: ordered stops with controls
  const card = document.getElementById('map-day-card');
  if (mapState.day === 'Todos') {
    const approx = mapState.data.stores.filter(s => s.location_source === 'pueblo').length;
    card.innerHTML = `<h3>Cómo usar</h3>
      <p class="map-note">Toque un día para ver su orden de visita, moverlo o optimizarlo. Toque un pin para ver la tienda.
      ${approx ? `<br><b>${approx}</b> tiendas usan la ubicación aproximada del pueblo (borde punteado): ajústelas desde la tienda para mejores distancias.` : ''}</p>`;
  } else {
    const stops = dayStops(mapState.draft, mapState.day);
    let prev = null;
    const items = stops.map((st, i) => {
      const s = mapStore(st.store_id);
      const km = prev && s?.lat && prev.lat ? kmBetween(prev, s) : null;
      prev = s;
      return `<li class="map-stop ${mapState.selectedStoreId === s.id ? 'is-selected' : ''}">
        <span class="map-pin-sm" style="background:${dayColor(mapState.day)}">${st.visit_order}</span>
        <button type="button" class="map-stop-name" onclick="selectMapStore(${s.id})">${escapeHtml(s.name)}
          <span>${escapeHtml(s.pueblo || '')}${km !== null ? ` · ${km.toFixed(1)} km` : ''}</span></button>
        <span class="map-stop-actions">
          <button type="button" aria-label="Subir" ${i === 0 ? 'disabled' : ''} onclick="moveMapStop(${s.id}, -1)">↑</button>
          <button type="button" aria-label="Bajar" ${i === stops.length - 1 ? 'disabled' : ''} onclick="moveMapStop(${s.id}, 1)">↓</button>
        </span></li>`;
    }).join('');
    const st = dayStats(mapState.draft, mapState.day);
    card.innerHTML = `<div class="map-card-head"><h3><span class="map-swatch" style="background:${dayColor(mapState.day)}"></span>${mapState.day}</h3>
        <button type="button" class="btn btn-outline btn-sm" onclick="optimizeMapDay('${mapState.day}')" ${stops.length < 3 ? 'disabled' : ''}>Optimizar orden</button></div>
      <p class="map-note">${st.stores} tiendas · ${Math.round(st.km)} km · ${st.hours.toFixed(1)} h aprox.</p>
      <ol class="map-stops">${items || '<li class="map-note">Sin tiendas este día.</li>'}</ol>`;
  }
  renderMapStoreCard();
}

function renderMapStoreCard() {
  const card = document.getElementById('map-store-card');
  const s = mapState.selectedStoreId && mapStore(mapState.selectedStoreId);
  if (!s) { card.hidden = true; return; }
  const stop = mapState.draft.find(x => x.store_id === s.id);
  const sourceLabel = { exacta: 'Exacta (ajustada en el mapa)', gps: 'GPS de las visitas', pueblo: 'Aproximada (centro del pueblo)', sin_ubicacion: 'Sin ubicación' }[s.location_source];
  const days = routeDays();
  card.hidden = false;
  card.innerHTML = `
    <div class="map-card-head"><h3>${escapeHtml(s.name)}</h3>
      <button type="button" class="skr-icon-btn" aria-label="Cerrar" onclick="selectMapStore(null)">✕</button></div>
    <p class="map-note">${escapeHtml([s.chain, s.pueblo, s.region].filter(Boolean).join(' · '))}</p>
    <dl class="map-facts">
      <div><dt>Ruta</dt><dd>${stop ? `${stop.day} · #${stop.visit_order}` : 'Sin ruta'}</dd></div>
      <div><dt>Visitas (${mapState.period} d)</dt><dd>${s.visits}</dd></div>
      <div><dt>Última visita</dt><dd>${s.last_visit_at ? formatPrDate(s.last_visit_at, { dateStyle: 'medium' }) : 'Nunca'}</dd></div>
      <div><dt>Cajas puestas</dt><dd>${s.cajas_puestas}</dd></div>
      <div><dt>Para ordenar</dt><dd>${s.cajas_faltaron}</dd></div>
      <div><dt>Respuestas pendientes</dt><dd>${s.replies_pending}</dd></div>
    </dl>
    <label class="map-move">Día de visita
      <select onchange="setMapStopDay(${s.id}, this.value)">
        ${stop ? '' : '<option value="" selected>Sin ruta</option>'}
        ${days.map(d => `<option value="${d}" ${stop?.day === d ? 'selected' : ''}>${d}</option>`).join('')}
        ${stop ? '<option value="">Quitar de la ruta</option>' : ''}
      </select></label>
    <p class="map-note">Ubicación: ${sourceLabel}</p>
    ${mapState.movingStoreId === s.id
      ? `<p class="map-note"><b>Arrastre el pin</b> a la ubicación correcta de la tienda.</p>
         <button type="button" class="btn btn-outline btn-sm" onclick="mapState.movingStoreId = null; renderMap()">Cancelar</button>`
      : `<button type="button" class="btn btn-outline btn-sm" onclick="startMoveStorePin(${s.id})">📍 Ajustar ubicación</button>`}`;
}

function selectMapStore(id) {
  mapState.selectedStoreId = id;
  if (id) {
    const s = mapStore(id);
    if (s?.lat) mapState.map.panTo([s.lat, s.lng]);
  }
  renderMap();
  if (id && window.innerWidth < 900) document.getElementById('map-store-card').scrollIntoView({ behavior: 'smooth' });
}

function startMoveStorePin(id) {
  const stop = mapState.draft.find(x => x.store_id === id);
  if (stop && mapState.day !== 'Todos' && stop.day !== mapState.day) mapState.day = stop.day;
  mapState.movingStoreId = id;
  renderMap();
  toast('Arrastre el pin de la tienda a su ubicación correcta.', 4000);
}

async function saveStoreLocation(id, latlng) {
  try {
    await apiPut(`/route-map/stores/${id}/location`, { latitude: latlng.lat, longitude: latlng.lng });
    const s = mapStore(id);
    s.lat = latlng.lat; s.lng = latlng.lng; s.location_source = 'exacta';
    toast('Ubicación guardada');
  } catch (err) {
    toast('No se pudo guardar la ubicación: ' + err.message, 4500);
  }
  mapState.movingStoreId = null;
  renderMap();
}

// Draft edits ------------------------------------------------------------

function renumberDay(day) {
  dayStops(mapState.draft, day).forEach((s, i) => { s.visit_order = i + 1; });
}

function moveMapStop(storeId, delta) {
  const stop = mapState.draft.find(s => s.store_id === storeId);
  const list = dayStops(mapState.draft, stop.day);
  const i = list.indexOf(stop), j = i + delta;
  if (j < 0 || j >= list.length) return;
  [list[i].visit_order, list[j].visit_order] = [list[j].visit_order, list[i].visit_order];
  renderMap();
}

function setMapStopDay(storeId, day) {
  const stop = mapState.draft.find(s => s.store_id === storeId);
  const oldDay = stop?.day;
  if (!day) {
    if (stop) mapState.draft = mapState.draft.filter(s => s !== stop);
  } else if (stop) {
    stop.day = day;
    stop.visit_order = dayStops(mapState.draft, day).length + 1;  // goes last; reorder or optimize after
  } else {
    mapState.draft.push({ route_id: mapState.routeId, store_id: storeId, day, visit_order: dayStops(mapState.draft, day).length + 1 });
  }
  if (oldDay) renumberDay(oldDay);
  if (day) renumberDay(day);
  renderMap();
}

// Nearest-neighbour order starting from the current first stop, then 2-opt improvement.
function optimizeMapDay(day) {
  const stops = dayStops(mapState.draft, day);
  const pts = stops.map(s => ({ stop: s, ...mapStore(s.store_id) })).filter(p => p.lat);
  if (pts.length < 3) return;
  const before = dayStats(mapState.draft, day).km;
  const route = [pts[0]];
  const rest = pts.slice(1);
  while (rest.length) {
    const last = route[route.length - 1];
    let best = 0;
    rest.forEach((p, i) => { if (kmBetween(last, p) < kmBetween(last, rest[best])) best = i; });
    route.push(rest.splice(best, 1)[0]);
  }
  const length = r => r.slice(1).reduce((t, p, i) => t + kmBetween(r[i], p), 0);
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 1; i < route.length - 1; i++) {
      for (let k = i + 1; k < route.length; k++) {
        const candidate = [...route.slice(0, i), ...route.slice(i, k + 1).reverse(), ...route.slice(k + 1)];
        if (length(candidate) + 0.01 < length(route)) { route.splice(0, route.length, ...candidate); improved = true; }
      }
    }
  }
  route.forEach((p, i) => { p.stop.visit_order = i + 1; });
  renderMap();
  const after = dayStats(mapState.draft, day).km;
  toast(after < before - 0.5
    ? `${day}: orden optimizado, ${Math.round(before)} → ${Math.round(after)} km. Revise y guarde.`
    : `${day}: el orden actual ya es el más corto que se encontró.`, 4500);
}

function discardMapDraft() {
  resetMapDraft();
  renderMap();
}

async function saveMapDraft() {
  try {
    await apiPut(`/route-map/routes/${mapState.routeId}/stops`, {
      stops: mapState.draft.map(s => ({ store_id: s.store_id, day: s.day, visit_order: s.visit_order })),
    });
    toast('Ruta guardada. Las mercaderistas verán el cambio en "Ruta de hoy".', 4000);
    await loadMapaPage(true);
  } catch (err) {
    toast('No se pudo guardar: ' + err.message, 5000);
  }
}


// ══════════════════════════════════════════════════════════════════════════
// ═══ SIN SEÑAL: cambios guardados en el teléfono ══════════════════════════
// ══════════════════════════════════════════════════════════════════════════
//
// The header shows what's waiting to upload. Tapping it lists changes the server refused
// (they'd otherwise be lost silently), to retry or discard.

async function openSyncProblems() {
  const body = document.getElementById('sync-body');
  const st = Outbox.state;
  const failed = await Outbox.failedOps();
  let html = '';
  if (st.authProblem === 'login') {
    html += '<p class="sync-note">Su sesión se cerró. Entre de nuevo con su usuario y los cambios se subirán solos.</p>';
  } else if (st.pending && !st.online) {
    html += `<p class="sync-note">📴 No hay señal. ${st.pending} cambio(s) están guardados en este teléfono y se subirán solos cuando haya señal. No cierre la sesión ni borre los datos del navegador.</p>`;
  } else if (st.pending) {
    html += `<p class="sync-note">⏫ Subiendo ${st.pending} cambio(s)…</p>`;
  } else if (!failed.length) {
    html += '<p class="sync-note">✓ Todo está subido.</p>';
  }
  if (failed.length) {
    html += '<p class="sync-note is-failed">El servidor no aceptó estos cambios. Revise el motivo; puede intentar de nuevo o descartarlos.</p>';
    html += failed.map(op => `<div class="sync-item">
        <div><strong>${escapeHtml(op.label)}</strong>
          <div class="meta">${formatPrDate(new Date(op.created).toISOString(), { dateStyle: 'short', timeStyle: 'short' })}</div>
          <div class="sync-error">${escapeHtml(op.error || '')}</div></div>
        <div class="sync-actions">
          <button class="btn btn-outline btn-sm" onclick="syncRetry('${op.id}')">Intentar de nuevo</button>
          <button class="btn btn-outline btn-sm is-danger" onclick="syncDiscard('${op.id}')">Descartar</button>
        </div></div>`).join('');
  }
  body.innerHTML = html;
  document.getElementById('modal-sync').style.display = 'flex';
  Outbox.kick();
}

async function syncRetry(opId) {
  await Outbox.retry(opId);
  setTimeout(openSyncProblems, 1500);
}

async function syncDiscard(opId) {
  if (!confirm('¿Descartar este cambio? No se subirá al servidor.')) return;
  await Outbox.drop(opId);
  openSyncProblems();
}
