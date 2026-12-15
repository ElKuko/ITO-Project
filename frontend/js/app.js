/**
 * Ito Merchandising App — Main application controller.
 * 4-Step Visit Workflow (v2).
 */

document.addEventListener('DOMContentLoaded', () => {
  if (!isLoggedIn()) {
    showLogin();
  } else {
    showApp();
  }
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
    showApp();
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Iniciar Sesión';
  }
}

function handleLogout() {
  clearAuth();
  showLogin();
}

// ── App shell ───────────────────────────────────────────────────────────
function showApp() {
  document.getElementById('login-page').style.display = 'none';
  document.getElementById('app').style.display = 'block';
  document.getElementById('header-name').textContent = getUserName();

  const isAdmin = getUserRole() === 'admin';

  // Show admin-only tabs (Por Ruta, Dashboard, Admin)
  const navRouteHistory = document.getElementById('nav-route-history');
  const navDashboard = document.getElementById('nav-dashboard');
  const navAdmin = document.getElementById('nav-admin');
  const navChat = document.getElementById('nav-chat');

  if (navRouteHistory) navRouteHistory.style.display = isAdmin ? 'block' : 'none';
  if (navDashboard) navDashboard.style.display = isAdmin ? 'block' : 'none';
  if (navAdmin) navAdmin.style.display = isAdmin ? 'block' : 'none';

  // Show chat tab for merchandisers (admins have chat in Por Ruta)
  if (navChat) navChat.style.display = !isAdmin ? 'block' : 'none';
  // Merchandisers get "Pendiente" (follow-ups); SKU approvals per store are for admins
  document.getElementById('nav-pendientes').style.display = !isAdmin ? 'block' : 'none';
  document.getElementById('nav-approvals').style.display = isAdmin ? 'block' : 'none';
  if (!isAdmin) refreshPendientesBadge();

  // Restore last active tab or default to 'visit'
  let lastTab = localStorage.getItem('activeTab') || 'visit';
  if ((lastTab === 'approvals' && !isAdmin) || (lastTab === 'pendientes' && isAdmin)) lastTab = 'visit';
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
    case 'chat': loadMerchandiserChatPage(); break;
    case 'route-history': loadRouteHistoryPage(); break;
    case 'dashboard': loadDashboardPage(); break;
    case 'approvals': loadApprovalsPage(); break;
    case 'pendientes': loadPendientesPage(); break;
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
  visitId: null,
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
  };
  clearSavedVisitProgress();
}

// ── Visit State Persistence ─────────────────────────────────────────────────

function saveVisitProgress() {
  if (!visitState.visitId) return;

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
    timestamp: Date.now(),
  };
  localStorage.setItem('ito_visit_progress', JSON.stringify(toSave));
}

function getSavedVisitProgress() {
  try {
    const saved = localStorage.getItem('ito_visit_progress');
    if (!saved) return null;
    const data = JSON.parse(saved);
    // Expire after 24 hours
    if (Date.now() - data.timestamp > 24 * 60 * 60 * 1000) {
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
  } catch (err) {
    toast('Error cargando datos');
  }
  if (await resumeUnsentCommunication()) return;

  // Check for saved progress
  const saved = getSavedVisitProgress();
  if (saved && saved.visitState.visitId) {
    restoreVisitProgress(saved);
    if (visitState.step === 3 || visitState.step === 4) {
      enterSegment(workflowState.currentSegment || 'produce');
    } else {
      showStep(visitState.step);
    }

    // Restore UI elements based on state
    if (visitState.photos.arrival) {
      const arrivalPreview = document.getElementById('arrival-preview');
      if (arrivalPreview) {
        arrivalPreview.innerHTML = `<img src="${visitState.photos.arrival}" alt="Llegada">`;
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
  if (stepNum === 2) updateSegmentStatuses();
  if (stepNum === 5) showVisitSummary();

}

function nextStep() {
  showStep(visitState.step + 1);
}

function prevStep() {
  if (visitState.step === 1 && visitState.visitId) {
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

  // Create visit on server
  try {
    const resp = await apiPost('/visits/start', {
      store_id: visitState.storeId,
      latitude: visitState.gps.lat,
      longitude: visitState.gps.lng,
      gps_accuracy: visitState.gps.accuracy,
    });
    visitState.visitId = resp.visit_id;
    showStep(1);
    saveVisitProgress();
  } catch (err) {
    toast('Error iniciando visita: ' + err.message);
  }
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

  // Upload to server
  try {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('photo_type', 'arrival_proof');
    formData.append('latitude', visitState.gps.lat || '');
    formData.append('longitude', visitState.gps.lng || '');
    formData.append('gps_accuracy', visitState.gps.accuracy || '');
    formData.append('captured_at', new Date().toISOString());
    formData.append('run_cv', 'false');

    const photoResp = await api(`/visits/${visitState.visitId}/photos`, { method: 'POST', body: formData });
    visitState.photos.arrival = photoResp.file_path;
    toast('Foto guardada');

    // Enable next button
    document.getElementById('btn-step1-next').disabled = false;
    saveVisitProgress();
  } catch (err) {
    toast('Error subiendo foto: ' + err.message);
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
        return `<tr class="is-pending"><td>${escapeHtml(sku.name)}</td><td class="num" colspan="2">No se compra</td></tr>`;
      }
      return `<tr class="${reg ? '' : 'is-pending'}">
        <td>${escapeHtml(sku.name)}</td>
        <td class="num">${reg ? c.p : '—'}</td>
        <td class="num ${reg && c.f > 0 ? 'skr-f' : ''}">${reg ? c.f : '—'}</td>
      </tr>`;
    }).join('');
    return `
      <div class="cajas-section">
        <div class="cajas-section-head"><strong>${SEGMENT_LABELS_NEW[s.segment]}</strong><span>${s.skus_reported} de ${s.skus_total} SKUs${s.skus_no_se_compra ? ` · ${s.skus_no_se_compra} no se compra${s.skus_no_se_compra === 1 ? '' : 'n'}` : ''}</span></div>
        <table class="cajas-table">
          <thead><tr><th scope="col">SKU</th><th scope="col" class="num">Puestas</th><th scope="col" class="num">Para ordenar</th></tr></thead>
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
function renderPairsReview(reports) {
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
        </div>`).join('')}
    </div>`;
  }).join('');
  return sections;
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
    reports = await loadCajasReports(visitState.visitId, summaries);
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
    const visit = await apiPut(`/visits/${visitState.visitId}/complete`, {
      notes: document.getElementById('visit-notes').value,
    });

    const when = visit.end_time ? formatPrDate(visit.end_time + 'Z', { dateStyle: 'medium', timeStyle: 'short' }) : '';
    document.getElementById('visit-notes').value = '';
    clearSavedVisitProgress();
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
      const date = new Date(v.start_time).toLocaleString();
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
    const date = new Date(v.start_time).toLocaleString();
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
          <button class="photo-action-btn btn-annotate" onclick="event.stopPropagation(); openAnnotationEditor({
            visitId: ${visitId},
            storeId: ${storeId},
            storeName: '${storeName.replace(/'/g, "\\'")}',
            photoId: ${group.before.id},
            photoType: 'BEFORE',
            gondolaGroupId: '${groupId}',
            photoUrl: '${group.before.file_path}',
            capturedAt: '${group.before.captured_at || ''}',
            routeId: chatState.routeId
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
          <button class="photo-action-btn btn-annotate" onclick="event.stopPropagation(); openAnnotationEditor({
            visitId: ${visitId},
            storeId: ${storeId},
            storeName: '${storeName.replace(/'/g, "\\'")}',
            photoId: ${group.after.id},
            photoType: 'AFTER',
            gondolaGroupId: '${groupId}',
            photoUrl: '${group.after.file_path}',
            capturedAt: '${group.after.captured_at || ''}',
            routeId: chatState.routeId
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
        <div style="margin-top:12px;">
          <div><strong>Precios:</strong> ${v.prices_on_gondola ? 'Sí' : 'No'}</div>
          <div><strong>PoP:</strong> ${v.pop_material_present ? 'Sí' : 'No'}</div>
          <div><strong>Presentable:</strong> ${v.product_presentable ? 'Sí' : 'No'}</div>
          ${v.condition_notes ? `<div class="meta">${v.condition_notes}</div>` : ''}
        </div>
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
      ${renderPairsReview(reports)}
      <div id="visit-comm-detail"></div>
      <div style="margin-top:8px;"><strong>Observaciones de la visita</strong><div>${notes}</div></div>
      <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap;">
        ${isAdmin && submitted ? '<button class="btn btn-outline btn-sm" onclick="startCajasEdit()">✏️ Editar conteos</button>' : ''}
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
      ${rows || '<p class="meta">No hubo cajas para ordenar.</p>'}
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
        return `<tr><td>${escapeHtml(sku.name)}</td><td class="num" colspan="2">No se compra</td></tr>`;
      }
      const input = (key, label) => `<input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4"
        aria-label="${label} — ${escapeHtml(sku.name)}" data-segment="${s.segment}" data-sku="${sku.id}" data-key="${key}" value="${c[key] ?? ''}">`;
      return `<tr><td>${escapeHtml(sku.name)}</td><td class="num">${input('p', 'Cajas puestas')}</td><td class="num">${input('f', 'Cajas para ordenar')}</td></tr>`;
    }).join('');
    return `<div class="cajas-section">
      <div class="cajas-section-head"><strong>${SEGMENT_LABELS_NEW[s.segment]}</strong></div>
      <table class="cajas-table"><thead><tr><th scope="col">SKU</th><th scope="col" class="num">Puestas</th><th scope="col" class="num">Para ordenar</th></tr></thead><tbody>${rows}</tbody></table>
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
    if (!/^\d+$/.test(input.value.trim())) {
      input.focus();
      toast('Cada conteo debe ser un número entero (0 o más)');
      return;
    }
    reports[input.dataset.segment].counts[input.dataset.sku][input.dataset.key] = parseInt(input.value, 10);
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
    const fieldLabel = { cajas_puestas: 'Puestas', cajas_faltaron: 'Faltaron' };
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

let routeHistoryState = {
  visits: [],
  currentIndex: 0,
  touchStartX: 0,
  touchCurrentX: 0,
  isDragging: false,
};

async function loadRouteHistoryPage() {
  if (getUserRole() !== 'admin') return;

  const loading = document.getElementById('visit-loading');
  const empty = document.getElementById('visit-empty');
  const swiper = document.getElementById('visit-swiper');
  const navHint = document.getElementById('visit-nav-hint');

  loading.style.display = 'flex';
  empty.style.display = 'none';
  swiper.style.display = 'none';
  navHint.style.display = 'none';

  try {
    const visits = await apiGet('/visits/?status=submitted&limit=50');
    routeHistoryState.visits = visits;
    routeHistoryState.currentIndex = 0;

    if (visits.length === 0) {
      loading.style.display = 'none';
      empty.style.display = 'flex';
      return;
    }

    // Fetch work items for each visit
    for (const visit of visits) {
      try {
        visit.workItems = await apiGet(`/work-items/visit/${visit.id}`);
      } catch (e) {
        visit.workItems = [];
      }
    }

    renderVisitCards();
    initVisitSwiper();

    loading.style.display = 'none';
    swiper.style.display = 'block';
    navHint.style.display = 'flex';
    updateVisitCounter();
  } catch (err) {
    loading.style.display = 'none';
    empty.style.display = 'flex';
    toast('Error cargando visitas');
  }
}

function renderVisitCards() {
  const track = document.getElementById('visit-swiper-track');
  track.innerHTML = routeHistoryState.visits.map((visit, index) => renderVisitCard(visit, index)).join('');
}

function renderVisitCard(visit, index) {
  const storeName = visit.store?.name || 'Tienda Desconocida';
  const submissionDate = new Date(visit.end_time || visit.start_time);
  const dateStr = submissionDate.toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });
  const timeStr = submissionDate.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
  const userName = visit.user?.full_name || 'Usuario';

  // Find arrival photo
  const arrivalPhoto = visit.photos?.find(p => p.photo_type === 'arrival_proof');

  // Group work items by segment
  const segments = { produce: [], provisiones: [], congelados: [] };
  (visit.workItems || []).forEach(wi => {
    if (segments[wi.segment]) {
      segments[wi.segment].push(wi);
    }
  });

  return `
    <div class="visit-card" data-index="${index}">
      <!-- Visit Header -->
      <div class="visit-header">
        <h2 class="visit-store-name">${storeName}</h2>
        <div class="visit-meta">
          <span class="visit-merchandiser">${userName}</span>
          <span class="visit-datetime">${dateStr} • ${timeStr}</span>
        </div>
      </div>

      <!-- Arrival Photo Section -->
      ${arrivalPhoto ? `
        <div class="arrival-photo-section">
          <div class="section-title" onclick="toggleArrivalPhoto(this)">
            <span>Foto de Llegada</span>
            <span class="collapse-icon">▼</span>
          </div>
          <div class="arrival-photo-container">
            <img src="${arrivalPhoto.file_path}" alt="Llegada" class="arrival-photo" onclick="openImageViewer('${arrivalPhoto.file_path}')">
          </div>
        </div>
      ` : ''}

      <!-- Segments -->
      ${renderSegmentSection('produce', 'Produce', segments.produce)}
      ${renderSegmentSection('provisiones', 'Provisiones', segments.provisiones)}
      ${renderSegmentSection('congelados', 'Congelados', segments.congelados)}

      <!-- Visit Notes -->
      ${visit.notes ? `
        <div class="visit-notes-section">
          <div class="section-title">Notas de Visita</div>
          <p class="visit-notes-text">${visit.notes}</p>
        </div>
      ` : ''}
    </div>
  `;
}

