(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (x) =>
    String(x)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  const norm = (x) => String(x || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const sum = (a) => a.reduce((s, r) => s + r.count, 0);

  const STATES = ['To call', 'Call again', 'Invited'];
  const SESSION_KEY = 'gather_session_v1';
  const VIEW_KEY = 'gather_view_v1';
  const cfg = window.GATHER || {};

  let rows = [];
  let filter = -1; // -1 = All, 0 = To call, 1 = Call again, 2 = Invited
  let areaFilter = '';
  let sortBy = 'newest';
  let viewMode = localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'cards';
  let current = null;
  let busy = false;
  let ready = false;
  let session = null;

  // --- Toast notifications ---
  function toast(message, isError = false) {
    const el = document.createElement('div');
    el.className = 'toast' + (isError ? ' is-error' : '');
    el.textContent = message;
    $('toasts').appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 2800);
  }

  // --- In-app Confirm Dialog ---
  function askConfirm({ title, message, okLabel = 'Confirm', danger = true }) {
    return new Promise((resolve) => {
      $('confirmTitle').textContent = title;
      $('confirmText').textContent = message;
      $('confirmOk').textContent = okLabel;
      $('confirmOk').className = danger ? 'btn-danger-solid' : 'btn-primary';

      const box = $('confirmBox');
      const cleanup = (result) => {
        $('confirmOk').onclick = null;
        $('confirmCancel').onclick = null;
        box.oncancel = null;
        if (box.open) box.close();
        resolve(result);
      };

      $('confirmOk').onclick = () => cleanup(true);
      $('confirmCancel').onclick = () => cleanup(false);
      box.oncancel = (e) => {
        e.preventDefault();
        cleanup(false);
      };

      box.showModal();
      $('confirmCancel').focus();
    });
  }

  // --- Sync Status UI ---
  function setSyncState(state, text) {
    const pill = $('syncPill');
    pill.className = 'sync-pill ' + (state ? 'is-' + state : '');
    $('syncText').textContent = text;
  }

  // --- Session Persistence ---
  function saveSession(sess, persist) {
    session = sess;
    if (!sess) {
      localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_KEY);
      return;
    }
    const raw = JSON.stringify(sess);
    if (persist) {
      localStorage.setItem(SESSION_KEY, raw);
      sessionStorage.removeItem(SESSION_KEY);
    } else {
      sessionStorage.setItem(SESSION_KEY, raw);
      localStorage.removeItem(SESSION_KEY);
    }
  }

  function loadStoredSession() {
    try {
      const fromLocal = localStorage.getItem(SESSION_KEY);
      if (fromLocal) return { sess: JSON.parse(fromLocal), persist: true };
      const fromSess = sessionStorage.getItem(SESSION_KEY);
      if (fromSess) return { sess: JSON.parse(fromSess), persist: false };
    } catch {
      // Ignore malformed storage
    }
    return null;
  }

  // --- Supabase API ---
  async function api(path, method = 'GET', body, auth = true) {
    const headers = {
      apikey: cfg.key,
      'Content-Type': 'application/json',
    };
    if (auth && session?.access_token) {
      headers.Authorization = 'Bearer ' + session.access_token;
    }
    if (method !== 'GET' && path.startsWith('/rest/v1/households')) {
      headers.Prefer = 'return=representation';
    }
    const response = await fetch(cfg.url + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401
          ? 'Session expired. Please sign in again.'
          : 'Check connection, database setup and access.'
      );
    }
    return response.json();
  }

  async function refreshSession(persist = Boolean(localStorage.getItem(SESSION_KEY))) {
    if (!session) throw new Error('Not signed in');
    if (Date.now() > (session.expires_at || 0) * 1000 - 60000) {
      const next = await api(
        '/auth/v1/token?grant_type=refresh_token',
        'POST',
        { refresh_token: session.refresh_token },
        false
      );
      saveSession(next, persist);
    }
  }

  async function loadRows() {
    const all = [];
    let cursor = '';
    for (;;) {
      const part = await api('/rest/v1/households?select=*&order=id.asc&limit=500' + cursor);
      if (!part.length) break;
      all.push(...part);
      cursor = '&id=gt.' + encodeURIComponent(part.at(-1).id);
    }
    return all.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  // --- Filtering & Sorting ---
  function getVisibleRows() {
    const q = norm($('query').value);
    const filtered = rows.filter((r) => {
      if (filter >= 0 && r.status !== filter) return false;
      if (areaFilter && r.area.trim() !== areaFilter) return false;
      if (q && !norm([r.name, r.area, r.phone].join(' ')).includes(q)) return false;
      return true;
    });

    if (sortBy === 'name') {
      return [...filtered].sort((a, b) => a.name.localeCompare(b.name));
    }
    if (sortBy === 'count') {
      return [...filtered].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    }
    if (sortBy === 'status') {
      return [...filtered].sort((a, b) => a.status - b.status || a.name.localeCompare(b.name));
    }
    return filtered; // newest first (default from loadRows)
  }

  function updateAreaOptions() {
    const areas = [...new Set(rows.map((r) => r.area.trim()).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b)
    );
    const select = $('areaFilter');
    const prev = select.value;
    select.innerHTML =
      '<option value="">All places</option>' +
      areas.map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join('');
    if (areas.includes(prev)) {
      select.value = prev;
    } else {
      select.value = '';
      areaFilter = '';
    }

    $('areaSuggestions').innerHTML = areas.map((a) => `<option value="${esc(a)}">`).join('');
  }

  // --- Rendering ---
  function renderStats() {
    const totalHouseholds = rows.length;
    const totalGuests = sum(rows);
    const toContactRows = rows.filter((r) => r.status !== 2);
    const invitedRows = rows.filter((r) => r.status === 2);
    const toContactGuests = sum(toContactRows);
    const invitedGuests = sum(invitedRows);
    const pct = totalGuests ? Math.round((invitedGuests / totalGuests) * 100) : 0;

    const cards = [
      { label: 'Households', val: totalHouseholds, sub: 'Total families' },
      { label: 'Total guests', val: totalGuests, sub: 'Expected headcount' },
      { label: 'To contact', val: toContactRows.length, sub: `${toContactGuests} guests remaining` },
      { label: 'Invited homes', val: invitedRows.length, sub: `${invitedGuests} guests invited` },
    ];

    $('stats').innerHTML = `
      <div class="stats-grid">
        ${cards
          .map(
            (c) => `
          <div class="stat-item">
            <span class="stat-label">${c.label}</span>
            <strong class="stat-val">${c.val}</strong>
            <span class="stat-sub">${c.sub}</span>
          </div>`
          )
          .join('')}
      </div>
      <div class="progress-wrap">
        <div class="progress-meta">
          <span>Invitation progress</span>
          <strong>${pct}% (${invitedGuests} of ${totalGuests} guests)</strong>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%"></div>
        </div>
      </div>
      <svg class="stats-motif" width="210" height="210" viewBox="-100 -100 200 200" aria-hidden="true">
        ${Array.from(
          { length: 18 },
          (_, i) =>
            `<ellipse rx="22" ry="78" cy="-21" fill="none" stroke="#ffd391" transform="rotate(${i * 20})"/>`
        ).join('')}
      </svg>
    `;
  }

  function renderTabs() {
    const counts = [
      rows.length,
      rows.filter((r) => r.status === 0).length,
      rows.filter((r) => r.status === 1).length,
      rows.filter((r) => r.status === 2).length,
    ];
    const labels = ['All', ...STATES];
    $('tabs').innerHTML = labels
      .map(
        (label, i) => `
        <button type="button" role="tab" aria-selected="${filter === i - 1}"
          class="tab-btn ${filter === i - 1 ? 'is-active' : ''}"
          data-filter="${i - 1}">
          <span>${label}</span>
          <span class="tab-count">${counts[i]}</span>
        </button>`
      )
      .join('');
  }

  function statusSelectHtml(r) {
    const cls = r.status === 2 ? 'is-done' : r.status === 1 ? 'is-again' : '';
    return `
      <select aria-label="Call status for ${esc(r.name)}" class="status-select ${cls}" data-action="status" data-id="${esc(r.id)}">
        ${STATES.map(
          (label, j) =>
            `<option value="${j}" ${r.status === j ? 'selected' : ''}>${j === 2 ? '✓ ' : ''}${label}</option>`
        ).join('')}
      </select>`;
  }

  function phoneActionsHtml(r) {
    if (!r.phone) return '';
    const telHref = 'tel:' + r.phone.replace(/[^+0-9]/g, '');
    const waDigits = r.phone.replace(/\D/g, '');
    return `
      <a href="${telHref}" class="btn card-quick-btn" title="Call ${esc(r.phone)}">Call</a>
      ${waDigits ? `<a href="https://wa.me/${waDigits}" target="_blank" rel="noopener noreferrer" class="btn card-quick-btn" title="Message on WhatsApp">WhatsApp</a>` : ''}
      <button type="button" class="card-quick-btn" data-action="copy" data-phone="${esc(r.phone)}" title="Copy phone">Copy</button>
    `;
  }

  function renderList() {
    const visible = getVisibleRows();
    const listEl = $('list');
    const useTable = viewMode === 'table' && window.innerWidth > 780;

    $('viewCards').classList.toggle('is-active', viewMode === 'cards');
    $('viewTable').classList.toggle('is-active', viewMode === 'table');

    if (!visible.length) {
      if (!ready) {
        listEl.innerHTML = `<div class="empty-state"><h3>Loading guest list…</h3><p>Connecting to your shared family database.</p></div>`;
      } else if (rows.length) {
        listEl.innerHTML = `<div class="empty-state"><h3>No matching households</h3><p>Try clearing your search or switching status filters.</p><button type="button" id="resetFiltersBtn">Clear filters</button></div>`;
      } else {
        listEl.innerHTML = `<div class="empty-state"><h3>Your guest list is empty</h3><p>Add the first household to start tracking wedding invitations.</p><button type="button" class="btn-primary" id="emptyAddBtn">＋ Add household</button></div>`;
      }
      return;
    }

    if (useTable) {
      listEl.innerHTML = `
        <div class="table-wrap">
          <table class="guest-table">
            <thead>
              <tr>
                <th>Household</th>
                <th>Guests</th>
                <th>Place / Note</th>
                <th>Phone</th>
                <th>Status</th>
                <th style="text-align:right">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${visible
                .map(
                  (r) => `
                <tr>
                  <td><strong>${esc(r.name)}</strong></td>
                  <td><span class="guest-badge">${r.count} ${r.count === 1 ? 'guest' : 'guests'}</span></td>
                  <td>${r.area ? esc(r.area) : '<span style="color:var(--ink-muted)">—</span>'}</td>
                  <td>${r.phone ? esc(r.phone) : '<span style="color:var(--ink-muted)">—</span>'}</td>
                  <td style="width:155px">${statusSelectHtml(r)}</td>
                  <td>
                    <div class="table-actions">
                      ${phoneActionsHtml(r)}
                      <button type="button" class="card-quick-btn" data-action="edit" data-id="${esc(r.id)}">Edit</button>
                    </div>
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;
      return;
    }

    listEl.innerHTML = `
      <div class="cards-grid">
        ${visible
          .map(
            (r) => `
          <article class="guest-card ${r.status === 2 ? 'is-invited' : ''}">
            <div class="card-top">
              <div class="card-title-wrap">
                <div class="card-name">${esc(r.name)}</div>
                <div class="card-meta">
                  <span class="guest-badge">${r.count} ${r.count === 1 ? 'guest' : 'guests'}</span>
                  ${r.area ? `<span class="meta-chip">📍 ${esc(r.area)}</span>` : ''}
                  ${r.phone ? `<span class="meta-chip">📞 ${esc(r.phone)}</span>` : ''}
                </div>
              </div>
            </div>
            <div class="card-actions">
              ${statusSelectHtml(r)}
              ${phoneActionsHtml(r)}
              <button type="button" class="card-quick-btn" data-action="edit" data-id="${esc(r.id)}">Edit</button>
            </div>
          </article>`
          )
          .join('')}
      </div>`;
  }

  function render() {
    renderStats();
    renderTabs();
    renderList();
    updateDisabledStates();
  }

  function updateDisabledStates() {
    const lockAll = busy || !ready;
    document.querySelectorAll('#appView button, #appView select').forEach((el) => {
      if (el.id === 'logoutBtn' || $('msg').contains(el)) {
        el.disabled = false;
      } else {
        el.disabled = lockAll;
      }
    });
    $('fabAdd').disabled = lockAll;
  }

  // --- Core Sync / Mutation Request ---
  async function request(data) {
    if (busy || !session) return;
    busy = true;
    $('err').textContent = '';
    setSyncState('syncing', data ? 'Saving…' : 'Syncing…');
    if (data || !ready) render();
    for (const k of ['saveBtn', 'delBtn', 'cancelBtn']) $(k).disabled = true;

    try {
      await refreshSession();
      let conflict = false;

      if (Array.isArray(data)) {
        await api('/rest/v1/rpc/gather_import', 'POST', { items: data });
      } else if (data) {
        const { id, version, name, count, phone, area, status, remove } = data;
        const path = '/rest/v1/households';
        const match = `${path}?id=eq.${encodeURIComponent(id)}&version=eq.${version}`;
        const payload = { name, count, phone, area, status, version: version + 1 };
        const result = remove
          ? await api(match, 'DELETE')
          : version
            ? await api(match, 'PATCH', payload)
            : await api(path, 'POST', { ...payload, id });
        conflict = result.length !== 1;
      }

      const fresh = await loadRows();
      const changed = !ready || JSON.stringify(fresh) !== JSON.stringify(rows);
      rows = fresh;
      ready = true;
      setSyncState('synced', 'Synced');
      updateAreaOptions();

      if (conflict) {
        $('msg').innerHTML =
          '<span>Another family member updated this household. Review the latest entry and try again.</span><button type="button" onclick="this.parentElement.innerHTML=\'\'">Dismiss</button>';
      } else {
        $('msg').innerHTML = '';
      }

      if (data && $('box').open) $('box').close();

      if (data && !conflict) {
        if (Array.isArray(data)) toast(`Imported ${data.length} households`);
        else if (data.remove) toast('Household deleted');
        else if (data.version === 0) toast('Household added');
        else toast('Saved changes');
      }

      if (changed || data || !$('list').innerHTML) render();
    } catch (e) {
      setSyncState('error', 'Sync error');
      $('msg').innerHTML =
        '<span>Could not verify the latest list.</span><button type="button" id="retrySyncBtn">Retry</button>';
      const msg = 'Change unconfirmed. Check the list before retrying. ' + e.message;
      if (data && $('box').open) {
        $('err').textContent = msg;
      } else if (data) {
        toast(msg, true);
      }
    } finally {
      busy = false;
      for (const k of ['saveBtn', 'delBtn', 'cancelBtn']) $(k).disabled = false;
      render();
    }
  }

  // --- Auth Flow ---
  function showApp() {
    $('loginView').hidden = true;
    $('appView').hidden = false;
    $('fabAdd').hidden = false;
  }

  function showLogin(message = '') {
    saveSession(null, false);
    rows = [];
    ready = false;
    $('appView').hidden = true;
    $('fabAdd').hidden = true;
    $('loginView').hidden = false;
    $('notice').textContent = message;
  }

  $('togglePw').onclick = () => {
    const pw = $('password');
    const isPw = pw.type === 'password';
    pw.type = isPw ? 'text' : 'password';
    $('togglePw').textContent = isPw ? 'Hide' : 'Show';
    $('togglePw').setAttribute('aria-label', isPw ? 'Hide password' : 'Show password');
    $('togglePw').setAttribute('aria-pressed', String(isPw));
  };

  $('loginForm').onsubmit = async (e) => {
    e.preventDefault();
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(cfg.url) || !cfg.key?.startsWith('sb_publishable_')) {
      $('notice').textContent = 'Set your Supabase project URL and publishable key in config.js.';
      return;
    }
    $('enterBtn').disabled = true;
    $('notice').textContent = 'Signing in…';
    try {
      let loginId = $('email').value.trim();
      if (loginId && !loginId.includes('@')) {
        loginId = loginId.toLowerCase() + '@gather.local';
      }
      const sess = await api(
        '/auth/v1/token?grant_type=password',
        'POST',
        { email: loginId, password: $('password').value },
        false
      );
      saveSession(sess, $('rememberMe').checked);
      const isMember = await api('/rest/v1/rpc/gather_member', 'POST', {});
      if (!isMember) throw new Error('Not a member');
      $('password').value = '';
      $('notice').textContent = '';
      showApp();
      await request();
    } catch {
      saveSession(null, false);
      $('notice').textContent = 'Check your sign-in details, project settings and family access.';
    } finally {
      $('enterBtn').disabled = false;
    }
  };

  $('logoutBtn').onclick = () => {
    showLogin();
  };

  // --- Add / Edit Modal ---
  function openEditor(r = null) {
    $('err').textContent = '';
    current = r ? { ...r } : { id: crypto.randomUUID(), version: 0, status: 0 };
    $('heading').textContent = r ? 'Edit household' : 'Add household';
    $('guest').value = r?.name || '';
    $('num').value = r?.count || 1;
    $('tel').value = r?.phone || '';
    $('area').value = r?.area || '';
    $('statusInput').value = String(r?.status ?? 0);
    $('matches').innerHTML = '';
    $('delBtn').hidden = !r;
    $('box').showModal();
    $('guest').focus();
  }

  $('guest').oninput = () => {
    const q = norm($('guest').value);
    if (!q) {
      $('matches').innerHTML = '';
      return;
    }
    const hits = rows.filter((r) => r.id !== current?.id && norm(r.name).includes(q)).slice(0, 5);
    $('matches').innerHTML = hits
      .map(
        (r) =>
          `<button type="button" data-match-id="${esc(r.id)}">Existing: ${esc(
            [r.name, r.area, r.phone, STATES[r.status]].filter(Boolean).join(' · ')
          )}</button>`
      )
      .join('');
  };

  $('matches').onclick = (e) => {
    const btn = e.target.closest('button[data-match-id]');
    if (!btn) return;
    const found = rows.find((r) => r.id === btn.dataset.matchId);
    if (found) openEditor(found);
  };

  $('form').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('guest').value.trim();
    const phone = $('tel').value.trim();
    const count = Number($('num').value);
    const area = $('area').value.trim();
    const status = Number($('statusInput').value);

    if (!name) {
      $('err').textContent = 'Enter a guest or family name.';
      return;
    }

    const phoneDigits = phone.replace(/\D/g, '');
    const duplicate = rows.some(
      (r) =>
        r.id !== current.id &&
        (norm(r.name) === norm(name) || (phoneDigits && phoneDigits === r.phone.replace(/\D/g, '')))
    );

    if (duplicate) {
      const ok = await askConfirm({
        title: 'Possible duplicate',
        message: 'A household with a matching name or phone already exists. Save as a separate household?',
        okLabel: 'Save anyway',
        danger: false,
      });
      if (!ok) return;
    }

    filter = -1;
    $('query').value = '';
    $('clearQuery').hidden = true;
    request({ ...current, name, phone, count, area, status });
  };

  $('delBtn').onclick = async () => {
    if (busy || !current?.version) return;
    const ok = await askConfirm({
      title: 'Delete household?',
      message: `${current.name} (${current.count} ${current.count === 1 ? 'guest' : 'guests'}) will be permanently removed from the shared list.`,
      okLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    request({ ...current, remove: true });
  };

  $('addBtn').onclick = () => openEditor();
  $('fabAdd').onclick = () => openEditor();
  $('cancelBtn').onclick = () => $('box').close();
  $('closeBoxBtn').onclick = () => $('box').close();

  // --- List & Toolbar Interactions ---
  $('tabs').onclick = (e) => {
    const btn = e.target.closest('button[data-filter]');
    if (!btn) return;
    filter = Number(btn.dataset.filter);
    render();
  };

  $('query').oninput = () => {
    $('clearQuery').hidden = !$('query').value;
    renderList();
  };

  $('clearQuery').onclick = () => {
    $('query').value = '';
    $('clearQuery').hidden = true;
    renderList();
    $('query').focus();
  };

  $('areaFilter').onchange = () => {
    areaFilter = $('areaFilter').value;
    renderList();
  };

  $('sortSelect').onchange = () => {
    sortBy = $('sortSelect').value;
    renderList();
  };

  $('viewCards').onclick = () => {
    viewMode = 'cards';
    localStorage.setItem(VIEW_KEY, viewMode);
    renderList();
  };

  $('viewTable').onclick = () => {
    viewMode = 'table';
    localStorage.setItem(VIEW_KEY, viewMode);
    renderList();
  };

  $('list').onclick = async (e) => {
    const emptyAdd = e.target.closest('#emptyAddBtn');
    if (emptyAdd) {
      openEditor();
      return;
    }
    const resetBtn = e.target.closest('#resetFiltersBtn');
    if (resetBtn) {
      filter = -1;
      areaFilter = '';
      $('areaFilter').value = '';
      $('query').value = '';
      $('clearQuery').hidden = true;
      render();
      return;
    }

    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'edit') {
      const found = rows.find((r) => r.id === btn.dataset.id);
      if (found) openEditor(found);
    } else if (action === 'copy') {
      try {
        await navigator.clipboard.writeText(btn.dataset.phone);
        toast('Copied phone number');
      } catch {
        toast('Could not copy number', true);
      }
    }
  };

  $('list').onchange = (e) => {
    const sel = e.target.closest('select[data-action="status"]');
    if (!sel) return;
    const found = rows.find((r) => r.id === sel.dataset.id);
    if (found) {
      request({ ...found, status: Number(sel.value) });
    }
  };

  $('msg').onclick = (e) => {
    if (e.target.id === 'retrySyncBtn') request();
  };

  $('refreshBtn').onclick = () => request();

  // --- Export & Backup ---
  function buildReportRows() {
    return [
      ['Household', 'Members', 'Phone', 'Place / note', 'Call status'],
      ...rows.map((r) => [r.name, r.count, r.phone, r.area, STATES[r.status]]),
      ['Total guests', sum(rows), '', '', ''],
    ];
  }

  $('pdfBtn').onclick = () => {
    const data = buildReportRows();
    $('report').innerHTML =
      '<thead><tr>' +
      data[0].map((h) => `<th>${esc(h)}</th>`).join('') +
      '</tr></thead><tbody>' +
      data
        .slice(1)
        .map((row) => '<tr>' + row.map((x) => `<td>${esc(x)}</td>`).join('') + '</tr>')
        .join('') +
      '</tbody>';
    window.print();
  };

  $('csvBtn').onclick = () => {
    const csvContent =
      '\ufeff' +
      buildReportRows()
        .map((row) =>
          row
            .map((x) => `"${String(x).replace(/^([\s]*[=+@-])/, "'$1").replaceAll('"', '""')}"`)
            .join(',')
        )
        .join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csvContent], { type: 'text/csv;charset=utf-8' }));
    a.download = 'Wedding-guests.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Downloaded CSV');
  };

  $('backupBtn').onclick = () => {
    if (!ready || !rows.length) {
      toast('Add a household first before backing up.', true);
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify({ gather: 1, rows })], { type: 'application/json' })
    );
    a.download = 'Gather-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Saved JSON backup');
  };

  $('restoreBtn').onclick = () => {
    if (rows.length) {
      toast('Import requires an empty list to avoid overwriting guests.', true);
      return;
    }
    $('pickFile').click();
  };

  $('pickFile').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';
    try {
      const data = JSON.parse(await file.text());
      if (data.gather !== 1 || !Array.isArray(data.rows) || !data.rows.length) throw new Error();
      const clean = data.rows.map(({ name, count, area, phone, status }) => {
        if (
          ![name, area, phone].every((v) => typeof v === 'string' && v.length <= 120) ||
          !name.trim() ||
          !Number.isInteger(count) ||
          count < 1 ||
          count > 999 ||
          ![0, 1, 2].includes(status)
        ) {
          throw new Error();
        }
        return { id: crypto.randomUUID(), version: 1, name, count, area, phone, status };
      });

      const ok = await askConfirm({
        title: 'Import backup?',
        message: `Import ${clean.length} households with ${sum(clean)} guests into the shared family list?`,
        okLabel: 'Import',
        danger: false,
      });
      if (!ok) return;
      if (busy) {
        toast('Sync in progress. Retry shortly.', true);
        return;
      }
      filter = -1;
      $('query').value = '';
      $('clearQuery').hidden = true;
      await request(clean);
    } catch {
      toast('Import failed. Check the Gather backup file and connection.', true);
    }
  };

  // --- Keyboard Shortcuts (Laptop) ---
  document.addEventListener('keydown', (e) => {
    if ($('appView').hidden || $('box').open || $('confirmBox').open) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === '/') {
      e.preventDefault();
      $('query').focus();
    } else if (e.key.toLowerCase() === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      openEditor();
    }
  });

  // --- Background Polling & Visibility/Network Sync ---
  setInterval(() => {
    if (
      session &&
      !$('appView').hidden &&
      !document.hidden &&
      !$('box').open &&
      !$('confirmBox').open &&
      document.activeElement?.tagName !== 'SELECT'
    ) {
      request();
    }
  }, 20000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && session && !$('appView').hidden && !busy) {
      request();
    }
  });

  window.addEventListener('online', () => {
    if (session && !$('appView').hidden && !busy) {
      request();
    }
  });

  window.addEventListener('resize', () => {
    if (ready) renderList();
  });

  // --- Restore Session on Load ---
  (async () => {
    const stored = loadStoredSession();
    if (!stored) return;
    session = stored.sess;
    try {
      await refreshSession(stored.persist);
      const isMember = await api('/rest/v1/rpc/gather_member', 'POST', {});
      if (!isMember) throw new Error();
      showApp();
      await request();
    } catch {
      showLogin();
    }
  })();
})();
