'use strict';

(function () {
  const netState = {
    activeTab: 'connectivity',
    reqId: 0,
    running: false,
    pingResult: null,
    reachResult: null,
    ipConfig: null,
    dnsResult: null,
    portResult: null,
    connData: null,
    connFilter: 'All',
    connSearch: '',
    traceResult: null,
    wifiData: null,
    profiles: [],
    selectedProfileId: 'default_local',
    bundleResult: null,
    discoverResult: null,
    deps: null,
  };

  function el(id) {
    return document.getElementById(id);
  }

  function esc(value) {
    if (netState.deps && netState.deps.escapeHtml) return netState.deps.escapeHtml(value);
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg, kind = 'info') {
    if (netState.deps && netState.deps.showToast) netState.deps.showToast(msg, kind);
  }

  function setBusy(delta, label) {
    if (netState.deps && netState.deps.setBusy) netState.deps.setBusy(delta, label);
  }

  function setRunning(flag) {
    netState.running = flag;
    const cancelBtn = el('btn-net-cancel');
    if (cancelBtn) cancelBtn.classList.toggle('hidden', !flag);
  }

  function statusBadge(status) {
    const s = String(status || 'unknown').toLowerCase();
    const cls = s === 'ok' || s === 'open' || s === 'up' || s === 'alive'
      ? 'success'
      : (s === 'warn' || s === 'warning' ? 'warning' : (s === 'fail' || s === 'error' || s === 'closed' ? 'error' : 'info'));
    return `<span class="badge ${cls}">${esc(s.toUpperCase())}</span>`;
  }

  function updateOfflineBadge() {
    const badge = el('network-status-badge');
    if (!badge) return;
    const isOffline = Boolean(netState.deps && netState.deps.isOffline && netState.deps.isOffline());
    if (isOffline) {
      badge.textContent = 'OFFLINE — LOCAL CHECKS ACTIVE';
      badge.className = 'badge warning';
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  async function runNetAction(actionId, params = {}, label = 'RUNNING NETWORK CHECK') {
    setRunning(true);
    setBusy(1, label);
    try {
      return await window.ittoolkit.network.run(actionId, params);
    } catch (e) {
      return { id: actionId, status: 'error', summary: e.message || String(e), data: {}, messages: [e.message || String(e)] };
    } finally {
      setBusy(-1);
      setRunning(false);
    }
  }

  async function runBundle(profileId) {
    const pid = profileId || netState.selectedProfileId || 'default_local';
    setRunning(true);
    setBusy(1, 'RUNNING NETWORK BUNDLE');
    try {
      const res = await window.ittoolkit.network.runBundle({ profileId: pid });
      netState.bundleResult = res;
      toast(res.summary || 'Network bundle finished', res.status === 'ok' ? 'success' : (res.status === 'fail' ? 'error' : 'warning'));
      if (netState.activeTab === 'profiles') renderProfilesTab();
      return res;
    } catch (e) {
      toast(`Network bundle failed: ${e.message || e}`, 'error');
      return null;
    } finally {
      setBusy(-1);
      setRunning(false);
    }
  }

  function renderConnectivityTab() {
    const body = el('network-tab-body');
    const actions = el('network-tab-actions');
    el('network-tab-title').textContent = 'CONNECTIVITY & REACHABILITY';
    actions.innerHTML = '';

    const pr = netState.pingResult;
    const rr = netState.reachResult;

    const pingHtml = pr ? `
      <div class="callout ${pr.status === 'ok' ? 'info' : 'warning'}" style="margin-top:10px;">
        <div><b>PING:</b> ${esc(pr.summary)}</div>
        ${statusBadge(pr.status)}
      </div>
      ${pr.data && Array.isArray(pr.data.rows) && pr.data.rows.length
        ? `<table class="retro-table" style="margin-top:8px;"><thead><tr><th>Seq</th><th>Address</th><th>RTT (ms)</th><th>Status</th></tr></thead><tbody>${
            pr.data.rows.map((r) => `<tr><td class="cell-mono">${esc(r.seq)}</td><td class="cell-mono">${esc(r.address)}</td><td class="cell-mono">${esc(r.timeMs ?? 'Timeout')}</td><td>${esc(r.status)}</td></tr>`).join('')
          }</tbody></table>`
        : ''}` : '<div class="empty-inline mono" style="margin-top:8px;">No ping run yet. Leave target blank to ping the default gateway.</div>';

    const reachHtml = rr ? `
      <div class="callout ${rr.status === 'ok' ? 'info' : 'warning'}" style="margin-top:10px;">
        <div><b>REACHABILITY:</b> ${esc(rr.summary)}</div>
        ${statusBadge(rr.status)}
      </div>
      ${rr.data && Array.isArray(rr.data.rows) && rr.data.rows.length
        ? `<table class="retro-table" style="margin-top:8px;"><thead><tr><th>Check</th><th>Target</th><th>Status</th><th>Detail</th></tr></thead><tbody>${
            rr.data.rows.map((r) => `<tr><td>${esc(r.check)}</td><td class="cell-mono">${esc(r.target)}</td><td>${statusBadge(r.status)}</td><td class="cell-mono cell-wrap">${esc(r.detail)}</td></tr>`).join('')
          }</tbody></table>`
        : ''}` : '';

    body.innerHTML = `
      <div class="net-form-row">
        <label class="mono">Host/IP <input id="net-ping-target" type="text" placeholder="blank = gateway" value="${esc(pr?.data?.target || '')}" /></label>
        <label class="mono">Count <input id="net-ping-count" type="number" min="1" max="20" value="4" style="width:70px;" /></label>
        <label class="mono">Timeout ms <input id="net-ping-timeout" type="number" min="200" max="10000" value="2000" style="width:90px;" /></label>
        <button id="btn-net-ping-run" class="retro-btn primary compact">[ PING ]</button>
      </div>
      ${pingHtml}
      <hr style="border:none;border-top:1px dashed var(--border);margin:14px 0;" />
      <div class="net-form-row">
        <label class="mono">File Server <input id="net-reach-server" type="text" placeholder="optional \\\\server or IP" /></label>
        <label class="mono">Printer <input id="net-reach-printer" type="text" placeholder="optional IP/host" /></label>
        <button id="btn-net-reach-run" class="retro-btn primary compact">[ CHECK REACHABILITY ]</button>
      </div>
      ${reachHtml}`;

    el('btn-net-ping-run').onclick = async () => {
      const target = el('net-ping-target').value.trim();
      const count = Number(el('net-ping-count').value) || 4;
      const timeoutMs = Number(el('net-ping-timeout').value) || 2000;
      netState.pingResult = await runNetAction('net_ping', { Target: target, Count: count, TimeoutMs: timeoutMs }, 'PINGING TARGET');
      renderConnectivityTab();
    };
    el('btn-net-reach-run').onclick = async () => {
      const server = el('net-reach-server').value.trim();
      const printer = el('net-reach-printer').value.trim();
      netState.reachResult = await runNetAction('net_reach', { Server: server, Printer: printer }, 'CHECKING REACHABILITY');
      renderConnectivityTab();
    };
  }

  async function renderIpConfigTab(forceRefresh = false) {
    const reqId = netState.reqId;
    const body = el('network-tab-body');
    const actions = el('network-tab-actions');
    el('network-tab-title').textContent = 'IP CONFIGURATION & ADAPTERS';
    actions.innerHTML = '<button id="btn-net-ip-refresh" class="retro-btn compact">[ REFRESH ]</button>';
    el('btn-net-ip-refresh').onclick = () => renderIpConfigTab(true);

    if (!netState.ipConfig || forceRefresh) {
      body.innerHTML = '<div class="mono muted">Querying local network adapters (works offline)...</div>';
      const res = await runNetAction('net_ipconfig', {}, 'READING IP CONFIG');
      if (reqId !== netState.reqId) return;
      netState.ipConfig = res;
    }

    const res = netState.ipConfig;
    const adapters = (res && res.data && Array.isArray(res.data.adapters)) ? res.data.adapters : [];
    if (!adapters.length) {
      body.innerHTML = `<div class="empty-state"><h2>${res && res.status === 'error' ? 'ERROR' : 'UNKNOWN'}</h2><p>${esc(res?.summary || 'No network adapter information available.')}</p></div>`;
      return;
    }

    body.innerHTML = `
      <div class="callout info" style="margin-bottom:10px;">
        <div><b>SUMMARY:</b> ${esc(res.summary)}</div>
        ${statusBadge(res.status)}
      </div>
      <table class="retro-table">
        <thead><tr><th>Adapter</th><th>Status</th><th>MAC</th><th>IPv4 / Mask</th><th>Gateway</th><th>DHCP</th><th>DNS</th><th>Speed</th></tr></thead>
        <tbody>${adapters.map((a) => `
          <tr>
            <td><b>${esc(a.name)}</b><div class="kv-label mono">${esc(a.description || 'Unknown')}</div></td>
            <td>${statusBadge(a.status)}</td>
            <td class="cell-mono">${esc(a.macAddress || 'Unknown')}</td>
            <td class="cell-mono cell-wrap">${esc(a.ipv4 || 'Unknown')}<div class="kv-label mono">${esc(a.subnetMask || 'Unknown')}</div></td>
            <td class="cell-mono">${esc(a.gateway || 'Unknown')}</td>
            <td class="cell-mono">${esc(a.dhcpEnabled || 'Unknown')}</td>
            <td class="cell-mono cell-wrap">${esc(Array.isArray(a.dnsServers) && a.dnsServers.length ? a.dnsServers.join(', ') : 'Unknown')}</td>
            <td class="cell-mono">${esc(a.linkSpeed || 'Unknown')}</td>
          </tr>`).join('')}
        </tbody>
      </table>`;
  }

  function renderDnsTab() {
    const body = el('network-tab-body');
    const actions = el('network-tab-actions');
    el('network-tab-title').textContent = 'DNS LOOKUP & CACHE';
    actions.innerHTML = '<button id="btn-net-dns-flush" class="retro-btn compact">[ FLUSH DNS ]</button>';

    const dr = netState.dnsResult;
    const configured = (dr && dr.data && Array.isArray(dr.data.configuredServers)) ? dr.data.configuredServers : [];
    const rows = (dr && dr.data && Array.isArray(dr.data.rows)) ? dr.data.rows : [];

    body.innerHTML = `
      <div class="net-form-row">
        <label class="mono">Hostname <input id="net-dns-name" type="text" value="${esc(dr?.data?.name || 'microsoft.com')}" /></label>
        <label class="mono">Type
          <select id="net-dns-type">
            ${['A', 'AAAA', 'CNAME', 'MX', 'TXT'].map((t) => `<option value="${t}" ${(dr?.data?.recordType || 'A') === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
        </label>
        <label class="mono">DNS Server <input id="net-dns-server" type="text" placeholder="system default" value="${esc(dr?.data?.server || '')}" /></label>
        <button id="btn-net-dns-run" class="retro-btn primary compact">[ LOOKUP ]</button>
      </div>
      ${configured.length ? `<div class="kv-label mono" style="margin-top:8px;">CONFIGURED DNS: ${esc(configured.join(', '))}</div>` : ''}
      ${dr ? `
        <div class="callout ${dr.status === 'ok' ? 'info' : 'warning'}" style="margin-top:10px;">
          <div><b>RESULT:</b> ${esc(dr.summary)}</div>
          ${statusBadge(dr.status)}
        </div>
        ${rows.length
          ? `<table class="retro-table" style="margin-top:8px;"><thead><tr><th>Name</th><th>Type</th><th>Value</th><th>TTL</th></tr></thead><tbody>${
              rows.map((r) => `<tr><td class="cell-mono">${esc(r.name)}</td><td class="cell-mono">${esc(r.type)}</td><td class="cell-mono cell-wrap">${esc(r.value)}</td><td class="cell-mono">${esc(r.ttl)}</td></tr>`).join('')
            }</tbody></table>`
          : `<div class="empty-inline mono" style="margin-top:8px;">${esc((dr.messages || []).join(' | ') || 'No matching DNS records returned.')}</div>`}
      ` : '<div class="empty-inline mono" style="margin-top:8px;">Enter a hostname and record type to query DNS.</div>'}`;

    el('btn-net-dns-run').onclick = async () => {
      const name = el('net-dns-name').value.trim();
      const recordType = el('net-dns-type').value;
      const server = el('net-dns-server').value.trim();
      netState.dnsResult = await runNetAction('net_dns', { Name: name, Server: server, RecordType: recordType }, 'QUERYING DNS');
      renderDnsTab();
    };
    el('btn-net-dns-flush').onclick = async () => {
      const res = await runNetAction('dns_flush', {}, 'FLUSHING DNS CACHE');
      toast(res.summary || 'DNS flush finished', res.status === 'ok' ? 'success' : 'error');
    };
  }

  async function renderPortsTab(forceRefresh = false) {
    const reqId = netState.reqId;
    const body = el('network-tab-body');
    const actions = el('network-tab-actions');
    el('network-tab-title').textContent = 'PORTS & ACTIVE CONNECTIONS';
    actions.innerHTML = '<button id="btn-net-conn-refresh" class="retro-btn compact">[ REFRESH ]</button>';
    el('btn-net-conn-refresh').onclick = () => renderPortsTab(true);

    if (!netState.connData || forceRefresh) {
      body.innerHTML = '<div class="mono muted">Loading listening ports and active connections...</div>';
      const res = await runNetAction('net_connections', { State: netState.connFilter, Limit: 250 }, 'SCANNING CONNECTIONS');
      if (reqId !== netState.reqId) return;
      netState.connData = res;
    }

    const pr = netState.portResult;
    const cd = netState.connData;
    const allRows = (cd && cd.data && Array.isArray(cd.data.rows)) ? cd.data.rows : [];
    const q = netState.connSearch.trim().toLowerCase();
    const rows = q
      ? allRows.filter((r) => `${r.protocol} ${r.localAddress}:${r.localPort} ${r.remoteAddress}:${r.remotePort} ${r.processName} ${r.state}`.toLowerCase().includes(q))
      : allRows;

    body.innerHTML = `
      <div class="net-form-row">
        <label class="mono">Host <input id="net-port-target" type="text" value="${esc(pr?.data?.target || 'www.microsoft.com')}" /></label>
        <label class="mono">Port <input id="net-port-num" type="number" min="1" max="65535" value="${esc(pr?.data?.port || 443)}" style="width:90px;" /></label>
        <label class="mono">Timeout ms <input id="net-port-timeout" type="number" min="200" max="15000" value="2000" style="width:90px;" /></label>
        <button id="btn-net-port-run" class="retro-btn primary compact">[ TEST TCP PORT ]</button>
      </div>
      ${pr ? `<div class="callout ${pr.status === 'ok' ? 'info' : 'warning'}" style="margin-top:8px;"><div><b>TCP TEST:</b> ${esc(pr.summary)}</div>${statusBadge(pr.data?.state || pr.status)}</div>` : ''}
      <hr style="border:none;border-top:1px dashed var(--border);margin:14px 0;" />
      <div class="net-form-row">
        <label class="mono">Filter
          <select id="net-conn-state">
            ${['All', 'Listen', 'Established'].map((s) => `<option value="${s}" ${netState.connFilter === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </label>
        <input id="net-conn-search" type="text" placeholder="Filter by port, IP, or process..." value="${esc(netState.connSearch)}" />
        <span class="badge info">${esc(cd?.summary || '0 connections')}</span>
      </div>
      ${rows.length
        ? `<table class="retro-table" style="margin-top:8px;"><thead><tr><th>Proto</th><th>Local</th><th>Remote</th><th>State</th><th>PID</th><th>Process</th></tr></thead><tbody>${
            rows.map((r) => `<tr><td class="cell-mono">${esc(r.protocol)}</td><td class="cell-mono">${esc(r.localAddress)}:${esc(r.localPort)}</td><td class="cell-mono">${esc(r.remoteAddress)}:${esc(r.remotePort)}</td><td>${esc(r.state)}</td><td class="cell-mono">${esc(r.pid)}</td><td class="cell-mono">${esc(r.processName || 'Unknown')}</td></tr>`).join('')
          }</tbody></table>`
        : '<div class="empty-inline mono" style="margin-top:8px;">No matching connections found.</div>'}`;

    el('btn-net-port-run').onclick = async () => {
      const target = el('net-port-target').value.trim();
      const port = Number(el('net-port-num').value);
      const timeoutMs = Number(el('net-port-timeout').value) || 2000;
      netState.portResult = await runNetAction('net_port', { Target: target, Port: port, TimeoutMs: timeoutMs }, 'TESTING TCP PORT');
      renderPortsTab(false);
    };
    el('net-conn-state').onchange = () => {
      netState.connFilter = el('net-conn-state').value;
      renderPortsTab(true);
    };
    el('net-conn-search').oninput = () => {
      netState.connSearch = el('net-conn-search').value;
      renderPortsTab(false);
    };
  }

  async function renderRoutingTab() {
    const reqId = netState.reqId;
    const body = el('network-tab-body');
    const actions = el('network-tab-actions');
    el('network-tab-title').textContent = 'ROUTING & TRACEROUTE';
    actions.innerHTML = '<button id="btn-net-routes-refresh" class="retro-btn compact">[ REFRESH ROUTES ]</button>';
    el('btn-net-routes-refresh').onclick = async () => {
      netState.ipConfig = await runNetAction('net_ipconfig', {}, 'READING ROUTES');
      if (reqId === netState.reqId) renderRoutingTab();
    };

    if (!netState.ipConfig) {
      const res = await runNetAction('net_ipconfig', {}, 'READING ROUTES');
      if (reqId !== netState.reqId) return;
      netState.ipConfig = res;
    }

    const tr = netState.traceResult;
    const routes = (netState.ipConfig && netState.ipConfig.data && Array.isArray(netState.ipConfig.data.routes)) ? netState.ipConfig.data.routes : [];
    const hops = (tr && tr.data && Array.isArray(tr.data.rows)) ? tr.data.rows : [];

    body.innerHTML = `
      <div class="net-form-row">
        <label class="mono">Target <input id="net-trace-target" type="text" value="${esc(tr?.data?.target || '8.8.8.8')}" /></label>
        <label class="mono">Max Hops <input id="net-trace-hops" type="number" min="1" max="30" value="15" style="width:70px;" /></label>
        <button id="btn-net-trace-run" class="retro-btn primary compact">[ TRACE ROUTE ]</button>
      </div>
      ${tr ? `
        <div class="callout ${tr.status === 'ok' ? 'info' : 'warning'}" style="margin-top:10px;">
          <div><b>TRACE:</b> ${esc(tr.summary)}</div>
          ${statusBadge(tr.status)}
        </div>
        ${hops.length
          ? `<table class="retro-table" style="margin-top:8px;"><thead><tr><th>Hop</th><th>RTT 1</th><th>RTT 2</th><th>RTT 3</th><th>Address</th></tr></thead><tbody>${
              hops.map((h) => `<tr><td class="cell-mono">${esc(h.hop)}</td><td class="cell-mono">${esc(h.rtt1)}</td><td class="cell-mono">${esc(h.rtt2)}</td><td class="cell-mono">${esc(h.rtt3)}</td><td class="cell-mono">${esc(h.address)}</td></tr>`).join('')
            }</tbody></table>`
          : ''}
      ` : '<div class="empty-inline mono" style="margin-top:8px;">Run traceroute to inspect intermediate hops.</div>'}
      <h3 style="margin-top:16px;">LOCAL IPV4 ROUTES (${routes.length})</h3>
      ${routes.length
        ? `<table class="retro-table" style="margin-top:6px;"><thead><tr><th>Destination</th><th>Next Hop</th><th>Interface</th><th>Metric</th></tr></thead><tbody>${
            routes.map((r) => `<tr><td class="cell-mono">${esc(r.destination)}</td><td class="cell-mono">${esc(r.nextHop)}</td><td>${esc(r.interfaceAlias)}</td><td class="cell-mono">${esc(r.metric)}</td></tr>`).join('')
          }</tbody></table>`
        : '<div class="empty-inline mono">No local route table entries available.</div>'}`;

    el('btn-net-trace-run').onclick = async () => {
      const target = el('net-trace-target').value.trim();
      const maxHops = Number(el('net-trace-hops').value) || 15;
      netState.traceResult = await runNetAction('net_trace', { Target: target, MaxHops: maxHops }, 'TRACING ROUTE');
      renderRoutingTab();
    };
  }

  async function renderWifiTab(forceRefresh = false) {
    const reqId = netState.reqId;
    const body = el('network-tab-body');
    const actions = el('network-tab-actions');
    el('network-tab-title').textContent = 'WI-FI & SAVED PROFILES';
    actions.innerHTML = '<button id="btn-net-wifi-refresh" class="retro-btn compact">[ REFRESH ]</button>';
    el('btn-net-wifi-refresh').onclick = () => renderWifiTab(true);

    if (!netState.wifiData || forceRefresh) {
      body.innerHTML = '<div class="mono muted">Reading Wi-Fi adapter metadata and saved profile names...</div>';
      const res = await runNetAction('net_wifi_profiles', {}, 'READING WI-FI INFO');
      if (reqId !== netState.reqId) return;
      netState.wifiData = res;
    }

    const res = netState.wifiData;
    const d = (res && res.data) || {};
    const rows = Array.isArray(d.rows) ? d.rows : [];

    body.innerHTML = `
      <div class="callout info" style="margin-bottom:10px;">
        <div><b>SECURITY NOTICE:</b> Stored Wi-Fi passwords/keys are never accessed, read, or logged by IT Toolkit.</div>
        ${statusBadge(res?.status === 'unsupported' ? 'unknown' : res?.status)}
      </div>
      <div class="kv-grid" style="margin-bottom:12px;">
        <div><div class="kv-label">Adapter</div><div class="kv-value mono">${esc(d.adapterName || 'Unknown')}</div></div>
        <div><div class="kv-label">State</div><div class="kv-value mono">${esc(d.interfaceState || 'Unknown')}</div></div>
        <div><div class="kv-label">SSID</div><div class="kv-value mono">${esc(d.connectedSsid || 'Not connected')}</div></div>
        <div><div class="kv-label">Signal</div><div class="kv-value mono">${esc(d.signalPct !== null && d.signalPct !== undefined ? `${d.signalPct}%` : 'Unknown')}</div></div>
        <div><div class="kv-label">Radio Type</div><div class="kv-value mono">${esc(d.radioType || 'Unknown')}</div></div>
        <div><div class="kv-label">Channel</div><div class="kv-value mono">${esc(d.channel || 'Unknown')}</div></div>
        <div><div class="kv-label">RX / TX (Mbps)</div><div class="kv-value mono">${esc(`${d.receiveRate || 'Unknown'} / ${d.transmitRate || 'Unknown'}`)}</div></div>
      </div>
      <h3>SAVED PROFILE NAMES (${rows.length})</h3>
      ${rows.length
        ? `<table class="retro-table" style="margin-top:6px;"><thead><tr><th>Profile Name</th><th>Connected</th></tr></thead><tbody>${
            rows.map((r) => `<tr><td class="cell-mono">${esc(r.profile)}</td><td>${esc(r.connected)}</td></tr>`).join('')
          }</tbody></table>`
        : `<div class="empty-inline mono">${esc(res?.summary || 'No saved Wi-Fi profiles found or adapter unavailable.')}</div>`}`;
  }

  async function renderProfilesTab() {
    const body = el('network-tab-body');
    const actions = el('network-tab-actions');
    el('network-tab-title').textContent = 'NETWORK PROFILES & AUTHORIZED DISCOVERY';
    actions.innerHTML = `
      <button id="btn-net-prof-new" class="retro-btn compact primary">[ + NEW PROFILE ]</button>
      <button id="btn-net-prof-import" class="retro-btn compact">[ IMPORT JSON ]</button>
      <button id="btn-net-prof-export" class="retro-btn compact">[ EXPORT JSON ]</button>`;

    try {
      netState.profiles = await window.ittoolkit.network.listProfiles();
    } catch (_) {
      netState.profiles = [];
    }

    const br = netState.bundleResult;
    const dr = netState.discoverResult;

    body.innerHTML = `
      <table class="retro-table">
        <thead><tr><th>Profile</th><th>Description</th><th>Scope</th><th>Actions</th></tr></thead>
        <tbody>${netState.profiles.map((p) => `
          <tr>
            <td><b>${esc(p.name)}</b><div class="kv-label mono">${esc(p.id)}</div></td>
            <td>${esc(p.description || '')}</td>
            <td><span class="badge ${p.builtIn ? 'info' : 'primary'}">${p.builtIn ? 'BUILT-IN' : 'CUSTOM'}</span></td>
            <td class="inline-actions">
              <button class="retro-btn compact primary" data-net-prof-run="${esc(p.id)}">[ RUN BUNDLE ]</button>
              ${p.builtIn ? '' : `<button class="retro-btn compact danger" data-net-prof-del="${esc(p.id)}">[ DELETE ]</button>`}
            </td>
          </tr>`).join('')}
        </tbody>
      </table>
      ${br ? `
        <div class="callout ${br.status === 'ok' ? 'info' : 'warning'}" style="margin-top:12px;">
          <div><b>LAST BUNDLE:</b> ${esc(br.summary)}</div>
          <div class="inline-actions">
            <button id="btn-net-open-html" class="retro-btn compact">[ OPEN HTML ]</button>
            <button id="btn-net-open-json" class="retro-btn compact">[ OPEN JSON ]</button>
          </div>
        </div>
        ${br.report && Array.isArray(br.report.checks) ? `
          <table class="retro-table" style="margin-top:8px;"><thead><tr><th>Check</th><th>Target</th><th>Status</th><th>Summary</th></tr></thead><tbody>${
            br.report.checks.map((c) => `<tr><td>${esc(c.name)}</td><td class="cell-mono">${esc(c.target || '-')}</td><td>${statusBadge(c.status)}</td><td class="cell-wrap">${esc(c.summary)}</td></tr>`).join('')
          }</tbody></table>` : ''}
      ` : ''}
      <hr style="border:none;border-top:1px dashed var(--border);margin:16px 0;" />
      <h3>AUTHORIZED SUBNET DISCOVERY (PRIVATE RFC1918 /24–/30 ONLY)</h3>
      <div class="net-form-row" style="margin-top:8px;">
        <label class="mono">Subnet CIDR <input id="net-disc-cidr" type="text" placeholder="192.168.1.0/24" value="${esc(dr?.data?.subnet || '')}" /></label>
        <label class="mono">Timeout ms <input id="net-disc-timeout" type="number" min="100" max="2000" value="400" style="width:80px;" /></label>
        <label class="mono">Concurrency <input id="net-disc-conc" type="number" min="1" max="32" value="16" style="width:70px;" /></label>
        <button id="btn-net-disc-run" class="retro-btn compact primary">[ SCAN SUBNET ]</button>
      </div>
      <label class="mono" style="display:flex;align-items:center;gap:8px;margin-top:8px;">
        <input id="net-disc-auth" type="checkbox" />
        I confirm I am explicitly authorized to scan this local private subnet.
      </label>
      ${dr ? `
        <div class="callout ${dr.status === 'ok' ? 'info' : 'warning'}" style="margin-top:10px;">
          <div><b>DISCOVERY:</b> ${esc(dr.summary)}</div>
          ${statusBadge(dr.status)}
        </div>
        ${dr.data && Array.isArray(dr.data.rows) && dr.data.rows.length
          ? `<table class="retro-table" style="margin-top:8px;"><thead><tr><th>IP Address</th><th>RTT (ms)</th><th>MAC Address</th><th>Status</th></tr></thead><tbody>${
              dr.data.rows.map((r) => `<tr><td class="cell-mono">${esc(r.ip)}</td><td class="cell-mono">${esc(r.rttMs)}</td><td class="cell-mono">${esc(r.mac || 'Unknown')}</td><td>${esc(r.status)}</td></tr>`).join('')
            }</tbody></table>`
          : ''}
      ` : ''}`;

    body.querySelectorAll('[data-net-prof-run]').forEach((b) => {
      b.onclick = () => {
        netState.selectedProfileId = b.dataset.netProfRun;
        runBundle(netState.selectedProfileId);
      };
    });
    body.querySelectorAll('[data-net-prof-del]').forEach((b) => {
      b.onclick = async () => {
        await window.ittoolkit.network.deleteProfile(b.dataset.netProfDel);
        toast('Profile deleted', 'info');
        renderProfilesTab();
      };
    });
    if (el('btn-net-open-html')) {
      el('btn-net-open-html').onclick = () => window.ittoolkit.system.openPath(br.htmlPath);
    }
    if (el('btn-net-open-json')) {
      el('btn-net-open-json').onclick = () => window.ittoolkit.system.openPath(br.jsonPath);
    }

    el('btn-net-prof-new').onclick = async () => {
      const openFormModal = netState.deps && netState.deps.openFormModal;
      if (!openFormModal) return;
      const result = await openFormModal({
        title: 'New Network Profile',
        okLabel: 'SAVE',
        html: `
          <div class="form-field"><label>Profile Name</label><input id="np-name" type="text" placeholder="e.g. Lab Room 204" /></div>
          <div class="form-field"><label>Description</label><input id="np-desc" type="text" placeholder="Campus gateway, DNS, printer" /></div>
          <div class="form-field"><label>Ping Targets (comma-separated)</label><input id="np-ping" type="text" placeholder="blank = gateway, or 192.168.1.1" /></div>
          <div class="form-field"><label>DNS Hosts (comma-separated)</label><input id="np-dns" type="text" value="microsoft.com" /></div>
          <div class="form-field"><label>DNS Server (optional)</label><input id="np-dns-srv" type="text" /></div>
          <div class="form-field"><label>File Server (optional)</label><input id="np-srv" type="text" /></div>
          <div class="form-field"><label>Printer (optional)</label><input id="np-prt" type="text" /></div>
          <div class="form-field"><label>Trace Target (optional)</label><input id="np-trace" type="text" /></div>`,
        onConfirm: (root) => {
          const name = root.querySelector('#np-name').value.trim();
          if (!name) { toast('Profile name is required', 'error'); return false; }
          const splitList = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
          return {
            name,
            description: root.querySelector('#np-desc').value.trim(),
            pingTargets: splitList(root.querySelector('#np-ping').value).length ? splitList(root.querySelector('#np-ping').value) : [''],
            dnsHosts: splitList(root.querySelector('#np-dns').value),
            dnsServer: root.querySelector('#np-dns-srv').value.trim(),
            fileServer: root.querySelector('#np-srv').value.trim(),
            printer: root.querySelector('#np-prt').value.trim(),
            traceTarget: root.querySelector('#np-trace').value.trim(),
            includeIpConfig: true,
            includeWifi: true,
            includeConnections: false,
          };
        },
      });
      if (!result) return;
      try {
        await window.ittoolkit.network.saveProfile(result);
        toast(`Saved profile "${result.name}"`, 'success');
        renderProfilesTab();
      } catch (e) {
        toast(`Could not save profile: ${e.message || e}`, 'error');
      }
    };

    el('btn-net-prof-export').onclick = async () => {
      const openFormModal = netState.deps && netState.deps.openFormModal;
      const json = await window.ittoolkit.network.exportProfiles();
      if (openFormModal) {
        await openFormModal({
          title: 'Export Network Profiles JSON',
          okLabel: 'CLOSE',
          hideCancel: true,
          html: `<div class="form-field"><textarea readonly rows="12" class="mono" style="width:100%;">${esc(json)}</textarea></div>`,
        });
      }
    };

    el('btn-net-prof-import').onclick = async () => {
      const openFormModal = netState.deps && netState.deps.openFormModal;
      if (!openFormModal) return;
      const rawJson = await openFormModal({
        title: 'Import Network Profiles JSON',
        okLabel: 'IMPORT',
        html: '<div class="form-field"><label>Paste exported profiles JSON</label><textarea id="np-import-json" rows="10" class="mono" style="width:100%;"></textarea></div>',
        onConfirm: (root) => root.querySelector('#np-import-json').value.trim(),
      });
      if (!rawJson) return;
      try {
        const out = await window.ittoolkit.network.importProfiles(rawJson);
        toast(`Imported ${out.importedCount} profile(s)`, 'success');
        renderProfilesTab();
      } catch (e) {
        toast(`Import failed: ${e.message || e}`, 'error');
      }
    };

    el('btn-net-disc-run').onclick = async () => {
      const cidr = el('net-disc-cidr').value.trim();
      const authorized = Boolean(el('net-disc-auth').checked);
      const timeoutMs = Number(el('net-disc-timeout').value) || 400;
      const concurrency = Number(el('net-disc-conc').value) || 16;
      if (!authorized) {
        toast('Check the explicit authorization box before scanning a subnet', 'warning');
        return;
      }
      netState.discoverResult = await runNetAction('net_discover', {
        SubnetCidr: cidr,
        Authorized: true,
        TimeoutMs: timeoutMs,
        Concurrency: concurrency,
      }, 'SCANNING SUBNET');
      renderProfilesTab();
    };
  }

  function loadTab(tab) {
    netState.reqId++;
    netState.activeTab = tab;
    updateOfflineBadge();
    document.querySelectorAll('[data-net-tab]').forEach((b) => {
      b.classList.toggle('primary', b.dataset.netTab === tab);
    });
    if (tab === 'connectivity') renderConnectivityTab();
    else if (tab === 'ipconfig') renderIpConfigTab(false);
    else if (tab === 'dns') renderDnsTab();
    else if (tab === 'ports') renderPortsTab(false);
    else if (tab === 'routing') renderRoutingTab();
    else if (tab === 'wifi') renderWifiTab(false);
    else if (tab === 'profiles') renderProfilesTab();
  }

  function init(deps) {
    netState.deps = deps;
    document.querySelectorAll('[data-net-tab]').forEach((b) => {
      b.onclick = () => loadTab(b.dataset.netTab);
    });
    const bundleBtn = el('btn-net-bundle');
    if (bundleBtn) bundleBtn.onclick = () => runBundle(netState.selectedProfileId);
    const cancelBtn = el('btn-net-cancel');
    if (cancelBtn) {
      cancelBtn.onclick = async () => {
        await window.ittoolkit.network.cancel();
        toast('Network task cancelled', 'warning');
      };
    }
  }

  window.NetworkToolbox = {
    init,
    loadTab,
    onActivate: () => loadTab(netState.activeTab),
    render: () => loadTab(netState.activeTab),
  };
})();