function renderSegmentSection(segment, label, workItems) {
  if (workItems.length === 0) return '';

  const photoPairs = workItems
    .filter(wi => wi.before_photo || wi.after_photo)
    .map(wi => renderPhotoPair(wi))
    .join('');

  const skuActions = workItems
    .flatMap(wi => wi.sku_actions || [])
    .map(action => renderSKUAction(action))
    .join('');

  const conditions = workItems.find(wi =>
    wi.prices_on_gondola !== null ||
    wi.pop_material_present !== null ||
    wi.product_presentable !== null ||
    wi.gondola_space_gained !== null
  );

  return `
    <div class="segment-section segment-${segment}">
      <div class="segment-header">${label}</div>

      ${photoPairs ? `
        <div class="photo-pairs-container">
          <div class="subsection-title">Fotos Antes/Después</div>
          <div class="photo-pair-grid">
            ${photoPairs}
          </div>
        </div>
      ` : ''}

      ${skuActions ? `
        <div class="sku-actions-container">
          <div class="subsection-title">SKUs Trabajados</div>
          <div class="sku-action-list">
            ${skuActions}
          </div>
        </div>
      ` : ''}

      ${conditions ? `
        <div class="conditions-container">
          <div class="subsection-title">Condiciones</div>
          <div class="conditions-list">
            ${renderConditionItem('Precios en Góndola', conditions.prices_on_gondola)}
            ${renderConditionItem('Material POP', conditions.pop_material_present)}
            ${renderConditionItem('Producto Presentable', conditions.product_presentable)}
            ${renderConditionItem('Espacio en Góndola', conditions.gondola_space_gained)}
          </div>
          ${conditions.condition_notes ? `<p class="condition-notes">${conditions.condition_notes}</p>` : ''}
        </div>
      ` : ''}
    </div>
  `;
}

function renderPhotoPair(workItem) {
  const beforeSrc = workItem.before_photo?.file_path || '';
  const afterSrc = workItem.after_photo?.file_path || '';

  return `
    <div class="photo-pair">
      <div class="photo-slot ${beforeSrc ? '' : 'empty'}">
        ${beforeSrc ? `
          <img src="${beforeSrc}" alt="Antes" onclick="openImageViewer('${beforeSrc}')">
          <span class="photo-label">Antes</span>
        ` : '<span class="photo-empty">Sin foto</span>'}
      </div>
      <div class="photo-slot ${afterSrc ? '' : 'empty'}">
        ${afterSrc ? `
          <img src="${afterSrc}" alt="Después" onclick="openImageViewer('${afterSrc}')">
          <span class="photo-label">Después</span>
        ` : '<span class="photo-empty">Sin foto</span>'}
      </div>
    </div>
  `;
}

function renderSKUAction(action) {
  const sku = action.sku || {};
  const estado = action.estado_gondola || '-';
  const trabajo = action.trabajo ? action.trabajo.split(',').join(', ') : '-';

  return `
    <div class="sku-action-item">
      <div class="sku-name">${sku.name || 'SKU'}</div>
      <div class="sku-details">
        <span class="sku-estado">Estado: ${estado}</span>
        <span class="sku-trabajo">Trabajo: ${trabajo}</span>
      </div>
    </div>
  `;
}

function renderConditionItem(label, value) {
  if (value === null || value === undefined) return '';
  const icon = value ? '✓' : '✗';
  const cls = value ? 'condition-yes' : 'condition-no';
  return `<div class="condition-item ${cls}"><span class="condition-icon">${icon}</span> ${label}</div>`;
}

function toggleArrivalPhoto(el) {
  const section = el.closest('.arrival-photo-section');
  section.classList.toggle('collapsed');
}

// ── Visit Swiper Navigation ─────────────────────────────────────────────────

function initVisitSwiper() {
  const swiper = document.getElementById('visit-swiper');
  const track = document.getElementById('visit-swiper-track');

  swiper.addEventListener('touchstart', handleSwiperTouchStart, { passive: true });
  swiper.addEventListener('touchmove', handleSwiperTouchMove, { passive: false });
  swiper.addEventListener('touchend', handleSwiperTouchEnd);

  // Keyboard navigation
  document.addEventListener('keydown', handleSwiperKeydown);

  goToVisit(0);
}

function handleSwiperTouchStart(e) {
  routeHistoryState.touchStartX = e.touches[0].clientX;
  routeHistoryState.touchCurrentX = routeHistoryState.touchStartX;
  routeHistoryState.isDragging = true;
}

function handleSwiperTouchMove(e) {
  if (!routeHistoryState.isDragging) return;

  routeHistoryState.touchCurrentX = e.touches[0].clientX;
  const diff = routeHistoryState.touchCurrentX - routeHistoryState.touchStartX;
  const track = document.getElementById('visit-swiper-track');
  const cardWidth = document.getElementById('visit-swiper').offsetWidth;
  const baseOffset = -routeHistoryState.currentIndex * cardWidth;

  track.style.transition = 'none';
  track.style.transform = `translateX(${baseOffset + diff}px)`;
}

function handleSwiperTouchEnd(e) {
  if (!routeHistoryState.isDragging) return;
  routeHistoryState.isDragging = false;

  const diff = routeHistoryState.touchCurrentX - routeHistoryState.touchStartX;
  const threshold = 80;

  if (diff < -threshold && routeHistoryState.currentIndex < routeHistoryState.visits.length - 1) {
    goToVisit(routeHistoryState.currentIndex + 1);
  } else if (diff > threshold && routeHistoryState.currentIndex > 0) {
    goToVisit(routeHistoryState.currentIndex - 1);
  } else {
    goToVisit(routeHistoryState.currentIndex);
  }
}

function handleSwiperKeydown(e) {
  const page = document.getElementById('page-route-history');
  if (!page.classList.contains('active')) return;

  if (e.key === 'ArrowLeft') {
    goToVisit(Math.max(0, routeHistoryState.currentIndex - 1));
  } else if (e.key === 'ArrowRight') {
    goToVisit(Math.min(routeHistoryState.visits.length - 1, routeHistoryState.currentIndex + 1));
  }
}

function goToVisit(index) {
  routeHistoryState.currentIndex = index;
  const track = document.getElementById('visit-swiper-track');
  const cardWidth = document.getElementById('visit-swiper').offsetWidth;

  track.style.transition = 'transform 0.3s ease-out';
  track.style.transform = `translateX(${-index * cardWidth}px)`;

  updateVisitCounter();
}

function updateVisitCounter() {
  const counter = document.getElementById('visit-counter');
  const total = routeHistoryState.visits.length;
  const current = routeHistoryState.currentIndex + 1;
  counter.textContent = `${current} / ${total}`;

  const leftHint = document.querySelector('.swipe-hint-left');
  const rightHint = document.querySelector('.swipe-hint-right');
  if (leftHint) leftHint.style.opacity = routeHistoryState.currentIndex > 0 ? '1' : '0.3';
  if (rightHint) rightHint.style.opacity = routeHistoryState.currentIndex < total - 1 ? '1' : '0.3';
}

// ── Image Viewer Modal ──────────────────────────────────────────────────────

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

let cajasDashboard = { rows: [], qs: '', expanded: null };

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
    document.getElementById('stat-rate').textContent = formatRate(t.placement_completion_rate);
    cajasDashboard = { rows: report.rows, qs, expanded: null };
    renderCajasStores();
  } catch (err) {
    listEl.innerHTML = `<p class="meta">No se pudo cargar el dashboard: ${escapeHtml(err.message)}</p>`;
  }
}

function formatRate(rate) {
  return rate === null || rate === undefined ? '—' : `${Math.round(rate * 100)}%`;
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
  const rate = r => (r.placement_completion_rate ?? 2);  // stores with no data go last
  if (by === 'puestas') sorted.sort((a, b) => b.cajas_puestas - a.cajas_puestas);
  else if (by === 'rate') sorted.sort((a, b) => rate(a) - rate(b));
  else if (by === 'name') sorted.sort((a, b) => (a.label || '').localeCompare(b.label || '', 'es'));
  else sorted.sort((a, b) => b.cajas_faltaron - a.cajas_faltaron || b.cajas_puestas - a.cajas_puestas);
  return sorted;
}

function renderCajasStores() {
  const listEl = document.getElementById('cajas-store-list');
  const rows = sortCajasRows(cajasDashboard.rows, document.getElementById('cajas-sort').value);
  if (!rows.length) {
    listEl.innerHTML = '<p class="meta">No hay visitas enviadas con estos filtros.</p>';
    return;
  }
  const max = Math.max(...rows.map(r => r.placement_opportunity));
  listEl.innerHTML = rows.map(r => `
    <div class="cajas-store ${cajasDashboard.expanded === r.key ? 'is-open' : ''}">
      <button type="button" class="cajas-store-row" aria-expanded="${cajasDashboard.expanded === r.key}" onclick="toggleCajasStore(${r.key})">
        <div class="cajas-store-name">
          <strong>${escapeHtml(r.label || 'Tienda ' + r.key)}</strong>
          <span>${escapeHtml(r.region || '')} · ${r.visits} visita${r.visits === 1 ? '' : 's'}${r.last_visit_at ? ' · última ' + formatPrDate(r.last_visit_at, { dateStyle: 'medium' }) : ''}</span>
        </div>
        <div class="cajas-store-nums">
          <span><b>${r.cajas_puestas}</b> puestas</span>
          <span><b>${r.cajas_faltaron}</b> para ordenar</span>
          <span class="cajas-rate">${formatRate(r.placement_completion_rate)}</span>
        </div>
        ${cajasBar(r.cajas_puestas, r.cajas_faltaron, max, r.label || '')}
      </button>
      <div class="cajas-store-detail" id="cajas-detail-${r.key}">${cajasDashboard.expanded === r.key ? '<p class="meta">Cargando SKUs…</p>' : ''}</div>
    </div>`).join('');
  if (cajasDashboard.expanded) loadCajasStoreDetail(cajasDashboard.expanded);
}

function toggleCajasStore(storeId) {
  cajasDashboard.expanded = cajasDashboard.expanded === storeId ? null : storeId;
  renderCajasStores();
}

async function loadCajasStoreDetail(storeId) {
  const el = document.getElementById(`cajas-detail-${storeId}`);
  try {
    const qs = cajasDashboard.qs ? '&' + cajasDashboard.qs : '';
    const [bySku, byVisit] = await Promise.all([
      apiGet(`/reports/cajas?group_by=sku&store_id=${storeId}${qs}`),
      apiGet(`/reports/cajas?group_by=visit&store_id=${storeId}${qs}`),
    ]);
    if (cajasDashboard.expanded !== storeId || !el.isConnected) return;
    const skus = [...bySku.rows].sort((a, b) => b.cajas_faltaron - a.cajas_faltaron || b.cajas_puestas - a.cajas_puestas);
    const visits = [...byVisit.rows].sort((a, b) => (b.last_visit_at || '').localeCompare(a.last_visit_at || ''));
    el.innerHTML = `
      <table class="cajas-table">
        <thead><tr><th scope="col">SKU</th><th scope="col" class="num">Puestas</th><th scope="col" class="num">Para ordenar</th><th scope="col" class="num">% col.</th></tr></thead>
        <tbody>${skus.map(s => `<tr>
          <td>${escapeHtml(s.label || 'SKU ' + s.key)}</td>
          <td class="num">${s.cajas_puestas}</td>
          <td class="num ${s.cajas_faltaron ? 'skr-f' : ''}">${s.cajas_faltaron}</td>
          <td class="num">${formatRate(s.placement_completion_rate)}</td></tr>`).join('')}</tbody>
      </table>
      <div class="cajas-visits">
        <strong>Visitas</strong>
        ${visits.map(v => `<button type="button" class="cajas-visit-link" onclick="openDashboardVisit(${v.key})">
          ${formatPrDate(v.last_visit_at, { dateStyle: 'medium', timeStyle: 'short' })} · ${v.cajas_puestas} puestas · ${v.cajas_faltaron} para ordenar →</button>`).join('')}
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
            <label for="sku-${sku.id}">${sku.name} <span class="meta">(${sku.brand})</span></label>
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
                <th>Nombre</th><th>Marca</th><th>Categoría</th><th>UPC</th><th>BHI Vendor</th><th>BHI Item</th><th>Estado</th><th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              ${sectionSkus.map(s => `
                <tr class="${!s.is_active ? 'inactive-row' : ''}">
                  <td>${s.name}</td>
                  <td>${s.brand}</td>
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
    s.brand.toLowerCase().includes(search) ||
    (s.barcode && s.barcode.includes(search)) ||
    (s.bhi_item_id && s.bhi_item_id.includes(search))
  );
  renderSkuTable(filtered);
}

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
    category: document.getElementById('sku-category').value || null,
    barcode: document.getElementById('sku-barcode').value || null,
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
      </tr>
    `;
  }).join('');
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
  body.innerHTML = '<tr><td colspan="6" class="meta">Cargando…</td></tr>';
  try {
    const records = await apiGet(`/reports/cajas/records?${qs}`);
    detalleData.records = records;
    renderDetalleReport(records);
  } catch (err) {
    body.innerHTML = `<tr><td colspan="6" class="meta">No se pudo cargar el reporte: ${escapeHtml(err.message)}</td></tr>`;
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
    body.innerHTML = '<tr><td colspan="6" class="meta">No hay visitas enviadas con estos filtros.</td></tr>';
    return;
  }
  let shown = 0;
  const html = [];
  for (const v of visits.values()) {
    if (shown >= DETALLE_SCREEN_LIMIT) break;
    const r = v.first;
    const start = prParts(r.arrival_photo_at || r.visit_started_at);
    const end = prParts(r.visit_submitted_at);
    html.push(`<tr class="detalle-visit"><th colspan="6" scope="rowgroup">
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
        <td>${escapeHtml(row.sku_name || '')}${row.corrected_by_admin ? ' <span class="detalle-tag">corregido</span>' : ''}</td>
        ${row.no_se_compra
          ? '<td class="num detalle-nsc" colspan="2">No se compra</td>'
          : `<td class="num">${row.cajas_puestas}</td>
        <td class="num ${row.cajas_faltaron ? 'skr-f' : ''}">${row.cajas_faltaron}</td>`}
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
    ['Código SKU', r => r.sku_code], ['SKU', r => r.sku_name],
    ['No se compra', r => (r.no_se_compra ? 'Sí' : 'No')],
    ['Cajas puestas', r => r.cajas_puestas ?? ''], ['Cajas para ordenar', r => r.cajas_faltaron ?? ''],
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
// ═══ REAL-TIME NOTIFICATIONS (WebSocket) ══════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════

let notificationState = {
  ws: null,
  connected: false,
  reconnectAttempts: 0,
  maxReconnectAttempts: 10,
  reconnectDelay: 2000,
  lastEventId: null,
  notifications: [],  // All notifications
  unreadCounts: {},   // { routeId: count }
  routes: [],         // Route list for display
  isLoading: false,   // Guard against concurrent loads
};

/**
 * Initialize WebSocket connection for real-time notifications.
 * Called when admin navigates to route-history page.
 */
function initNotificationWebSocket() {
  if (getUserRole() !== 'admin') return;
  if (notificationState.ws && notificationState.connected) return;

  const token = getToken();
  if (!token) return;

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = window.location.host;
  let wsUrl = `${protocol}//${host}/api/notifications/ws?token=${token}`;

  if (notificationState.lastEventId) {
    wsUrl += `&last_event_id=${notificationState.lastEventId}`;
  }

  try {
    notificationState.ws = new WebSocket(wsUrl);

    notificationState.ws.onopen = () => {
      notificationState.connected = true;
      notificationState.reconnectAttempts = 0;
      updateWsStatus('connected');
      console.log('WebSocket connected for notifications');
    };

    notificationState.ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        handleWebSocketMessage(message);
      } catch (e) {
        console.error('Error parsing WebSocket message:', e);
      }
    };

    notificationState.ws.onclose = (event) => {
      notificationState.connected = false;
      updateWsStatus('disconnected');
      console.log('WebSocket disconnected:', event.code, event.reason);

      // Attempt reconnection
      if (notificationState.reconnectAttempts < notificationState.maxReconnectAttempts) {
        const delay = notificationState.reconnectDelay * Math.pow(1.5, notificationState.reconnectAttempts);
        notificationState.reconnectAttempts++;
        console.log(`Reconnecting in ${delay}ms (attempt ${notificationState.reconnectAttempts})`);
        setTimeout(initNotificationWebSocket, delay);
      }
    };

    notificationState.ws.onerror = (error) => {
      console.error('WebSocket error:', error);
      updateWsStatus('error');
    };

  } catch (e) {
    console.error('Failed to create WebSocket:', e);
    updateWsStatus('error');
  }
}

function closeNotificationWebSocket() {
  if (notificationState.ws) {
    notificationState.ws.close();
    notificationState.ws = null;
    notificationState.connected = false;
  }
}

function updateWsStatus(status) {
  const statusEl = document.getElementById('ws-status');
  if (!statusEl) return;

  switch (status) {
    case 'connected':
      statusEl.textContent = '● Conectado';
      statusEl.className = 'ws-status connected';
      break;
    case 'disconnected':
      statusEl.textContent = '○ Desconectado';
      statusEl.className = 'ws-status disconnected';
      break;
    case 'error':
      statusEl.textContent = '✕ Error';
      statusEl.className = 'ws-status error';
      break;
    default:
      statusEl.textContent = '◌ Conectando...';
      statusEl.className = 'ws-status connecting';
  }
}

function handleWebSocketMessage(message) {
  switch (message.type) {
    case 'connected':
      console.log('WebSocket auth confirmed:', message.data);
      break;

    case 'notification':
      handleNewNotification(message.data);
      break;

    case 'sync':
      handleSyncNotifications(message.data);
      break;

    case 'pong':
      // Keepalive response
      break;

    case 'error':
      console.error('WebSocket error from server:', message.data?.message);
      break;
  }
}

function handleNewNotification(notification) {
  // Add to local state
  notificationState.notifications.unshift(notification);
  notificationState.lastEventId = notification.id;

  // Update unread count for route
  const routeId = notification.route_id || 'unassigned';
  notificationState.unreadCounts[routeId] = (notificationState.unreadCounts[routeId] || 0) + 1;

  // Update UI
  renderNotificationInPanel(notification);
  updateUnreadBadges();

  // Show toast and play sound
  showNotificationToast(notification);
  playNotificationSound();
}

function handleSyncNotifications(data) {
  const notifications = data.notifications || [];
  console.log(`Syncing ${notifications.length} missed notifications`);

  // Add to local state (oldest first to maintain order)
  notifications.reverse().forEach(n => {
    if (!notificationState.notifications.find(existing => existing.id === n.id)) {
      notificationState.notifications.unshift(n);
      if (n.id > (notificationState.lastEventId || 0)) {
        notificationState.lastEventId = n.id;
      }
    }
  });

  // Only re-render if user is on the route-history page
  const pageEl = document.getElementById('page-route-history');
  if (pageEl && pageEl.classList.contains('active')) {
    renderAllNotificationPanels();
    updateUnreadBadges();
  }
}

function showNotificationToast(notification) {
  const summary = notification.summary_data ? JSON.parse(notification.summary_data) : {};
  const msg = `✓ ${notification.merchandiser_name} completó visita en ${notification.store_name}`;

  // Create enhanced toast
  const el = document.createElement('div');
  el.className = 'toast notification-toast';
  el.innerHTML = `
    <div class="toast-icon">📋</div>
    <div class="toast-content">
      <div class="toast-title">Nueva Visita Completada</div>
      <div class="toast-body">${notification.store_name}</div>
      <div class="toast-meta">${notification.merchandiser_name} · ${notification.route_name || 'Sin ruta'}</div>
    </div>
  `;
  el.onclick = () => {
    el.remove();
    showVisitDetail(notification.visit_id);
  };
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

function playNotificationSound() {
  // Simple beep using Web Audio API
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.frequency.value = 800;
    oscillator.type = 'sine';
    gain.gain.value = 0.1;
    oscillator.start();
    oscillator.stop(ctx.currentTime + 0.1);
  } catch (e) {
    // Audio not supported
  }
}

// ── Notification Panel Rendering ──────────────────────────────────────────

async function loadNotificationPanels() {
  const grid = document.getElementById('route-notification-grid');
  if (!grid) return;

  // Prevent concurrent loads - abort if already loading
  if (notificationState.isLoading) {
    console.log('loadNotificationPanels already in progress, skipping');
    return;
  }
  notificationState.isLoading = true;

  grid.innerHTML = '<p class="meta">Cargando rutas...</p>';

  try {
    // Load routes and notification counts
    const [routes, countsData] = await Promise.all([
      apiGet('/routes/'),
      apiGet('/notifications/counts'),
    ]);

    // Guard: check if we're still on the route-history page
    const pageEl = document.getElementById('page-route-history');
    if (!pageEl || !pageEl.classList.contains('active')) {
      console.log('User navigated away during load, aborting');
      notificationState.isLoading = false;
      return;
    }

    notificationState.routes = routes;

    // Store unread counts
    countsData.by_route?.forEach(rc => {
      notificationState.unreadCounts[rc.route_id || 'unassigned'] = rc.unread_count;
    });

    // Filter to only show Norte route
    const norteRoute = routes.find(r => r.name === 'Norte');
    const filteredRoutes = norteRoute ? [norteRoute] : routes.slice(0, 1);
    notificationState.routes = filteredRoutes;

    // Render single Norte panel
    grid.innerHTML = filteredRoutes.map(r => `
      <div class="notification-panel notification-panel-single" id="notification-panel-${r.id}">
        <div class="notification-panel-header">
          <div class="panel-route-name">${r.name}</div>
          <span class="notification-badge" id="badge-${r.id}" style="display:none;">0</span>
        </div>
        <div class="notification-panel-actions">
          <button class="btn btn-xs" onclick="markRouteNotificationsRead(${r.id})">Marcar leídas</button>
        </div>
        <div class="notification-list" id="notification-list-${r.id}">
          <p class="meta">Cargando...</p>
        </div>
      </div>
    `).join('');

    // Load notifications for each route
    await loadAllRouteNotifications();

    // Update badges
    updateUnreadBadges();

    // Initialize WebSocket for notifications
    initNotificationWebSocket();

    // Initialize route chat
    initRouteChat();

  } catch (err) {
    console.error('Error loading notification panels:', err);
    grid.innerHTML = '<p class="meta" style="color:var(--danger);">Error cargando notificaciones.</p>';
  } finally {
    notificationState.isLoading = false;
  }
}

async function loadAllRouteNotifications() {
  // Load recent notifications (both read and unread to preserve history)
  try {
    const notifications = await apiGet('/notifications/?limit=100');
    notificationState.notifications = notifications;

    if (notifications.length > 0) {
      notificationState.lastEventId = Math.max(...notifications.map(n => n.id));
    }

    renderAllNotificationPanels();
  } catch (err) {
    console.error('Error loading notifications:', err);
    // Re-render panels with empty state rather than leaving "Cargando..."
    notificationState.notifications = [];
    renderAllNotificationPanels();
  }
}

function renderAllNotificationPanels() {
  // Safety check: don't render if routes array is empty
  if (!notificationState.routes || notificationState.routes.length === 0) {
    console.warn('No routes available for rendering notification panels');
    return;
  }

  // Group notifications by route
  const byRoute = {};

  notificationState.notifications.forEach(n => {
    const key = n.route_id || 'unassigned';
    if (!byRoute[key]) byRoute[key] = [];
    byRoute[key].push(n);
  });

  // Render each route's notifications (Norte only)
  notificationState.routes.forEach(r => {
    const notifications = byRoute[r.id] || [];
    renderNotificationList(r.id, notifications);
  });
}

function renderNotificationList(routeId, notifications) {
  const listEl = document.getElementById(`notification-list-${routeId}`);
  if (!listEl) {
    // DOM element not found - may occur during rapid tab switching
    console.warn(`notification-list-${routeId} not found, skipping render`);
    return;
  }

  if (notifications.length === 0) {
    listEl.innerHTML = '<p class="meta notification-empty">Sin notificaciones nuevas</p>';
    return;
  }

  listEl.innerHTML = notifications.slice(0, 20).map(n => renderNotificationItem(n)).join('');
}

function renderNotificationItem(n) {
  const summary = n.summary_data ? JSON.parse(n.summary_data) : {};
  const time = n.event_time ? formatTimeAgo(new Date(n.event_time)) : '';
  const isNew = !n.is_read;

  return `
    <div class="notification-item ${isNew ? 'unread' : ''}" data-notification-id="${n.id}" onclick="viewNotification(${n.id}, ${n.visit_id})">
      <div class="notification-item-header">
        <span class="notification-store">${n.store_name}</span>
        <span class="notification-time">${time}</span>
      </div>
      <div class="notification-merchandiser">${n.merchandiser_name}</div>
      <div class="notification-summary">
        ${summary.photo_count ? `📷 ${summary.photo_count}` : ''}
        ${summary.sku_actions_count ? `· 📦 ${summary.sku_actions_count} SKUs` : ''}
      </div>
    </div>
  `;
}

function renderNotificationInPanel(notification) {
  const routeId = notification.route_id || 'unassigned';
  const listEl = document.getElementById(`notification-list-${routeId}`);
  if (!listEl) return;

  // Remove empty message if present
  const emptyMsg = listEl.querySelector('.notification-empty');
  if (emptyMsg) emptyMsg.remove();

  // Insert at top with animation
  const html = renderNotificationItem(notification);
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  const newItem = wrapper.firstElementChild;
  newItem.classList.add('notification-new');

  listEl.insertBefore(newItem, listEl.firstChild);

  // Remove animation class after animation
  setTimeout(() => newItem.classList.remove('notification-new'), 500);
}

function updateUnreadBadges() {
  let totalUnread = 0;

  // Update each route badge (Norte only)
  notificationState.routes.forEach(r => {
    const count = notificationState.unreadCounts[r.id] || 0;
    totalUnread += count;
    const badge = document.getElementById(`badge-${r.id}`);
    if (badge) {
      badge.textContent = count;
      badge.style.display = count > 0 ? 'inline-flex' : 'none';
    }
  });

  // Update total badge
  const totalBadge = document.getElementById('total-unread-badge');
  const markAllBtn = document.getElementById('btn-mark-all-read');
  if (totalBadge) {
    totalBadge.textContent = `${totalUnread} nueva${totalUnread !== 1 ? 's' : ''}`;
    totalBadge.style.display = totalUnread > 0 ? 'inline-flex' : 'none';
  }
  if (markAllBtn) {
    markAllBtn.style.display = totalUnread > 0 ? 'inline-block' : 'none';
  }
}

// ── Notification Actions ──────────────────────────────────────────────────

async function viewNotification(notificationId, visitId) {
  // Mark as read
  try {
    await apiPost('/notifications/mark-read', { notification_ids: [notificationId] });

    // Update local state
    const notification = notificationState.notifications.find(n => n.id === notificationId);
    if (notification && !notification.is_read) {
      notification.is_read = true;
      const routeId = notification.route_id || 'unassigned';
      notificationState.unreadCounts[routeId] = Math.max(0, (notificationState.unreadCounts[routeId] || 0) - 1);
      updateUnreadBadges();

      // Update UI
      const item = document.querySelector(`[data-notification-id="${notificationId}"]`);
      if (item) item.classList.remove('unread');
    }
  } catch (e) {
    // Continue even if mark-read fails
  }

  // Show visit detail
  showVisitDetail(visitId);
}

async function markRouteNotificationsRead(routeId) {
  try {
    const url = routeId !== null
      ? `/notifications/mark-all-read?route_id=${routeId}`
      : '/notifications/mark-all-read';
    await apiPost(url, {});

    // Update local state
    const key = routeId || 'unassigned';
    notificationState.notifications.forEach(n => {
      if ((n.route_id || 'unassigned') === key) {
        n.is_read = true;
      }
    });
    notificationState.unreadCounts[key] = 0;

    // Update UI
    const listEl = document.getElementById(`notification-list-${key}`);
    if (listEl) {
      listEl.querySelectorAll('.notification-item').forEach(el => {
        el.classList.remove('unread');
      });
    }

    updateUnreadBadges();
    toast('Notificaciones marcadas como leídas');
  } catch (e) {
    toast('Error al marcar notificaciones');
  }
}

async function markAllNotificationsRead() {
  try {
    await apiPost('/notifications/mark-all-read', {});

    // Update local state
    notificationState.notifications.forEach(n => n.is_read = true);
    Object.keys(notificationState.unreadCounts).forEach(k => {
      notificationState.unreadCounts[k] = 0;
    });

    // Update UI
    document.querySelectorAll('.notification-item').forEach(el => {
      el.classList.remove('unread');
    });

    updateUnreadBadges();
    toast('Todas las notificaciones marcadas como leídas');
  } catch (e) {
    toast('Error al marcar notificaciones');
  }
}

// ── Utility Functions ─────────────────────────────────────────────────────

function formatTimeAgo(date) {
  const now = new Date();
  const diff = Math.floor((now - date) / 1000);

  if (diff < 60) return 'ahora';
  if (diff < 3600) return `hace ${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `hace ${Math.floor(diff / 3600)}h`;
  return date.toLocaleDateString();
}

// ══════════════════════════════════════════════════════════════════════════
// ═══ ROUTE CHAT (Real-time messaging) ═════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════

/**
 * Chat state management for route chat panel
 */
let chatState = {
  ws: null,
  connected: false,
  routeId: null,  // Current route ID (Norte)
  messages: [],
  lastMessageId: null,
  taggedReference: null,  // Reference to attach to next message
  reconnectAttempts: 0,
  maxReconnectAttempts: 5,
};

/**
 * Initialize chat WebSocket when user navigates to Por Ruta page
 */
function initChatWebSocket(routeId) {
  if (getUserRole() !== 'admin') return;
  if (chatState.ws && chatState.connected && chatState.routeId === routeId) return;

  // Disconnect previous if different route
  if (chatState.ws && chatState.routeId !== routeId) {
    closeChatWebSocket();
  }

  chatState.routeId = routeId;

  const token = getToken();
  if (!token) return;

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = window.location.host;
  let wsUrl = `${protocol}//${host}/api/chat/ws/${routeId}?token=${token}`;

  if (chatState.lastMessageId) {
    wsUrl += `&last_message_id=${chatState.lastMessageId}`;
  }

  try {
    chatState.ws = new WebSocket(wsUrl);

    chatState.ws.onopen = () => {
      chatState.connected = true;
      chatState.reconnectAttempts = 0;
      updateChatWsStatus('connected', 'Conectado');
      console.log(`Chat WebSocket connected for route ${routeId}`);
    };

    chatState.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        handleChatWebSocketMessage(msg);
      } catch (e) {
        console.error('Error parsing chat WebSocket message:', e);
      }
    };

    chatState.ws.onclose = (event) => {
      chatState.connected = false;
      updateChatWsStatus('disconnected', 'Desconectado');
      console.log('Chat WebSocket closed:', event.code, event.reason);

      // Auto-reconnect if not intentional close
      if (event.code !== 1000 && chatState.reconnectAttempts < chatState.maxReconnectAttempts) {
        const delay = Math.min(1000 * Math.pow(2, chatState.reconnectAttempts), 30000);
        chatState.reconnectAttempts++;
        setTimeout(() => {
          if (document.getElementById('page-route-history')?.classList.contains('active')) {
            initChatWebSocket(routeId);
          }
        }, delay);
      }
    };

    chatState.ws.onerror = (error) => {
      console.error('Chat WebSocket error:', error);
      updateChatWsStatus('error', 'Error');
    };

  } catch (e) {
    console.error('Failed to create chat WebSocket:', e);
  }
}

function closeChatWebSocket() {
  if (chatState.ws) {
    chatState.ws.close(1000, 'User navigated away');
    chatState.ws = null;
  }
  chatState.connected = false;
}

function updateChatWsStatus(status, text) {
  const statusEl = document.getElementById('chat-ws-status');
  if (statusEl) {
    statusEl.textContent = text;
    statusEl.className = 'chat-ws-status ' + status;
  }
}

/**
 * Handle incoming WebSocket messages
 */
function handleChatWebSocketMessage(msg) {
  switch (msg.type) {
    case 'connected':
      console.log('Chat connected:', msg.data);
      break;

    case 'chat_message':
      handleIncomingChatMessage(msg.data);
      break;

    case 'chat_sync':
      // Sync missed messages on reconnect
      if (msg.data.messages && msg.data.messages.length > 0) {
        msg.data.messages.forEach(m => {
          if (!chatState.messages.find(existing => existing.id === m.id)) {
            chatState.messages.push(m);
          }
        });
        chatState.messages.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
        renderChatMessages();
      }
      break;

    case 'pong':
      // Keepalive response
      break;

    default:
      console.log('Unknown chat message type:', msg.type);
  }
}

/**
 * Handle incoming chat message
 */
function handleIncomingChatMessage(message) {
  // Add to state
  chatState.messages.push(message);
  chatState.lastMessageId = message.id;

  // Render the new message
  renderNewChatMessage(message);

  // Mark as read if from other user
  const currentUserId = getUserId();
  if (message.sender_user_id !== currentUserId) {
    markChatMessagesRead([message.id]);
  }
}

/**
 * Load chat messages for current route
 */
async function loadChatMessages(routeId) {
  try {
    const messages = await apiGet(`/chat/routes/${routeId}/messages?limit=50`);
    chatState.messages = messages.reverse();  // API returns newest first
    if (messages.length > 0) {
      chatState.lastMessageId = Math.max(...messages.map(m => m.id));
    }
    renderChatMessages();
  } catch (e) {
    console.error('Error loading chat messages:', e);
  }
}

/**
 * Render all chat messages
 */
function renderChatMessages() {
  const container = document.getElementById('chat-messages');
  if (!container) return;

  const currentUserId = getUserId();

  if (chatState.messages.length === 0) {
    container.innerHTML = `
      <div class="chat-empty-state">
        <p>No hay mensajes aún</p>
        <p class="meta">Los mensajes aparecerán aquí en tiempo real</p>
      </div>
    `;
    return;
  }

  let html = '';
  let lastDate = null;

  chatState.messages.forEach(msg => {
    const msgDate = new Date(msg.created_at).toLocaleDateString();
    if (msgDate !== lastDate) {
      html += `<div class="chat-date-separator"><span>${msgDate}</span></div>`;
      lastDate = msgDate;
    }
    html += renderChatMessage(msg, currentUserId);
  });

  container.innerHTML = html;

  // Scroll to bottom
  container.scrollTop = container.scrollHeight;
}

/**
 * Render a single chat message
 */
function renderChatMessage(msg, currentUserId) {
  const isSent = msg.sender_user_id === currentUserId;
  const time = new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  let referenceHtml = '';
  if (msg.message_type === 'TAGGED_REFERENCE' && msg.ref_photo_url) {
    referenceHtml = `
      <div class="chat-message-reference" onclick="navigateToTaggedPhoto(${msg.ref_visit_id}, '${msg.ref_gondola_group_id || ''}', '${msg.ref_photo_type || ''}')">
        <div class="reference-preview-row">
          <img class="reference-preview-thumbnail" src="${msg.ref_photo_url}" alt="Reference">
          <div class="reference-preview-info">
            <span class="reference-preview-store">${msg.ref_store_name || 'Tienda'}</span>
            <span class="reference-preview-meta">${msg.ref_photo_type || 'Photo'}</span>
            <span class="reference-preview-badge">${msg.ref_photo_type === 'BEFORE' ? 'Antes' : 'Después'}</span>
          </div>
        </div>
      </div>
    `;
  }

  // Handle annotated reference messages
  if (msg.message_type === 'ANNOTATED_REFERENCE') {
    const previewUrl = msg.ref_annotation_preview_url || msg.ref_photo_url;
    referenceHtml = `
      <div class="chat-message-annotation" onclick="navigateToTaggedPhoto(${msg.ref_visit_id}, '${msg.ref_gondola_group_id || ''}', '${msg.ref_photo_type || ''}')">
        <div class="annotation-image-container">
          <img class="annotation-image" src="${previewUrl}" alt="Imagen anotada">
          <span class="annotation-badge">${msg.ref_photo_type === 'BEFORE' ? 'ANTES' : 'DESPUÉS'}</span>
        </div>
        <div class="annotation-meta">
          <strong>${msg.ref_store_name || 'Tienda'}</strong>
        </div>
      </div>
    `;
  }

  return `
    <div class="chat-message ${isSent ? 'sent' : 'received'}" data-message-id="${msg.id}">
      ${!isSent ? `<div class="chat-message-sender">${msg.sender_name || 'Usuario'}</div>` : ''}
      <div class="chat-message-bubble">
        ${referenceHtml}
        ${escapeHtml(msg.text)}
      </div>
      <div class="chat-message-meta">${time}</div>
    </div>
  `;
}

/**
 * Render a new message (append to list)
 */
function renderNewChatMessage(msg) {
  const container = document.getElementById('chat-messages');
  if (!container) return;

  // Remove empty state if present
  const emptyState = container.querySelector('.chat-empty-state');
  if (emptyState) emptyState.remove();

  const currentUserId = getUserId();
  const html = renderChatMessage(msg, currentUserId);

  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  const newEl = wrapper.firstElementChild;

  container.appendChild(newEl);

  // Scroll to bottom
  container.scrollTop = container.scrollHeight;
}

/**
 * Send a chat message
 */
async function sendChatMessage() {
  const input = document.getElementById('chat-input');
  const text = input?.value?.trim();

  if (!text) return;
  if (!chatState.routeId) {
    toast('No hay ruta seleccionada');
    return;
  }

  const messageData = {
    route_id: chatState.routeId,
    text: text,
    message_type: chatState.taggedReference ? 'TAGGED_REFERENCE' : 'TEXT',
  };

  if (chatState.taggedReference) {
    messageData.reference = chatState.taggedReference;
  }

  // Send via WebSocket if connected, otherwise via REST
  if (chatState.ws && chatState.connected) {
    chatState.ws.send(JSON.stringify({
      type: 'send_message',
      data: messageData
    }));
    // Clear input immediately (message will appear via WebSocket)
    input.value = '';
    clearTaggedReference();
  } else {
    // Fallback to REST API
    try {
      const response = await apiPost(`/chat/routes/${chatState.routeId}/messages`, messageData);
      input.value = '';
      clearTaggedReference();
      // Manually add message to state and render
      handleIncomingChatMessage(response);
    } catch (e) {
      toast('Error al enviar mensaje');
    }
  }
}

/**
 * Mark messages as read
 */
async function markChatMessagesRead(messageIds) {
  if (!chatState.routeId || messageIds.length === 0) return;

  if (chatState.ws && chatState.connected) {
    chatState.ws.send(JSON.stringify({
      type: 'mark_read',
      data: { message_ids: messageIds }
    }));
  } else {
    try {
      await apiPost(`/chat/routes/${chatState.routeId}/messages/mark-read`, {
        message_ids: messageIds
      });
    } catch (e) {
      // Ignore errors
    }
  }
}

// ── Tagged Reference (Image Tagging) ──────────────────────────────────────

/**
 * Set a tagged reference to attach to the next message
 * Called from the Visit Detail view when user clicks "Comentar en chat"
 */
function setTaggedReference(reference) {
  chatState.taggedReference = reference;

  // Show reference preview in composer
  const previewEl = document.getElementById('chat-reference-preview');
  const thumbnailEl = document.getElementById('reference-thumbnail');
  const storeEl = document.getElementById('reference-store');
  const metaEl = document.getElementById('reference-meta');

  if (previewEl && thumbnailEl && storeEl && metaEl) {
    thumbnailEl.src = reference.photo_url || '';
    storeEl.textContent = reference.store_name || 'Tienda';
    metaEl.textContent = `${reference.photo_type === 'BEFORE' ? 'Foto Antes' : 'Foto Después'}`;
    previewEl.style.display = 'block';
  }

  // Focus on chat input
  const input = document.getElementById('chat-input');
  if (input) input.focus();
}

/**
 * Remove the tagged reference from the composer
 */
function removeTaggedReference() {
  clearTaggedReference();
}

function clearTaggedReference() {
  chatState.taggedReference = null;
  const previewEl = document.getElementById('chat-reference-preview');
  if (previewEl) previewEl.style.display = 'none';
}

/**
 * Navigate to a tagged photo in visit detail
 */
function navigateToTaggedPhoto(visitId, gondolaGroupId, photoType) {
  // Show visit detail and scroll to the specific photo
  showVisitDetail(visitId, gondolaGroupId, photoType);
}

/**
 * Called from Visit Detail when user clicks "Comentar en chat" on an image
 */
function commentOnImage(visitId, storeId, storeName, photoId, photoType, gondolaGroupId, photoUrl, capturedAt) {
  const reference = {
    visit_id: visitId,
    store_id: storeId,
    store_name: storeName,
    photo_id: photoId,
    photo_type: photoType,
    gondola_group_id: gondolaGroupId,
    photo_url: photoUrl,
    captured_at: capturedAt,
  };

  setTaggedReference(reference);

  // Navigate back to Por Ruta page
  navigateTo('route-history');

  toast('Referencia agregada. Escribe tu mensaje.');
}

// ── Chat Initialization ───────────────────────────────────────────────────

/**
 * Initialize chat when loading route history page
 */
function initRouteChat() {
  // Find Norte route ID from notification state
  const norteRoute = notificationState.routes?.find(r => r.name === 'Norte');
  if (!norteRoute) {
    console.log('Norte route not found, cannot initialize chat');
    return;
  }

  chatState.routeId = norteRoute.id;

  // Load existing messages
  loadChatMessages(norteRoute.id);

  // Connect WebSocket
  initChatWebSocket(norteRoute.id);

  // Setup input handling
  setupChatInput();
}

/**
 * Setup chat input event handlers
 */
function setupChatInput() {
  const input = document.getElementById('chat-input');
  if (!input) return;

  // Send on Enter (but not Shift+Enter)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChatMessage();
    }
  });

  // Auto-resize textarea
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 100) + 'px';
  });
}

/**
 * Utility: Get current user ID from auth
 */
function getUserId() {
  try {
    const auth = JSON.parse(localStorage.getItem('auth') || '{}');
    return auth.user_id;
  } catch {
    return null;
  }
}

/**
 * Utility: Escape HTML to prevent XSS
 */
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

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
async function loadMerchandiserChatPage() {
  if (getUserRole() === 'admin') return;

  // Find the merchandiser's assigned route
  try {
    const myRoute = await apiGet('/routes/my-route');

    if (!myRoute) {
      const container = document.getElementById('merch-chat-messages');
      if (container) {
        container.innerHTML = `
          <div class="chat-empty-state">
            <p>No tienes una ruta asignada</p>
            <p class="meta">Contacta a tu supervisor para ser asignado a una ruta</p>
          </div>
        `;
      }
      updateMerchChatWsStatus('', 'Sin ruta');
      return;
    }

    merchChatState.routeId = myRoute.id;

    // Update header
    const header = document.querySelector('.chat-page-header h2');
    if (header) header.textContent = `Chat - Ruta ${myRoute.name}`;

    // Load existing messages
    await loadMerchChatMessages(myRoute.id);

    // Connect WebSocket
    initMerchChatWebSocket(myRoute.id);

    // Setup input handlers
    setupMerchChatInput();

  } catch (e) {
    console.error('Error loading merchandiser chat:', e);
  }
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

  // Mark as read if from other user
  const currentUserId = getUserId();
  if (message.sender_user_id !== currentUserId) {
    markMerchChatMessagesRead([message.id]);
  }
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

function renderMerchChatMessage(msg, currentUserId) {
  const isSent = msg.sender_user_id === currentUserId;
  const time = new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  let referenceHtml = '';
  if (msg.message_type === 'TAGGED_REFERENCE' && msg.ref_photo_url) {
    referenceHtml = `
      <div class="chat-message-reference" onclick="navigateToTaggedPhotoMerch(${msg.ref_visit_id}, '${msg.ref_gondola_group_id || ''}', '${msg.ref_photo_type || ''}')">
        <div class="reference-preview-row">
          <img class="reference-preview-thumbnail" src="${msg.ref_photo_url}" alt="Reference">
          <div class="reference-preview-info">
            <span class="reference-preview-store">${msg.ref_store_name || 'Tienda'}</span>
            <span class="reference-preview-meta">${msg.ref_photo_type || 'Photo'}</span>
            <span class="reference-preview-badge">${msg.ref_photo_type === 'BEFORE' ? 'Antes' : 'Después'}</span>
          </div>
        </div>
      </div>
    `;
  }

  // Handle annotated reference messages
  if (msg.message_type === 'ANNOTATED_REFERENCE') {
    const previewUrl = msg.ref_annotation_preview_url || msg.ref_photo_url;
    referenceHtml = `
      <div class="chat-message-annotation" onclick="navigateToTaggedPhotoMerch(${msg.ref_visit_id}, '${msg.ref_gondola_group_id || ''}', '${msg.ref_photo_type || ''}')">
        <div class="annotation-image-container">
          <img class="annotation-image" src="${previewUrl}" alt="Imagen anotada">
          <span class="annotation-badge">${msg.ref_photo_type === 'BEFORE' ? 'ANTES' : 'DESPUÉS'}</span>
        </div>
        <div class="annotation-meta">
          <strong>${msg.ref_store_name || 'Tienda'}</strong>
        </div>
      </div>
    `;
  }

  return `
    <div class="chat-message ${isSent ? 'sent' : 'received'}" data-message-id="${msg.id}">
      ${!isSent ? `<div class="chat-message-sender">${msg.sender_name || 'Supervisor'}</div>` : ''}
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
    clearMerchTaggedReference();
  } else {
    try {
      const response = await apiPost(`/chat/routes/${merchChatState.routeId}/messages`, messageData);
      input.value = '';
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
  const storeEl = document.getElementById('merch-reference-store');
  const metaEl = document.getElementById('merch-reference-meta');

  if (previewEl && thumbnailEl && storeEl && metaEl) {
    thumbnailEl.src = reference.photo_url || '';
    storeEl.textContent = reference.store_name || 'Tienda';
    metaEl.textContent = `${reference.photo_type === 'BEFORE' ? 'Foto Antes' : 'Foto Después'}`;
    previewEl.style.display = 'block';
  }

  const input = document.getElementById('merch-chat-input');
  if (input) input.focus();
}

function removeMerchTaggedReference() {
  clearMerchTaggedReference();
}

function clearMerchTaggedReference() {
  merchChatState.taggedReference = null;
  const previewEl = document.getElementById('merch-chat-reference-preview');
  if (previewEl) previewEl.style.display = 'none';
}

function navigateToTaggedPhotoMerch(visitId, gondolaGroupId, photoType) {
  // For merchandisers, we could show a simple photo modal or navigate to history
  toast('Ver foto en detalles de visita');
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
    newInput.style.height = Math.min(newInput.scrollHeight, 100) + 'px';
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
  document.getElementById('annotation-photo-type').textContent = photoData.photoType;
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

    toast('Anotación enviada al chat');
    closeModal('modal-annotation-share');
    closeAnnotationEditor();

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
  if (!visitState.visitId) return;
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
  if (!visitState.visitId) return;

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
  enterSegment(workflowState.currentSegment || 'produce');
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
  skuReport = { filter: 'all', query: '', bySegment: {} };
}

function currentSkuReport() {
  return skuReport.bySegment[workflowState.currentSegment];
}

function getSkuReportSummary() {
  return apiGet(`/visits/${visitState.visitId}/sku-report/summary`);
}

// counts[skuId] = { p, f }: both null until the SKU is registered (0 is a real entry).
async function loadSkuReport(segment, visitId = visitState.visitId) {
  const data = await apiGet(`/visits/${visitId}/sku-report?segment=${segment}`);
  return {
    skus: data.skus,
    editable: data.editable,
    counts: Object.fromEntries(data.skus.map(s => [s.id, { p: s.cajas_puestas, f: s.cajas_faltaron }])),
    notBought: new Set(data.skus.filter(s => s.no_se_compra).map(s => s.id)),
    pairs: data.pairs,
    dirty: false,
  };
}

// The section's report, loading it if needed (shared by the camera that opens on entering a section).
function ensureSkuReport(segment) {
  if (skuReport.bySegment[segment]) return Promise.resolve(skuReport.bySegment[segment]);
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

// Photo gate: before any counting, every SKU needs a foto antes (a góndola) or a "No se compra" mark.
function unclassifiedSkus(report) {
  return report.skus.filter(s => !isNotBought(report, s.id) && !pairOfSku(report, s.id));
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
    return { sku_id: sku.id, cajas_puestas: c.p, cajas_faltaron: c.f };
  });
}

async function saveDirtySkuReports() {
  for (const [segment, report] of Object.entries(skuReport.bySegment)) {
    if (!report.dirty) continue;
    report.dirty = false;
    try {
      await apiPut(`/visits/${visitState.visitId}/sku-report`, { segment, items: skuReportItems(report) });
    } catch (err) {
      report.dirty = true;
      throw err;
    }
  }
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
  const pendingSkus = report.skus.filter(s => !isSkuComplete(report, s.id));
  const pending = pendingSkus.length;
  if (pending > 0) {
    const need = step => pendingSkus.filter(s => skuMissingSteps(report, s.id).includes(step)).length;
    const parts = [
      need('conteo') && `${need('conteo')} sin conteo`,
      need('foto antes') && `${need('foto antes')} sin góndola (foto antes)`,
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

  document.getElementById('skr-tot-p').textContent = totP;
  document.getElementById('skr-tot-f').textContent = totF;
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
  renderPhotoPairs(report);
  document.querySelector('.skr').classList.toggle('is-gated', skuReport.gated);
  renderPhotoGate(report, pendingPhoto);
  if (skuReport.gated) {
    listEl.innerHTML = '';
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
    listEl.innerHTML = report.pairs.map(pair => renderGondola(pair, report, visibleIds)).join('') +
      (notBought.length ? `
        <section class="gnd gnd-nsc" aria-label="No se compra">
          <div class="gnd-head"><div><div class="gnd-title">No se compra</div>
            <div class="gnd-sub">Aprobados, pero la tienda no los compra</div></div></div>
          <div class="gnd-skus">${notBought.map(sku => renderSkuCard(sku, report)).join('')}</div>
        </section>` : '');
  }

  if (focusKey) listEl.querySelector(`[data-focus-key="${focusKey}"]`)?.focus();
}

function renderPhotoGate(report, pendingPhoto) {
  const el = document.getElementById('skr-gate');
  if (!pendingPhoto.length) { el.innerHTML = ''; return; }
  const total = report.skus.length;
  const done = total - pendingPhoto.length;
  const nsc = report.skus.filter(s => isNotBought(report, s.id)).length;
  el.innerHTML = `
    <section class="skr-gate-card" aria-labelledby="skr-gate-title">
      <div class="skr-gate-step">Paso 1 de 2 · Fotos antes</div>
      <h3 id="skr-gate-title">Fotografíe cada góndola antes de trabajar</h3>
      <p>Tome una foto y marque los SKUs que aparecen en ella. Si un SKU está aprobado pero la tienda no lo compra,
        márquelo <b>No se compra</b> en la misma lista. Repita hasta cubrir todos los SKUs.</p>
      <div class="skr-gate-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}"
        aria-label="SKUs listos"><span style="width:${total ? (done / total) * 100 : 0}%"></span></div>
      <div class="skr-gate-count"><b>${done} de ${total}</b> SKUs listos${nsc ? ` · ${nsc} no se compra${nsc === 1 ? '' : 'n'}` : ''}</div>
      <button type="button" class="skr-save is-ready skr-gate-cta" onclick="startPhotoPair()">${SKR_ICON_CAMERA} Tomar foto antes</button>
      <div class="skr-gate-left"><b>Faltan ${pendingPhoto.length}:</b> ${pendingPhoto.map(s => escapeHtml(s.name)).join(' · ')}</div>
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
          ${allCounted ? '' : '<p class="skr-pair-hint">Registre las cajas de todos los SKUs de esta góndola para tomar la foto después.</p>'}`}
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
        <button type="button" class="skr-zero" onclick="setNoSeCompra(${sku.id}, false)">Deshacer</button>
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
          ${pack ? `<div class="skr-pack">${pack}</div>` : ''}
          ${registered ? '' : '<div class="skr-pending-label">Falta registrar cajas</div>'}
        </div>
        ${status}
      </div>
      <div class="skr-steppers">
        ${stepper('p', 'Cajas puestas', 'Restar caja puesta', 'Sumar caja puesta')}
        ${stepper('f', 'Cajas para ordenar', 'Restar caja para ordenar', 'Sumar caja para ordenar')}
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

function pairPhotoForm(file) {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('file_modified_at', String(file.lastModified || ''));
  formData.append('latitude', visitState.gps.lat || '');
  formData.append('longitude', visitState.gps.lng || '');
  formData.append('gps_accuracy', visitState.gps.accuracy || '');
  return formData;
}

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
      mode: 'new', file, url: URL.createObjectURL(file), originSkuId: skuId,
      selected: new Set(skuId ? [skuId] : []),
      noSeCompra: new Set(currentSkuReport().notBought),
    });
  });
}

async function setNoSeCompra(skuId, value) {
  const report = currentSkuReport();
  const segment = workflowState.currentSegment;
  try {
    await apiPut(`/visits/${visitState.visitId}/sku-report/no-se-compra`, { segment, sku_id: skuId, no_se_compra: value });
  } catch (err) {
    toast('Error: ' + err.message, 4500);
    return;
  }
  if (value) {
    report.notBought.add(skuId);
    report.counts[skuId] = { p: null, f: null };
  } else {
    report.notBought.delete(skuId);
  }
  const wasGated = skuReport.gated;
  renderSkuReport();
  if (wasGated && !skuReport.gated) toast('¡Fotos antes completas! Ahora registre las cajas.', 4000);
}

function editPairSkus(groupId) {
  const pair = currentSkuReport().pairs.find(p => p.group_id === groupId);
  openPhotoSheet({ mode: 'edit', groupId, url: pair.antes.url, selected: new Set(pair.sku_ids) });
}

async function pairRequest(path, options, okMessage) {
  const report = currentSkuReport();
  try {
    const result = await api(`/visits/${visitState.visitId}/photo-pairs${path}`, options);
    if (result?.group_id) upsertPair(report, result);
    if (okMessage) toast(okMessage);
    renderSkuReport();
    return result;
  } catch (err) {
    toast('Error: ' + err.message, 4500);
    return null;
  }
}

function takeFotoDespues(groupId) {
  pickCameraPhoto(file => {
    toast('Subiendo foto después…');
    const pair = currentSkuReport().pairs.find(p => p.group_id === groupId);
    pairRequest(`/${groupId}/despues`, { method: 'POST', body: pairPhotoForm(file) },
      `Foto después guardada · Góndola ${pair.number}`);
  });
}

function retakeFotoAntes(groupId) {
  pickCameraPhoto(file => {
    toast('Subiendo foto antes…');
    pairRequest(`/${groupId}/antes`, { method: 'POST', body: pairPhotoForm(file) }, 'Foto antes reemplazada');
  });
}

function deleteFotoDespues(groupId) {
  if (!confirm('¿Eliminar la foto después? Podrá tomarla de nuevo.')) return;
  pairRequest(`/${groupId}?only=despues`, { method: 'DELETE' }, 'Foto después eliminada');
}

async function deletePhotoPair(groupId) {
  const report = currentSkuReport();
  const pair = report.pairs.find(p => p.group_id === groupId);
  if (!confirm(`¿Eliminar la Góndola ${pair.number} y sus fotos? Sus SKUs quedarán sin góndola.`)) return;
  const ok = await pairRequest(`/${groupId}`, { method: 'DELETE' }, `Góndola ${pair.number} eliminada`);
  if (ok) {
    report.pairs = report.pairs.filter(p => p.group_id !== groupId);
    // Renumber like the server does (order taken)
    report.pairs.forEach((p, i) => { p.number = i + 1; });
    renderSkuReport();
  }
}

// The SKU list shown after a foto antes (mode 'new') or to change a góndola's SKUs (mode 'edit').
// In 'new' mode each free SKU can be ticked as "in this photo" or marked "No se compra".
function openPhotoSheet(sheet) {
  const report = currentSkuReport();
  const inOtherPair = id => report.pairs.find(p => p.group_id !== sheet.groupId && p.sku_ids.includes(id));
  const nscLocked = id => sheet.mode === 'edit' && isNotBought(report, id);
  const rank = sku => sheet.selected.has(sku.id) ? 0
    : inOtherPair(sku.id) ? 3
    : (sheet.noSeCompra?.has(sku.id) || nscLocked(sku.id)) ? 2 : 1;
  sheet.order = [...report.skus].sort((a, b) => rank(a) - rank(b));
  sheet.inOtherPair = inOtherPair;
  photoSheet = sheet;

  document.getElementById('skr-sheet-title').textContent =
    sheet.mode === 'new' ? 'Foto antes: ¿qué SKUs aparecen?' : 'Cambiar SKUs de la góndola';
  document.querySelector('#skr-photo-sheet .skr-sheet-hint').textContent = sheet.mode === 'new'
    ? 'Marque los productos que se ven en la foto. Si un SKU está aprobado pero la tienda no lo compra, toque "No se compra".'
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
    const nsc = sheet.mode === 'new' ? sheet.noSeCompra.has(sku.id) : isNotBought(report, sku.id);
    const locked = other || (nsc && sheet.mode === 'edit');
    const tag = other ? `<span class="skr-photo-tag has-photo">📷 Góndola ${other.number}</span>`
      : sheet.mode === 'edit' && nsc ? '<span class="skr-photo-tag">No se compra</span>'
      : sheet.mode === 'new' ? `<button type="button" class="skr-nsc ${nsc ? 'is-on' : ''}" aria-pressed="${nsc}"
          onclick="togglePhotoSheetNsc(${sku.id})">No se compra</button>` : '';
    return `
    <li>
      <div class="skr-check ${locked ? 'is-taken' : ''} ${nsc && !other ? 'is-nsc' : ''}">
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
    </li>`;
  }).join('');
  updatePhotoSheetConfirm();
}

function togglePhotoSheetSku(skuId, checked) {
  if (checked) photoSheet.selected.add(skuId);
  else photoSheet.selected.delete(skuId);
  updatePhotoSheetConfirm();
}

function togglePhotoSheetNsc(skuId) {
  const set = photoSheet.noSeCompra;
  if (set.has(skuId)) set.delete(skuId);
  else { set.add(skuId); photoSheet.selected.delete(skuId); }
  renderPhotoSheetList();
}

// SKUs still without a góndola or "No se compra" once this sheet's choices are saved.
function photoSheetRemaining() {
  const report = currentSkuReport();
  return report.skus.filter(s => !photoSheet.inOtherPair(s.id) && !photoSheet.selected.has(s.id)
    && !photoSheet.noSeCompra.has(s.id)).length;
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
  const nscChanged = !sameSet(photoSheet.noSeCompra, currentSkuReport().notBought);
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

// Saves the photo's góndola and any "No se compra" changes. Returns true on success.
async function savePhotoSheetChoices(sheet, segment) {
  const report = skuReport.bySegment[segment];
  const base = `/visits/${visitState.visitId}`;
  try {
    for (const id of report.skus.map(s => s.id)) {
      const want = sheet.noSeCompra.has(id);
      if (want !== report.notBought.has(id)) {
        await apiPut(`${base}/sku-report/no-se-compra`, { segment, sku_id: id, no_se_compra: want });
        if (want) { report.notBought.add(id); report.counts[id] = { p: null, f: null }; }
        else report.notBought.delete(id);
      }
    }
    if (sheet.selected.size) {
      const formData = pairPhotoForm(sheet.file);
      formData.append('segment', segment);
      formData.append('sku_ids', [...sheet.selected].join(','));
      upsertPair(report, await api(`${base}/photo-pairs`, { method: 'POST', body: formData }));
    }
    return true;
  } catch (err) {
    toast('No se pudo guardar la foto: ' + err.message, 5000);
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
    const pair = await pairRequest(`/${sheet.groupId}`, {
      method: 'PUT', body: JSON.stringify({ sku_ids: [...sheet.selected] }),
    }, 'SKUs de la góndola actualizados');
    if (pair) closePhotoSheet();
    else if (photoSheet === sheet) updatePhotoSheetConfirm();
    return;
  }

  const segment = workflowState.currentSegment;
  const left = photoSheetRemaining();
  const url = sheet.url;
  photoSheet = null;  // keep the photo file until it's uploaded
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
    const visits = await apiGet('/visits/?communication=pending&limit=1');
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
  const done = d.status === 'done' || d.status === 'none';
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
        ? `<div class="comm-final">✓ Visita finalizada</div>
           <button type="button" class="btn btn-primary btn-block" onclick="loadVisitPage()">Volver al inicio</button>`
        : `<p class="comm-required">Para cerrar la visita, envíe todos los mensajes y suba la captura de cada uno.
             No podrá iniciar otra visita hasta terminar.</p>`}
    </div>`;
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
