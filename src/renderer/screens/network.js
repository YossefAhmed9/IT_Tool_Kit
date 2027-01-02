(() => {
  'use strict';

  const SAFE_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.\-:_]{0,253}$/;
  const SAFE_CIDR_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;

  const NET_TABS = [
    { id: 'connectivity', label: 'Connectivity' },
    { id: 'ip', label: 'IP Configuration' },
    { id: 'dns', label: 'DNS' },
    { id: 'ports', label: 'Ports & Connections' },
    { id: 'routing', label: 'Routing' },
    { id: 'wifi', label: 'Wi-Fi' },
    { id: 'profiles', label: 'Network Profiles' },
  ];

  const BUNDLE_CHECK_DEFS = [
    { id: 'net_adapters_ip', label: 'Adapters & IP', defaultChecked: true },
    { id: 'net_reach', label: 'Reachability', defaultChecked: true },
    { id: 'net_ping', label: 'Ping', defaultChecked: true },
    { id: 'net_dns', label: 'DNS Lookup', defaultChecked: true },
    { id: 'net_port', label: 'TCP Port Check', defaultChecked: false },
    { id: 'net_trace', label: 'Traceroute', defaultChecked: false },
    { id: 'net_wifi_profiles', label: 'Wi-Fi Profiles', defaultChecked: true },
    { id: 'net_connections', label: 'Active Connections', defaultChecked: true },
  ];

  const localState = {
    mounted: false,
    ctx: null,
    root: null,
    activeTab: 'connectivity',
    profilesLoaded: false,
    profiles: [],
    selectedProfileIds: new Set(),
    activeBundleProfileId: '',
    lastBundleReport: null,
    adaptersData: null,
    routes: [],
    connectionsData: null,
    activeRuns: {},
    runSeq: 0,
  };

  function getCtx() {
    return localState.ctx || {};
  }

  function esc(val) {
    const fn = getCtx().escapeHtml;
    if (typeof fn === 'function') return fn(val);
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function asciiBar(pct) {
    const fn = getCtx().asciiBar;
    if (typeof fn === 'function') return fn(pct);
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    const filled = Math.round((clamped / 100) * 20);
    return `[${'█'.repeat(filled)}${'░'.repeat(20 - filled)}] ${clamped}%`;
  }

  function barTone(pct) {
    const fn = getCtx().barTone;
    if (typeof fn === 'function') return fn(pct);
    const n = Number(pct) || 0;
    if (n >= 90) return 'error';
    if (n >= 70) return 'warn';
    return 'ok';
  }

  function toast(msg, kind = 'info', durationMs = 2800) {
    const fn = getCtx().showToast;
    if (typeof fn === 'function') fn(msg, kind, durationMs);
  }

  function setBusy(delta, label) {
    const fn = getCtx().setBusy;
    if (typeof fn === 'function') fn(delta, label);
  }

  function confirmAction(title, desc, cmd, runLabel = 'RUN', isDanger = false) {
    const fn = getCtx().confirmAction;
    if (typeof fn === 'function') return fn(title, desc, cmd, runLabel, isDanger);
    return Promise.resolve(false);
  }

  function openFormModal(opts) {
    const fn = getCtx().openFormModal;
    if (typeof fn === 'function') return fn(opts);
    return Promise.resolve(null);
  }

  function q(id) {
    return document.getElementById(id);
  }

  function makeRunId(prefix) {
    localState.runSeq += 1;
    const safePrefix = String(prefix || 'net').replace(/[^A-Za-z0-9_-]/g, '');
    return `${safePrefix}_${Date.now()}_${localState.runSeq}`;
  }

  function clampInt(raw, min, max, fallback) {
    const n = Number.parseInt(String(raw), 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function isUnknownValue(val) {
    if (val === null || val === undefined) return true;
    const s = String(val).trim();
    return s === '' || s.toLowerCase() === 'unknown';
  }

  function unknownBadge() {
    return '<span class="badge">UNKNOWN</span>';
  }

  function valueOrUnknown(val, suffix = '') {
    if (isUnknownValue(val)) return unknownBadge();
    return esc(String(val) + suffix);
  }

  function monoValueOrUnknown(val, suffix = '') {
    if (isUnknownValue(val)) return unknownBadge();
    return `<span class="mono">${esc(String(val) + suffix)}</span>`;
  }

  function statusTone(status) {
    const s = String(status || '').toLowerCase();
    if (s === 'ok' || s === 'pass' || s === 'open' || s === 'up' || s === 'reply' || s === 'reached' || s === 'enabled' || s === 'yes' || s === 'alive') {
      return 'success';
    }
    if (s === 'warn' || s === 'warning' || s === 'partial' || s === 'cancelled' || s === 'canceled' || s === 'timeout' || s === 'filtered/timeout' || s === 'disconnected') {
      return 'warning';
    }
    if (s === 'fail' || s === 'error' || s === 'closed' || s === 'disabled' || s === 'blocked') {
      return 'error';
    }
    if (s === 'unsupported') {
      return 'info';
    }
    return '';
  }

  function statusBadge(status, labelOverride) {
    const label = labelOverride || (isUnknownValue(status) ? 'UNKNOWN' : String(status).toUpperCase());
    const tone = statusTone(status);
    return `<span class="badge${tone ? ` ${tone}` : ''}">${esc(label)}</span>`;
  }

  function statusLedAndBadge(status, labelOverride) {
    const tone = statusTone(status);
    return `<span class="net-status-cell"><span class="led${tone ? ` ${tone}` : ''}"></span>${statusBadge(status, labelOverride)}</span>`;
  }

  function isValidSafeHost(val) {
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    return trimmed.length > 0 && trimmed.length <= 254 && SAFE_HOST_RE.test(trimmed);
  }

  function validateCidrInput(raw) {
    const cidr = String(raw || '').trim();
    const match = SAFE_CIDR_RE.exec(cidr);
    if (!match) {
      return { ok: false, error: 'Enter an IPv4 CIDR subnet such as 192.168.1.0/24 (/24 to /32).' };
    }
    for (let i = 1; i <= 4; i += 1) {
      const part = match[i];
      const num = Number(part);
      if (!Number.isInteger(num) || num < 0 || num > 255 || String(num) !== part) {
        return { ok: false, error: `Invalid IPv4 octet "${part}" in CIDR subnet.` };
      }
    }
    const prefixRaw = match[5];
    const prefix = Number(prefixRaw);
    if (!Number.isInteger(prefix) || prefix < 24 || prefix > 32 || String(prefix) !== prefixRaw) {
      return { ok: false, error: 'Subnet prefix must be between /24 and /32.' };
    }
    return { ok: true, cidr };
  }

  function parsePortCheckText(raw) {
    const s = String(raw || '').trim();
    if (!s) return { ok: true, portChecks: [] };
    const lastColon = s.lastIndexOf(':');
    if (lastColon <= 0 || lastColon === s.length - 1) {
      return { ok: false, error: 'TCP Port Check must use host:port format (e.g. www.microsoft.com:443).' };
    }
    const target = s.slice(0, lastColon).trim();
    const portStr = s.slice(lastColon + 1).trim();
    if (!isValidSafeHost(target)) {
      return { ok: false, error: `Invalid host in TCP Port Check: "${target}".` };
    }
    if (!/^\d+$/.test(portStr)) {
      return { ok: false, error: 'Port must be an integer between 1 and 65535.' };
    }
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: 'Port must be an integer between 1 and 65535.' };
    }
    return { ok: true, portChecks: [{ target, port }] };
  }

  function errMessage(res, fallback) {
    if (!res) return fallback || 'No response received.';
    if (Array.isArray(res.messages) && res.messages.length > 0) {
      return res.messages.join(' | ');
    }
    return res.summary || res.error || fallback || 'Operation failed.';
  }

  function isCancelledResult(res) {
    if (!res) return false;
    const st = String(res.status || '').toLowerCase();
    if (st === 'cancelled' || st === 'canceled' || res.cancelled === true || res.canceled === true) {
      return true;
    }
    const msg = `${res.summary || ''} ${(Array.isArray(res.messages) ? res.messages.join(' ') : '')}`.toLowerCase();
    return msg.includes('cancelled by user') || msg.includes('canceled by user');
  }

  function showProgress(elId, percent, text) {
    const el = q(elId);
    if (!el) return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    el.classList.remove('hidden');
    el.innerHTML = `<span class="ascii-bar">${esc(asciiBar(pct))}</span> <span class="mono muted">${esc(text || 'Working...')}</span>`;
  }

  function hideProgress(elId) {
    const el = q(elId);
    if (!el) return;
    el.classList.add('hidden');
    el.textContent = '';
  }

  function updateGlobalStatusBadge() {
    const badge = q('net-status-badge');
    if (!badge) return;
    const activeKeys = Object.keys(localState.activeRuns);
    if (activeKeys.length > 0) {
      badge.textContent = `RUNNING (${activeKeys.length})`;
      badge.className = 'badge primary';
      badge.classList.remove('hidden');
      return;
    }
    if (localState.adaptersData && localState.adaptersData.offline === true) {
      badge.textContent = 'OFFLINE / NO IP';
      badge.className = 'badge warning';
      badge.classList.remove('hidden');
      return;
    }
    badge.classList.add('hidden');
  }

  function setRunControls(opKey, isRunning) {
    const runBtnMap = {
      ping: ['net-ping-run', 'net-ping-cancel'],
      reach: ['net-reach-run', null],
      scan: ['net-scan-run', 'net-scan-cancel'],
      ip: ['net-ip-refresh', 'net-routes-refresh'],
      dns: ['net-dns-run', null],
      port: ['net-port-run', null],
      connections: ['net-conn-run', null],
      trace: ['net-trace-run', 'net-trace-cancel'],
      wifi: ['net-wifi-refresh', null],
      bundle: ['net-bundle-run', 'net-bundle-cancel'],
    };
    const pair = runBtnMap[opKey];
    if (!pair) return;
    const [primaryId, secondaryId] = pair;
    const primary = primaryId ? q(primaryId) : null;
    const secondary = secondaryId ? q(secondaryId) : null;

    if (opKey === 'scan') {
      const auth = q('net-scan-auth');
      if (primary) primary.disabled = isRunning || !(auth && auth.checked);
      if (secondary) secondary.disabled = !isRunning;
    } else if (opKey === 'ip') {
      if (primary) primary.disabled = isRunning;
      if (secondary) secondary.disabled = isRunning;
    } else {
      if (primary) primary.disabled = isRunning;
      if (secondary) secondary.disabled = !isRunning;
    }
    updateGlobalStatusBadge();
  }

  async function cancelOperation(opKey) {
    const runId = localState.activeRuns[opKey];
    if (!runId) return;
    const cancelFn = window.ittoolkit && window.ittoolkit.scripts && window.ittoolkit.scripts.cancel;
    if (typeof cancelFn !== 'function') {
      toast('Cancel API is unavailable', 'error');
      return;
    }
    try {
      await cancelFn(runId);
      toast(`Cancellation requested (${opKey})`, 'warning', 2000);
    } catch (err) {
      toast(`Cancel failed: ${err.message || err}`, 'error');
    }
  }

  async function callNetworkTool(actionId, params, opKey, progressId, busyLabel) {
    const netApi = window.ittoolkit && window.ittoolkit.network;
    if (!netApi || typeof netApi.runTool !== 'function') {
      toast('Network IPC bridge is unavailable', 'error');
      return null;
    }
    if (localState.activeRuns[opKey]) {
      toast('This operation is already running', 'warning', 1800);
      return null;
    }

    const runId = makeRunId(opKey);
    localState.activeRuns[opKey] = runId;
    setRunControls(opKey, true);
    if (progressId) showProgress(progressId, 5, busyLabel || `Running ${actionId}...`);
    setBusy(1, busyLabel || actionId.toUpperCase());

    try {
      const res = await netApi.runTool(actionId, params || {}, runId);
      return res;
    } catch (err) {
      return {
        id: actionId,
        status: 'error',
        summary: err.message || 'Network command failed',
        messages: [String(err.message || err)],
        data: {},
      };
    } finally {
      if (localState.activeRuns[opKey] === runId) {
        delete localState.activeRuns[opKey];
      }
      setRunControls(opKey, false);
      if (progressId) hideProgress(progressId);
      setBusy(-1);
    }
  }

  function renderHtml() {
    const tabsHtml = NET_TABS.map((t) => {
      const cls = t.id === localState.activeTab ? 'retro-btn primary' : 'retro-btn';
      return `<button type="button" class="${cls}" data-net-tab="${esc(t.id)}">[ ${esc(t.label)} ]</button>`;
    }).join('');

    const bundleChecksHtml = BUNDLE_CHECK_DEFS.map((chk) => (
      `<label class="net-check-row mono">`
      + `<input type="checkbox" class="net-bundle-chk" value="${esc(chk.id)}"${chk.defaultChecked ? ' checked' : ''} />`
      + `<span>${esc(chk.label)}</span>`
      + `</label>`
    )).join('');

    return `
      <div class="screen-header">
        <div>
          <h1>NETWORK</h1>
          <div class="screen-sub mono">CONNECTIVITY, IP, DNS, PORTS, ROUTING, WI-FI &amp; DIAGNOSTIC BUNDLES</div>
        </div>
        <div class="spacer"></div>
        <span id="net-status-badge" class="badge hidden"></span>
      </div>

      <div class="tabs" role="tablist" aria-label="Network toolbox tabs">
        ${tabsHtml}
      </div>

      <!-- 1. CONNECTIVITY -->
      <div id="net-panel-connectivity" class="net-panel">
        <div class="two-col">
          <div class="retro-card">
            <div class="retro-card-header">
              <h3>PING</h3>
              <span id="net-ping-badge" class="badge hidden"></span>
            </div>
            <div class="retro-card-body">
              <div class="net-form-grid">
                <div class="form-field">
                  <label for="net-ping-target">Target (Blank = Gateway / 8.8.8.8)</label>
                  <input id="net-ping-target" type="text" placeholder="Gateway or 8.8.8.8" />
                </div>
                <div class="form-field">
                  <label for="net-ping-count">Count (1-20)</label>
                  <input id="net-ping-count" type="number" min="1" max="20" value="4" />
                </div>
                <div class="form-field">
                  <label for="net-ping-timeout">Timeout (ms)</label>
                  <input id="net-ping-timeout" type="number" min="200" max="10000" value="2000" />
                </div>
              </div>
              <div class="inline-actions net-form-actions">
                <button type="button" id="net-ping-run" class="retro-btn primary">[ RUN PING ]</button>
                <button type="button" id="net-ping-cancel" class="retro-btn danger" disabled>[ CANCEL ]</button>
              </div>
              <div id="net-ping-progress" class="net-progress hidden"></div>
              <div id="net-ping-out">
                <div class="empty-inline mono">Click [ RUN PING ] to measure latency and packet loss.</div>
              </div>
            </div>
          </div>

          <div class="retro-card">
            <div class="retro-card-header">
              <h3>REACHABILITY</h3>
              <span id="net-reach-badge" class="badge hidden"></span>
            </div>
            <div class="retro-card-body">
              <div class="net-form-grid">
                <div class="form-field">
                  <label for="net-reach-server">File Server (Host / UNC, Optional)</label>
                  <input id="net-reach-server" type="text" placeholder="e.g. \\\\fileserver\\share" />
                </div>
                <div class="form-field">
                  <label for="net-reach-printer">Printer (Host / IP, Optional)</label>
                  <input id="net-reach-printer" type="text" placeholder="e.g. 192.168.1.50" />
                </div>
              </div>
              <div class="inline-actions net-form-actions">
                <button type="button" id="net-reach-run" class="retro-btn primary">[ CHECK REACHABILITY ]</button>
              </div>
              <div id="net-reach-progress" class="net-progress hidden"></div>
              <div id="net-reach-out">
                <div class="empty-inline mono">Checks default gateway, DNS, internet, and optional server/printer ports.</div>
              </div>
            </div>
          </div>
        </div>

        <div class="retro-card">
          <div class="retro-card-header">
            <h3>AUTHORIZED SUBNET DISCOVERY</h3>
            <span id="net-scan-badge" class="badge hidden"></span>
          </div>
          <div class="retro-card-body">
            <div class="callout warning">
              <span class="mono"><strong>AUTHORIZED NETWORKS ONLY:</strong> Only scan subnets you own or have explicit written authorization to inspect. Scope is strictly limited to IPv4 /24 to /32.</span>
            </div>
            <div class="net-form-grid">
              <div class="form-field">
                <label for="net-scan-cidr">Subnet CIDR (/24 - /32)</label>
                <input id="net-scan-cidr" type="text" placeholder="e.g. 192.168.1.0/24" />
              </div>
              <div class="form-field">
                <label for="net-scan-conc">Max Concurrency (1-32)</label>
                <input id="net-scan-conc" type="number" min="1" max="32" value="16" />
              </div>
              <div class="form-field">
                <label for="net-scan-timeout">Timeout (ms, 150-3000)</label>
                <input id="net-scan-timeout" type="number" min="150" max="3000" value="400" />
              </div>
              <div class="form-field">
                <label for="net-scan-limit">Time Limit (s, 5-60)</label>
                <input id="net-scan-limit" type="number" min="5" max="60" value="20" />
              </div>
            </div>
            <label class="net-check-row mono">
              <input type="checkbox" id="net-scan-auth" />
              <span>I confirm I am authorized to scan this subnet</span>
            </label>
            <div class="inline-actions net-form-actions">
              <button type="button" id="net-scan-run" class="retro-btn primary" disabled>[ SCAN SUBNET ]</button>
              <button type="button" id="net-scan-cancel" class="retro-btn danger" disabled>[ CANCEL ]</button>
            </div>
            <div id="net-scan-progress" class="net-progress hidden"></div>
            <div id="net-scan-out">
              <div class="empty-inline mono">Enter a /24-/32 subnet and confirm authorization to discover responding hosts.</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 2. IP CONFIGURATION -->
      <div id="net-panel-ip" class="net-panel hidden">
        <div class="retro-card">
          <div class="retro-card-header">
            <h3>IP CONFIGURATION &amp; ADAPTERS</h3>
            <button type="button" id="net-ip-refresh" class="retro-btn primary compact">[ REFRESH ADAPTERS ]</button>
          </div>
          <div class="retro-card-body">
            <div id="net-ip-offline" class="callout warning hidden">
              <span class="mono">OFFLINE: No Up adapter has a valid IPv4 address. All adapters (including Disconnected and Disabled) are displayed below.</span>
            </div>
            <div id="net-ip-progress" class="net-progress hidden"></div>
            <div id="net-ip-out">
              <div class="empty-inline mono">Click [ REFRESH ADAPTERS ] to inspect network interfaces, IPv4/IPv6, DHCP, gateways, and DNS.</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 3. DNS -->
      <div id="net-panel-dns" class="net-panel hidden">
        <div class="retro-card">
          <div class="retro-card-header">
            <h3>DNS LOOKUP &amp; CACHE</h3>
            <div class="inline-actions">
              <button type="button" id="net-dns-flush" class="retro-btn compact">[ FLUSH DNS CACHE ]</button>
            </div>
          </div>
          <div class="retro-card-body">
            <div class="net-form-grid">
              <div class="form-field">
                <label for="net-dns-name">Hostname</label>
                <input id="net-dns-name" type="text" value="microsoft.com" placeholder="e.g. microsoft.com" />
              </div>
              <div class="form-field">
                <label for="net-dns-type">Record Type</label>
                <select id="net-dns-type">
                  <option value="A">A</option>
                  <option value="AAAA">AAAA</option>
                  <option value="CNAME">CNAME</option>
                  <option value="MX">MX</option>
                  <option value="TXT">TXT</option>
                  <option value="ALL">ALL</option>
                </select>
              </div>
              <div class="form-field">
                <label for="net-dns-server">DNS Server Override (Optional)</label>
                <input id="net-dns-server" type="text" placeholder="Blank = system DNS" />
              </div>
            </div>
            <div class="inline-actions net-form-actions">
              <button type="button" id="net-dns-run" class="retro-btn primary">[ RESOLVE ]</button>
            </div>
            <div id="net-dns-flush-out" class="hidden"></div>
            <div id="net-dns-progress" class="net-progress hidden"></div>
            <div id="net-dns-out">
              <div class="empty-inline mono">Click [ RESOLVE ] to query DNS records and inspect configured system DNS servers.</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 4. PORTS & CONNECTIONS -->
      <div id="net-panel-ports" class="net-panel hidden">
        <div class="retro-card">
          <div class="retro-card-header">
            <h3>TCP PORT TEST</h3>
            <span id="net-port-badge" class="badge hidden"></span>
          </div>
          <div class="retro-card-body">
            <div class="net-form-grid">
              <div class="form-field">
                <label for="net-port-target">Target Host / IP</label>
                <input id="net-port-target" type="text" value="www.microsoft.com" placeholder="e.g. www.microsoft.com" />
              </div>
              <div class="form-field">
                <label for="net-port-num">Port (1-65535)</label>
                <input id="net-port-num" type="number" min="1" max="65535" value="443" />
              </div>
              <div class="form-field">
                <label for="net-port-timeout">Timeout (ms)</label>
                <input id="net-port-timeout" type="number" min="200" max="15000" value="2000" />
              </div>
            </div>
            <div class="inline-actions net-form-actions">
              <button type="button" id="net-port-run" class="retro-btn primary">[ TEST PORT ]</button>
            </div>
            <div id="net-port-progress" class="net-progress hidden"></div>
            <div id="net-port-out">
              <div class="empty-inline mono">Test whether a remote TCP port is Open, Closed, or Filtered/Timeout.</div>
            </div>
          </div>
        </div>

        <div class="retro-card">
          <div class="retro-card-header">
            <h3>LISTENING PORTS &amp; ACTIVE CONNECTIONS</h3>
            <button type="button" id="net-conn-run" class="retro-btn primary compact">[ REFRESH ]</button>
          </div>
          <div class="retro-card-body">
            <div class="net-toolbar">
              <select id="net-conn-state" aria-label="Connection state filter">
                <option value="All">All</option>
                <option value="Listening">Listening</option>
                <option value="Established">Established</option>
              </select>
              <input id="net-conn-limit" type="number" min="10" max="1000" value="250" aria-label="Connection row limit" />
              <input id="net-conn-filter" class="net-inline-filter" type="text" placeholder="Filter locally by process, port, or address..." />
            </div>
            <div id="net-conn-progress" class="net-progress hidden"></div>
            <div id="net-conn-out">
              <div class="empty-inline mono">Click [ REFRESH ] to inspect listening TCP/UDP endpoints and established connections.</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 5. ROUTING -->
      <div id="net-panel-routing" class="net-panel hidden">
        <div class="retro-card">
          <div class="retro-card-header">
            <h3>TRACEROUTE</h3>
            <span id="net-trace-badge" class="badge hidden"></span>
          </div>
          <div class="retro-card-body">
            <div class="net-form-grid">
              <div class="form-field">
                <label for="net-trace-target">Target Host / IP</label>
                <input id="net-trace-target" type="text" value="8.8.8.8" placeholder="e.g. 8.8.8.8" />
              </div>
              <div class="form-field">
                <label for="net-trace-hops">Max Hops (1-30)</label>
                <input id="net-trace-hops" type="number" min="1" max="30" value="15" />
              </div>
              <div class="form-field">
                <label for="net-trace-timeout">Timeout (ms, 200-5000)</label>
                <input id="net-trace-timeout" type="number" min="200" max="5000" value="800" />
              </div>
            </div>
            <div class="inline-actions net-form-actions">
              <button type="button" id="net-trace-run" class="retro-btn primary">[ TRACE ]</button>
              <button type="button" id="net-trace-cancel" class="retro-btn danger" disabled>[ CANCEL ]</button>
            </div>
            <div id="net-trace-progress" class="net-progress hidden"></div>
            <div id="net-trace-out">
              <div class="empty-inline mono">Click [ TRACE ] to inspect hop-by-hop routing to the destination.</div>
            </div>
          </div>
        </div>

        <div class="retro-card">
          <div class="retro-card-header">
            <h3>ACTIVE IPv4 ROUTE TABLE</h3>
            <button type="button" id="net-routes-refresh" class="retro-btn compact">[ REFRESH ROUTES ]</button>
          </div>
          <div class="retro-card-body">
            <div id="net-routes-out">
              <div class="empty-inline mono">No route table loaded yet. Click [ REFRESH ROUTES ] or refresh IP Configuration.</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 6. WI-FI -->
      <div id="net-panel-wifi" class="net-panel hidden">
        <div class="retro-card">
          <div class="retro-card-header">
            <h3>WI-FI STATUS &amp; SAVED PROFILES</h3>
            <button type="button" id="net-wifi-refresh" class="retro-btn primary compact">[ REFRESH WI-FI ]</button>
          </div>
          <div class="retro-card-body">
            <div class="callout info">
              <span class="mono">Saved Wi-Fi passwords are never read or displayed by IT Toolkit.</span>
            </div>
            <div id="net-wifi-progress" class="net-progress hidden"></div>
            <div id="net-wifi-out">
              <div class="empty-inline mono">Click [ REFRESH WI-FI ] to inspect current wireless status and saved profile names.</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 7. NETWORK PROFILES -->
      <div id="net-panel-profiles" class="net-panel hidden">
        <div class="retro-card">
          <div class="retro-card-header">
            <h3>SAVED NETWORK PROFILES</h3>
            <div class="inline-actions">
              <button type="button" id="net-prof-new" class="retro-btn primary compact">[ NEW PROFILE ]</button>
              <button type="button" id="net-prof-import" class="retro-btn compact">[ IMPORT ]</button>
              <button type="button" id="net-prof-export" class="retro-btn compact">[ EXPORT ]</button>
            </div>
          </div>
          <div class="retro-card-body">
            <div id="net-prof-list">
              <div class="empty-inline mono">Loading saved network profiles...</div>
            </div>
          </div>
        </div>

        <div class="retro-card">
          <div class="retro-card-header">
            <h3>SINGLE-CLICK DIAGNOSTIC BUNDLE</h3>
            <span id="net-bundle-badge" class="badge hidden"></span>
          </div>
          <div class="retro-card-body">
            <div class="form-field">
              <label for="net-bundle-profile">Profile</label>
              <select id="net-bundle-profile"></select>
            </div>
            <div class="net-bundle-checks">
              ${bundleChecksHtml}
            </div>
            <div class="inline-actions net-form-actions">
              <button type="button" id="net-bundle-run" class="retro-btn primary">[ RUN DIAGNOSTIC BUNDLE ]</button>
              <button type="button" id="net-bundle-cancel" class="retro-btn danger" disabled>[ CANCEL ]</button>
            </div>
            <div id="net-bundle-progress" class="net-progress hidden"></div>
            <div id="net-bundle-out">
              <div class="empty-inline mono">Select a profile and checks, then click [ RUN DIAGNOSTIC BUNDLE ] to generate JSON and HTML reports.</div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function switchTab(tabId) {
    if (!NET_TABS.some((t) => t.id === tabId)) return;
    localState.activeTab = tabId;
    if (localState.root) {
      localState.root.querySelectorAll('[data-net-tab]').forEach((btn) => {
        btn.classList.toggle('primary', btn.dataset.netTab === tabId);
      });
    }
    NET_TABS.forEach((t) => {
      const panel = q(`net-panel-${t.id}`);
      if (panel) panel.classList.toggle('hidden', t.id !== tabId);
    });
    if (tabId === 'profiles' && !localState.profilesLoaded) {
      loadProfiles();
    }
    if (tabId === 'routing') {
      renderRoutes();
    }
  }

  /* --- 1. CONNECTIVITY --- */
  async function runPing() {
    const rawTarget = (q('net-ping-target').value || '').trim();
    const count = clampInt(q('net-ping-count').value, 1, 20, 4);
    const timeoutMs = clampInt(q('net-ping-timeout').value, 200, 10000, 2000);
    q('net-ping-count').value = String(count);
    q('net-ping-timeout').value = String(timeoutMs);

    if (rawTarget && !isValidSafeHost(rawTarget)) {
      toast('Enter a valid hostname or IP address for Ping target', 'warning');
      return;
    }

    const params = { Count: count, TimeoutMs: timeoutMs };
    if (rawTarget) params.Target = rawTarget;

    const res = await callNetworkTool('net_ping', params, 'ping', 'net-ping-progress', 'PINGING...');
    if (!res) return;
    renderPingResult(res);
  }

  function renderPingResult(res) {
    const out = q('net-ping-out');
    const badge = q('net-ping-badge');
    if (isCancelledResult(res)) {
      badge.className = 'badge warning';
      badge.textContent = 'CANCELLED';
      badge.classList.remove('hidden');
      out.innerHTML = '<div class="callout warning"><span class="mono">Ping cancelled by user.</span></div>';
      return;
    }

    const st = String(res.status || 'unknown').toLowerCase();
    const d = res.data || {};
    badge.className = `badge ${statusTone(st)}`.trim();
    badge.textContent = st.toUpperCase();
    badge.classList.remove('hidden');

    if (st === 'error' && (!Array.isArray(d.rows) || d.rows.length === 0)) {
      out.innerHTML = `<div class="callout error"><span class="mono">${esc(errMessage(res, 'Ping failed.'))}</span></div>`;
      return;
    }

    const rows = Array.isArray(d.rows) ? d.rows : [];
    const kpiHtml = `
      <div class="net-kpi-row">
        <div class="net-kpi"><div class="kv-label">Target</div><div class="kv-value mono">${valueOrUnknown(d.target)}</div></div>
        <div class="net-kpi"><div class="kv-label">Sent</div><div class="kv-value mono">${valueOrUnknown(d.sent)}</div></div>
        <div class="net-kpi"><div class="kv-label">Recv</div><div class="kv-value mono">${valueOrUnknown(d.received)}</div></div>
        <div class="net-kpi"><div class="kv-label">Loss %</div><div class="kv-value mono">${valueOrUnknown(d.lossPct, '%')}</div></div>
        <div class="net-kpi"><div class="kv-label">Min (ms)</div><div class="kv-value mono">${valueOrUnknown(d.minMs)}</div></div>
        <div class="net-kpi"><div class="kv-label">Avg (ms)</div><div class="kv-value mono">${valueOrUnknown(d.avgMs)}</div></div>
        <div class="net-kpi"><div class="kv-label">Max (ms)</div><div class="kv-value mono">${valueOrUnknown(d.maxMs)}</div></div>
      </div>
    `;

    const tableHtml = rows.length
      ? `<div class="table-wrap"><table class="retro-table">
          <thead><tr><th>Seq</th><th>Address</th><th>RTT (ms)</th><th>Status</th></tr></thead>
          <tbody>
            ${rows.map((r) => `<tr>
              <td class="cell-mono">${esc(r.seq)}</td>
              <td class="cell-mono">${valueOrUnknown(r.address)}</td>
              <td class="cell-mono">${r.timeMs === null || r.timeMs === undefined ? '-' : esc(r.timeMs)}</td>
              <td>${statusLedAndBadge(r.status)}</td>
            </tr>`).join('')}
          </tbody>
        </table></div>`
      : '<div class="empty-inline mono">No ping replies returned.</div>';

    out.innerHTML = `<div class="mono muted" style="margin-bottom:8px;">${esc(res.summary || '')}</div>${kpiHtml}${tableHtml}`;
  }

  async function runReachability() {
    const server = (q('net-reach-server').value || '').trim();
    const printer = (q('net-reach-printer').value || '').trim();
    const params = {};
    if (server) {
      if (server.includes('\0')) {
        toast('Invalid File Server value', 'warning');
        return;
      }
      params.Server = server;
    }
    if (printer) {
      if (printer.includes('\0')) {
        toast('Invalid Printer value', 'warning');
        return;
      }
      params.Printer = printer;
    }

    const res = await callNetworkTool('net_reach', params, 'reach', 'net-reach-progress', 'CHECKING REACHABILITY...');
    if (!res) return;
    renderReachResult(res);
  }

  function renderReachResult(res) {
    const out = q('net-reach-out');
    const badge = q('net-reach-badge');
    const st = String(res.status || 'unknown').toLowerCase();
    const d = res.data || {};
    badge.className = `badge ${statusTone(st)}`.trim();
    badge.textContent = st.toUpperCase();
    badge.classList.remove('hidden');

    const rows = Array.isArray(d.rows) ? d.rows : [];
    if (rows.length === 0) {
      out.innerHTML = `<div class="callout ${st === 'error' ? 'error' : 'warning'}"><span class="mono">${esc(errMessage(res, 'No reachability results returned.'))}</span></div>`;
      return;
    }

    out.innerHTML = `
      <div class="mono muted" style="margin-bottom:8px;">${esc(res.summary || '')}</div>
      <div class="table-wrap"><table class="retro-table">
        <thead><tr><th>Check</th><th>Target</th><th>Status</th><th>Detail</th></tr></thead>
        <tbody>
          ${rows.map((r) => `<tr>
            <td><b>${esc(r.check || 'Unknown')}</b></td>
            <td class="cell-mono">${valueOrUnknown(r.target)}</td>
            <td>${statusLedAndBadge(r.status)}</td>
            <td class="cell-wrap">${valueOrUnknown(r.detail)}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
    `;
  }

  async function runSubnetScan() {
    const authCb = q('net-scan-auth');
    if (!authCb || !authCb.checked) {
      toast('Confirm authorization checkbox before scanning a subnet', 'warning');
      return;
    }

    const cidrCheck = validateCidrInput(q('net-scan-cidr').value);
    if (!cidrCheck.ok) {
      toast(cidrCheck.error, 'warning');
      return;
    }

    const maxConcurrency = clampInt(q('net-scan-conc').value, 1, 32, 16);
    const timeoutMs = clampInt(q('net-scan-timeout').value, 150, 3000, 400);
    const maxSeconds = clampInt(q('net-scan-limit').value, 5, 60, 20);
    q('net-scan-conc').value = String(maxConcurrency);
    q('net-scan-timeout').value = String(timeoutMs);
    q('net-scan-limit').value = String(maxSeconds);

    const params = {
      SubnetCidr: cidrCheck.cidr,
      Authorized: true,
      MaxConcurrency: maxConcurrency,
      TimeoutMs: timeoutMs,
      MaxSeconds: maxSeconds,
    };

    const res = await callNetworkTool('net_subnet_scan', params, 'scan', 'net-scan-progress', `SCANNING ${cidrCheck.cidr}...`);
    if (!res) return;
    renderSubnetScanResult(res);
  }

  function renderSubnetScanResult(res) {
    const out = q('net-scan-out');
    const badge = q('net-scan-badge');
    if (isCancelledResult(res)) {
      badge.className = 'badge warning';
      badge.textContent = 'CANCELLED';
      badge.classList.remove('hidden');
      out.innerHTML = '<div class="callout warning"><span class="mono">Subnet scan cancelled by user.</span></div>';
      return;
    }

    const st = String(res.status || 'unknown').toLowerCase();
    const d = res.data || {};
    badge.className = `badge ${d.blocked ? 'error' : statusTone(st)}`.trim();
    badge.textContent = d.blocked ? 'BLOCKED' : (d.partial ? 'PARTIAL' : st.toUpperCase());
    badge.classList.remove('hidden');

    if (d.blocked || (st === 'error' && (!Array.isArray(d.rows) || d.rows.length === 0))) {
      out.innerHTML = `<div class="callout error"><span class="mono">${esc(errMessage(res, 'Subnet scan failed.'))}</span></div>`;
      return;
    }

    const rows = Array.isArray(d.rows) ? d.rows : [];
    const partialNotice = d.partial
      ? '<div class="callout warning"><span class="mono">Time limit reached — results below are partial.</span></div>'
      : '';
    const kpiHtml = `
      <div class="net-kpi-row">
        <div class="net-kpi"><div class="kv-label">CIDR</div><div class="kv-value mono">${valueOrUnknown(d.subnetCidr)}</div></div>
        <div class="net-kpi"><div class="kv-label">Scanned</div><div class="kv-value mono">${esc(`${d.scannedCount ?? 0} / ${d.totalTargets ?? 0}`)}</div></div>
        <div class="net-kpi"><div class="kv-label">Alive</div><div class="kv-value mono">${esc(d.aliveCount ?? rows.length)}</div></div>
        <div class="net-kpi"><div class="kv-label">Elapsed</div><div class="kv-value mono">${valueOrUnknown(d.elapsedMs, ' ms')}</div></div>
      </div>
    `;

    const tableHtml = rows.length
      ? `<div class="table-wrap"><table class="retro-table">
          <thead><tr><th>IP</th><th>Status</th><th>RTT (ms)</th><th>Hostname</th><th>MAC</th></tr></thead>
          <tbody>
            ${rows.map((r) => `<tr>
              <td class="cell-mono">${valueOrUnknown(r.ip)}</td>
              <td>${statusLedAndBadge(r.alive ? 'alive' : 'unknown', r.alive ? 'ALIVE' : 'UNKNOWN')}</td>
              <td class="cell-mono">${valueOrUnknown(r.rttMs)}</td>
              <td class="cell-mono">${monoValueOrUnknown(r.hostname)}</td>
              <td class="cell-mono">${monoValueOrUnknown(r.macAddress)}</td>
            </tr>`).join('')}
          </tbody>
        </table></div>`
      : '<div class="empty-inline mono">No responding hosts were detected in this subnet within the timeout.</div>';

    out.innerHTML = `${partialNotice}<div class="mono muted" style="margin-bottom:8px;">${esc(res.summary || '')}</div>${kpiHtml}${tableHtml}`;
  }

  /* --- 2. IP CONFIGURATION --- */
  async function refreshAdapters() {
    const res = await callNetworkTool('net_adapters_ip', {}, 'ip', 'net-ip-progress', 'READING ADAPTERS...');
    if (!res) return;
    renderAdaptersResult(res);
  }

  function renderAdaptersResult(res) {
    const out = q('net-ip-out');
    const offlineBanner = q('net-ip-offline');
    const st = String(res.status || 'unknown').toLowerCase();
    const d = res.data || {};
    localState.adaptersData = d;
    if (Array.isArray(d.routes)) {
      localState.routes = d.routes;
      renderRoutes();
    }
    updateGlobalStatusBadge();

    offlineBanner.classList.toggle('hidden', d.offline !== true);

    if (st === 'unsupported') {
      out.innerHTML = `<div class="callout info"><span class="mono">${esc(errMessage(res, 'Adapter inspection is unsupported on this host.'))}</span></div>`;
      return;
    }

    const adapters = Array.isArray(d.adapters) ? d.adapters : [];
    if (adapters.length === 0) {
      out.innerHTML = `<div class="callout ${st === 'error' ? 'error' : 'warning'}"><span class="mono">${esc(errMessage(res, 'No network adapters found.'))}</span></div>`;
      return;
    }

    const cardsHtml = adapters.map((ad) => {
      const ipv4Val = Array.isArray(ad.ipv4)
        ? (ad.ipv4.length > 0 ? esc(ad.ipv4.join(', ')) : unknownBadge())
        : valueOrUnknown(ad.ipv4);
      const maskPart = isUnknownValue(ad.subnetMask)
        ? unknownBadge()
        : `${esc(ad.subnetMask)}${isUnknownValue(ad.prefixLength) ? '' : ` (/${esc(ad.prefixLength)})`}`;
      const dnsVal = Array.isArray(ad.dnsServers) && ad.dnsServers.length > 0
        ? esc(ad.dnsServers.join(', '))
        : unknownBadge();
      const dhcpBadge = isUnknownValue(ad.dhcpEnabled)
        ? unknownBadge()
        : statusBadge(ad.dhcpEnabled === 'Enabled' ? 'enabled' : (ad.dhcpEnabled === 'Disabled' ? 'info' : 'unknown'), String(ad.dhcpEnabled).toUpperCase());

      return `
        <div class="retro-card net-adapter-card">
          <div class="retro-card-header">
            <h3>${valueOrUnknown(ad.name)}</h3>
            ${statusLedAndBadge(ad.status)}
          </div>
          <div class="retro-card-body">
            <div class="kv-grid">
              <div><div class="kv-label">Description</div><div class="kv-value">${valueOrUnknown(ad.description)}</div></div>
              <div><div class="kv-label">MAC Address</div><div class="kv-value mono">${monoValueOrUnknown(ad.macAddress)}</div></div>
              <div><div class="kv-label">Link Speed</div><div class="kv-value mono">${monoValueOrUnknown(ad.linkSpeed)}</div></div>
              <div><div class="kv-label">IPv4</div><div class="kv-value mono">${ipv4Val}</div></div>
              <div><div class="kv-label">Subnet Mask / Prefix</div><div class="kv-value mono">${maskPart}</div></div>
              <div><div class="kv-label">IPv6</div><div class="kv-value mono">${monoValueOrUnknown(ad.ipv6)}</div></div>
              <div><div class="kv-label">Gateway</div><div class="kv-value mono">${monoValueOrUnknown(ad.gateway)}</div></div>
              <div><div class="kv-label">DHCP</div><div class="kv-value">${dhcpBadge}</div></div>
              <div><div class="kv-label">DNS Servers</div><div class="kv-value mono">${dnsVal}</div></div>
            </div>
          </div>
        </div>
      `;
    }).join('');

    out.innerHTML = `<div class="mono muted" style="margin-bottom:10px;">${esc(res.summary || `${adapters.length} adapter(s)`)}</div><div class="card-grid">${cardsHtml}</div>`;
  }

  /* --- 3. DNS --- */
  async function runDnsLookup() {
    const name = (q('net-dns-name').value || '').trim();
    const recordType = q('net-dns-type').value || 'A';
    const server = (q('net-dns-server').value || '').trim();

    if (!isValidSafeHost(name)) {
      toast('Enter a valid hostname to resolve', 'warning');
      return;
    }
    if (server && !isValidSafeHost(server)) {
      toast('Enter a valid DNS server hostname or IP', 'warning');
      return;
    }

    const params = { Name: name, RecordType: recordType };
    if (server) params.Server = server;

    const res = await callNetworkTool('net_dns', params, 'dns', 'net-dns-progress', 'RESOLVING DNS...');
    if (!res) return;
    renderDnsResult(res);
  }

  function renderDnsResult(res) {
    const out = q('net-dns-out');
    const st = String(res.status || 'unknown').toLowerCase();
    const d = res.data || {};
    const servers = Array.isArray(d.configuredServers) ? d.configuredServers : [];
    const serverBadges = servers.length > 0
      ? servers.map((s) => `<span class="badge info">${esc(s)}</span>`).join(' ')
      : unknownBadge();

    const rows = Array.isArray(d.rows) ? d.rows : [];
    const messages = Array.isArray(res.messages) ? res.messages.filter(Boolean) : [];
    const msgHtml = messages.length > 0
      ? `<div class="callout ${st === 'fail' || st === 'error' ? 'error' : 'warning'}"><span class="mono">${esc(messages.join(' | '))}</span></div>`
      : '';

    const kpiHtml = `
      <div class="net-kpi-row">
        <div class="net-kpi"><div class="kv-label">Status</div><div class="kv-value">${statusLedAndBadge(st)}</div></div>
        <div class="net-kpi"><div class="kv-label">Query</div><div class="kv-value mono">${valueOrUnknown(d.name)}</div></div>
        <div class="net-kpi"><div class="kv-label">Type</div><div class="kv-value mono">${valueOrUnknown(d.recordType)}</div></div>
        <div class="net-kpi"><div class="kv-label">Response (ms)</div><div class="kv-value mono">${valueOrUnknown(d.ms, ' ms')}</div></div>
        <div class="net-kpi"><div class="kv-label">System DNS Servers</div><div class="kv-value">${serverBadges}</div></div>
      </div>
    `;

    const tableHtml = rows.length
      ? `<div class="table-wrap"><table class="retro-table">
          <thead><tr><th>Name</th><th>Type</th><th>Value</th><th>TTL</th></tr></thead>
          <tbody>
            ${rows.map((r) => `<tr>
              <td class="cell-mono">${valueOrUnknown(r.name)}</td>
              <td><span class="badge primary">${esc(r.type || 'UNKNOWN')}</span></td>
              <td class="cell-mono cell-wrap">${valueOrUnknown(r.value)}</td>
              <td class="cell-mono">${valueOrUnknown(r.ttl)}</td>
            </tr>`).join('')}
          </tbody>
        </table></div>`
      : '<div class="empty-inline mono">No DNS records returned.</div>';

    out.innerHTML = `<div class="mono muted" style="margin-bottom:8px;">${esc(res.summary || '')}</div>${msgHtml}${kpiHtml}${tableHtml}`;
  }

  async function runFlushDns() {
    const actionsApi = window.ittoolkit && window.ittoolkit.actions;
    if (!actionsApi || typeof actionsApi.run !== 'function') {
      toast('Actions API is unavailable', 'error');
      return;
    }
    const ok = await confirmAction(
      'Flush DNS Cache',
      'Clear the local Windows DNS resolver cache?',
      'ipconfig /flushdns',
      'FLUSH DNS',
      false
    );
    if (!ok) return;

    const btn = q('net-dns-flush');
    const outBox = q('net-dns-flush-out');
    if (btn) btn.disabled = true;
    setBusy(1, 'FLUSHING DNS...');
    try {
      const res = await actionsApi.run('dns_flush', 'Apply', {});
      const st = String((res && res.status) || 'error').toLowerCase();
      const summary = (res && res.summary) ? res.summary : 'DNS flush completed';
      const detail = (res && Array.isArray(res.messages) && res.messages.length > 0) ? res.messages.join('\n') : '';
      toast(summary, st === 'ok' ? 'success' : 'error');
      outBox.classList.remove('hidden');
      outBox.innerHTML = `<div class="callout ${st === 'ok' ? 'info' : 'error'}" style="margin-top:10px;">`
        + `<span class="mono">${esc(summary)}${detail ? ` — ${esc(detail)}` : ''}</span>`
        + `</div>`;
    } catch (err) {
      toast(`DNS flush failed: ${err.message || err}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
      setBusy(-1);
    }
  }

  /* --- 4. PORTS & CONNECTIONS --- */
  async function runPortTest() {
    const target = (q('net-port-target').value || '').trim();
    const port = clampInt(q('net-port-num').value, 1, 65535, 0);
    const timeoutMs = clampInt(q('net-port-timeout').value, 200, 15000, 2000);
    q('net-port-timeout').value = String(timeoutMs);

    if (!isValidSafeHost(target)) {
      toast('Enter a valid hostname or IP address', 'warning');
      return;
    }
    if (port < 1 || port > 65535) {
      toast('Port must be between 1 and 65535', 'warning');
      return;
    }
    q('net-port-num').value = String(port);

    const res = await callNetworkTool(
      'net_port',
      { Target: target, Port: port, TimeoutMs: timeoutMs },
      'port',
      'net-port-progress',
      `TESTING ${target}:${port}...`
    );
    if (!res) return;
    renderPortResult(res);
  }

  function renderPortResult(res) {
    const out = q('net-port-out');
    const badge = q('net-port-badge');
    const d = res.data || {};
    const portState = d.state || res.status || 'Unknown';
    badge.className = `badge ${statusTone(portState)}`.trim();
    badge.textContent = String(portState).toUpperCase();
    badge.classList.remove('hidden');

    const detail = (Array.isArray(res.messages) && res.messages.length > 0)
      ? res.messages.join(' | ')
      : ((Array.isArray(d.rows) && d.rows[0] && d.rows[0].detail) || '');

    out.innerHTML = `
      <div class="net-kpi-row">
        <div class="net-kpi"><div class="kv-label">Target</div><div class="kv-value mono">${valueOrUnknown(d.target)}</div></div>
        <div class="net-kpi"><div class="kv-label">Port</div><div class="kv-value mono">${valueOrUnknown(d.port)}</div></div>
        <div class="net-kpi"><div class="kv-label">State</div><div class="kv-value">${statusLedAndBadge(portState)}</div></div>
        <div class="net-kpi"><div class="kv-label">Latency (ms)</div><div class="kv-value mono">${valueOrUnknown(d.ms, ' ms')}</div></div>
      </div>
      <div class="mono muted">${esc(res.summary || '')}${detail ? ` — ${esc(detail)}` : ''}</div>
    `;
  }

  async function refreshConnections() {
    const stateFilter = q('net-conn-state').value || 'All';
    const limit = clampInt(q('net-conn-limit').value, 10, 1000, 250);
    q('net-conn-limit').value = String(limit);

    const res = await callNetworkTool(
      'net_connections',
      { StateFilter: stateFilter, Limit: limit },
      'connections',
      'net-conn-progress',
      'QUERYING CONNECTIONS...'
    );
    if (!res) return;
    localState.connectionsData = res;
    renderConnections();
  }

  function renderConnections() {
    const out = q('net-conn-out');
    const res = localState.connectionsData;
    if (!res) return;

    const st = String(res.status || 'unknown').toLowerCase();
    const d = res.data || {};
    if (st === 'unsupported') {
      out.innerHTML = `<div class="callout info"><span class="mono">${esc(errMessage(res, 'Connection cmdlets are unavailable on this host.'))}</span></div>`;
      return;
    }
    if (st === 'error' && (!Array.isArray(d.rows) || d.rows.length === 0)) {
      out.innerHTML = `<div class="callout error"><span class="mono">${esc(errMessage(res, 'Failed to query connections.'))}</span></div>`;
      return;
    }

    const allRows = Array.isArray(d.rows) ? d.rows : [];
    const textQuery = (q('net-conn-filter').value || '').trim().toLowerCase();
    const filtered = allRows.filter((r) => {
      if (!textQuery) return true;
      const hay = [
        r.protocol,
        r.localAddress,
        r.localPort,
        r.remoteAddress,
        r.remotePort,
        r.state,
        r.pid,
        r.processName,
      ].join(' ').toLowerCase();
      return hay.includes(textQuery);
    });

    const truncNotice = d.truncated
      ? `<div class="callout info"><span class="mono">Results truncated: showing first ${esc(d.limit ?? allRows.length)} of ${esc(d.totalCount ?? allRows.length)} connection(s). Increase Limit or narrow State filter.</span></div>`
      : '';

    const kpiHtml = `
      <div class="net-kpi-row">
        <div class="net-kpi"><div class="kv-label">Listening</div><div class="kv-value mono">${esc(d.listeningCount ?? 0)}</div></div>
        <div class="net-kpi"><div class="kv-label">Established</div><div class="kv-value mono">${esc(d.establishedCount ?? 0)}</div></div>
        <div class="net-kpi"><div class="kv-label">Total Matched</div><div class="kv-value mono">${esc(d.totalCount ?? allRows.length)}</div></div>
        <div class="net-kpi"><div class="kv-label">Displayed</div><div class="kv-value mono">${esc(filtered.length)}</div></div>
      </div>
    `;

    const tableHtml = filtered.length
      ? `<div class="table-wrap"><table class="retro-table">
          <thead><tr><th>Proto</th><th>Local</th><th>Remote</th><th>State</th><th>PID</th><th>Process</th></tr></thead>
          <tbody>
            ${filtered.map((r) => {
              const localEp = `${r.localAddress ?? 'Unknown'}:${r.localPort ?? 0}`;
              const remoteEp = r.remoteAddress === '*' ? '*' : `${r.remoteAddress ?? 'Unknown'}:${r.remotePort ?? 0}`;
              return `<tr>
                <td><span class="badge">${esc(r.protocol || 'UNKNOWN')}</span></td>
                <td class="cell-mono">${esc(localEp)}</td>
                <td class="cell-mono">${esc(remoteEp)}</td>
                <td>${statusBadge(r.state === 'Established' ? 'ok' : 'info', r.state || 'UNKNOWN')}</td>
                <td class="cell-mono">${r.pid === -1 || r.pid === undefined || r.pid === null ? unknownBadge() : esc(r.pid)}</td>
                <td class="cell-mono">${monoValueOrUnknown(r.processName)}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table></div>`
      : '<div class="empty-inline mono">No connections match the current filter.</div>';

    out.innerHTML = `${truncNotice}${kpiHtml}${tableHtml}`;
  }

  /* --- 5. ROUTING --- */
  async function runTrace() {
    const target = (q('net-trace-target').value || '').trim();
    const maxHops = clampInt(q('net-trace-hops').value, 1, 30, 15);
    const timeoutMs = clampInt(q('net-trace-timeout').value, 200, 5000, 800);
    q('net-trace-hops').value = String(maxHops);
    q('net-trace-timeout').value = String(timeoutMs);

    if (!isValidSafeHost(target)) {
      toast('Enter a valid hostname or IP address to trace', 'warning');
      return;
    }

    const res = await callNetworkTool(
      'net_trace',
      { Target: target, MaxHops: maxHops, TimeoutMs: timeoutMs },
      'trace',
      'net-trace-progress',
      `TRACING ${target}...`
    );
    if (!res) return;
    renderTraceResult(res);
  }

  function renderTraceResult(res) {
    const out = q('net-trace-out');
    const badge = q('net-trace-badge');
    if (isCancelledResult(res)) {
      badge.className = 'badge warning';
      badge.textContent = 'CANCELLED';
      badge.classList.remove('hidden');
      out.innerHTML = '<div class="callout warning"><span class="mono">Traceroute cancelled by user.</span></div>';
      return;
    }

    const st = String(res.status || 'unknown').toLowerCase();
    const d = res.data || {};
    const statusLabel = d.reached ? 'REACHED' : (d.partial ? 'PARTIAL' : st.toUpperCase());
    badge.className = `badge ${d.reached ? 'success' : (d.partial ? 'warning' : statusTone(st))}`.trim();
    badge.textContent = statusLabel;
    badge.classList.remove('hidden');

    const rows = Array.isArray(d.rows) ? d.rows : [];
    if (rows.length === 0) {
      out.innerHTML = `<div class="callout ${st === 'error' || st === 'fail' ? 'error' : 'warning'}"><span class="mono">${esc(errMessage(res, 'No traceroute hops recorded.'))}</span></div>`;
      return;
    }

    out.innerHTML = `
      <div class="mono muted" style="margin-bottom:8px;">${esc(res.summary || '')}</div>
      <div class="table-wrap"><table class="retro-table">
        <thead><tr><th>Hop</th><th>RTT 1</th><th>RTT 2</th><th>RTT 3</th><th>Address</th></tr></thead>
        <tbody>
          ${rows.map((r) => `<tr>
            <td class="cell-mono">${esc(r.hop)}</td>
            <td class="cell-mono">${esc(r.rtt1 ?? '*')}</td>
            <td class="cell-mono">${esc(r.rtt2 ?? '*')}</td>
            <td class="cell-mono">${esc(r.rtt3 ?? '*')}</td>
            <td class="cell-mono">${valueOrUnknown(r.address)}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
    `;
  }

  function renderRoutes() {
    const out = q('net-routes-out');
    if (!out) return;
    const routes = Array.isArray(localState.routes) ? localState.routes : [];
    if (routes.length === 0) {
      out.innerHTML = '<div class="empty-inline mono">No route table loaded yet. Click [ REFRESH ROUTES ] or refresh IP Configuration.</div>';
      return;
    }
    out.innerHTML = `
      <div class="mono muted" style="margin-bottom:8px;">Showing ${esc(routes.length)} IPv4 route(s) sorted by total metric.</div>
      <div class="table-wrap"><table class="retro-table">
        <thead><tr><th>Destination</th><th>Next Hop</th><th>Interface</th><th>Metric</th><th>Protocol</th></tr></thead>
        <tbody>
          ${routes.map((rt) => `<tr>
            <td class="cell-mono">${valueOrUnknown(rt.destination)}</td>
            <td class="cell-mono">${valueOrUnknown(rt.nextHop)}</td>
            <td class="cell-mono">${valueOrUnknown(rt.interfaceAlias)}</td>
            <td class="cell-mono">${rt.routeMetric === undefined || rt.routeMetric === null ? unknownBadge() : esc(rt.routeMetric)}</td>
            <td class="cell-mono">${valueOrUnknown(rt.protocol)}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
    `;
  }

  /* --- 6. WI-FI --- */
  async function refreshWifi() {
    const res = await callNetworkTool('net_wifi_profiles', {}, 'wifi', 'net-wifi-progress', 'READING WI-FI...');
    if (!res) return;
    renderWifiResult(res);
  }

  function renderWifiResult(res) {
    const out = q('net-wifi-out');
    const st = String(res.status || 'unknown').toLowerCase();
    const d = res.data || {};

    if (st === 'unsupported') {
      const detail = (Array.isArray(res.messages) && res.messages.length > 0) ? res.messages.join(' | ') : '';
      out.innerHTML = `
        <div class="empty-state">
          <h2>WI-FI UNAVAILABLE</h2>
          <p class="mono">${esc(res.summary || 'No Wi-Fi adapter exists or WLAN AutoConfig (wlansvc) is stopped.')}</p>
          ${detail ? `<div class="pre-box">${esc(detail)}</div>` : ''}
        </div>
      `;
      return;
    }

    if (st === 'error' && !Array.isArray(d.rows)) {
      out.innerHTML = `<div class="callout error"><span class="mono">${esc(errMessage(res, 'Failed to query Wi-Fi status.'))}</span></div>`;
      return;
    }

    const sigNum = (d.signalPct !== null && d.signalPct !== undefined && Number.isFinite(Number(d.signalPct)))
      ? Number(d.signalPct)
      : null;
    const sigHtml = sigNum !== null
      ? `<span class="ascii-bar ${esc(barTone(100 - sigNum))}">${esc(asciiBar(sigNum))}</span>`
      : unknownBadge();

    const kvHtml = `
      <div class="retro-card" style="margin-top:8px;">
        <div class="retro-card-header">
          <h3>CURRENT CONNECTION</h3>
          ${statusLedAndBadge(d.interfaceState)}
        </div>
        <div class="retro-card-body">
          <div class="kv-grid">
            <div><div class="kv-label">Adapter</div><div class="kv-value mono">${monoValueOrUnknown(d.adapterName)}</div></div>
            <div><div class="kv-label">State</div><div class="kv-value">${valueOrUnknown(d.interfaceState)}</div></div>
            <div><div class="kv-label">SSID</div><div class="kv-value mono">${d.connectedSsid ? esc(d.connectedSsid) : (String(d.interfaceState || '').toLowerCase() === 'disconnected' ? '<span class="muted">Not connected</span>' : unknownBadge())}</div></div>
            <div><div class="kv-label">Signal</div><div class="kv-value">${sigHtml}</div></div>
            <div><div class="kv-label">Radio Type</div><div class="kv-value mono">${monoValueOrUnknown(d.radioType)}</div></div>
            <div><div class="kv-label">Channel</div><div class="kv-value mono">${monoValueOrUnknown(d.channel)}</div></div>
            <div><div class="kv-label">Rx Rate (Mbps)</div><div class="kv-value mono">${monoValueOrUnknown(d.receiveRateMbps)}</div></div>
            <div><div class="kv-label">Tx Rate (Mbps)</div><div class="kv-value mono">${monoValueOrUnknown(d.transmitRateMbps)}</div></div>
            <div><div class="kv-label">Authentication</div><div class="kv-value mono">${monoValueOrUnknown(d.authentication)}</div></div>
          </div>
        </div>
      </div>
    `;

    const rows = Array.isArray(d.rows) ? d.rows : [];
    const tableHtml = rows.length
      ? `<div class="table-wrap"><table class="retro-table">
          <thead><tr><th>Profile Name</th><th>Connected</th></tr></thead>
          <tbody>
            ${rows.map((r) => `<tr>
              <td class="cell-mono">${valueOrUnknown(r.profile)}</td>
              <td>${statusBadge(r.connected === 'Yes' ? 'yes' : 'unknown', r.connected === 'Yes' ? 'YES' : 'NO')}</td>
            </tr>`).join('')}
          </tbody>
        </table></div>`
      : '<div class="empty-inline mono">No saved Wi-Fi profiles found.</div>';

    out.innerHTML = `${kvHtml}<div class="retro-card"><div class="retro-card-header"><h3>SAVED PROFILE NAMES (${rows.length})</h3></div><div class="retro-card-body">${tableHtml}</div></div>`;
  }

  /* --- 7. NETWORK PROFILES & BUNDLE --- */
  function normalizeProfilesResponse(raw) {
    if (Array.isArray(raw)) return raw;
    if (raw && Array.isArray(raw.profiles)) return raw.profiles;
    return [];
  }

  async function loadProfiles() {
    const netApi = window.ittoolkit && window.ittoolkit.network;
    if (!netApi || typeof netApi.listProfiles !== 'function') {
      const list = q('net-prof-list');
      if (list) list.innerHTML = '<div class="callout error"><span class="mono">Network profiles IPC bridge is unavailable.</span></div>';
      return;
    }
    try {
      const raw = await netApi.listProfiles();
      localState.profiles = normalizeProfilesResponse(raw);
      localState.profilesLoaded = true;
      const validIds = new Set(localState.profiles.map((p) => p.id));
      localState.selectedProfileIds.forEach((id) => {
        if (!validIds.has(id)) localState.selectedProfileIds.delete(id);
      });
      if (!validIds.has(localState.activeBundleProfileId)) {
        localState.activeBundleProfileId = localState.profiles[0] ? localState.profiles[0].id : '';
      }
      renderProfiles();
    } catch (err) {
      toast(`Failed to load profiles: ${err.message || err}`, 'error');
    }
  }

  function renderProfiles() {
    const listEl = q('net-prof-list');
    const selectEl = q('net-bundle-profile');
    if (!listEl || !selectEl) return;

    const profiles = localState.profiles || [];
    if (profiles.length === 0) {
      listEl.innerHTML = '<div class="empty-inline mono">No saved network profiles. Click [ NEW PROFILE ] to create one.</div>';
      selectEl.innerHTML = '<option value="">-- No Profiles --</option>';
      return;
    }

    listEl.innerHTML = `
      <div class="table-wrap"><table class="retro-table">
        <thead><tr><th>Sel</th><th>Name</th><th>Targets</th><th>Actions</th></tr></thead>
        <tbody>
          ${profiles.map((p) => {
            const pc = Array.isArray(p.portChecks) && p.portChecks[0]
              ? `${p.portChecks[0].target}:${p.portChecks[0].port}`
              : '';
            const bits = [
              p.pingTarget ? `Ping: ${p.pingTarget}` : '',
              p.dnsHost ? `DNS: ${p.dnsHost}${p.dnsServer ? `@${p.dnsServer}` : ''}` : '',
              p.domainController ? `DC: ${p.domainController}` : '',
              pc ? `TCP: ${pc}` : '',
            ].filter(Boolean);
            const checked = localState.selectedProfileIds.has(p.id) ? ' checked' : '';
            return `<tr>
              <td><input type="checkbox" class="net-prof-cb" data-prof-select="${esc(p.id)}"${checked} /></td>
              <td>
                <b>${esc(p.name)}</b>
                ${p.builtIn ? ' <span class="badge info">BUILT-IN</span>' : ''}
              </td>
              <td class="cell-mono net-profile-targets">${bits.length ? esc(bits.join(' | ')) : '<span class="muted">Defaults</span>'}</td>
              <td>
                <div class="inline-actions">
                  <button type="button" class="retro-btn compact" data-prof-edit="${esc(p.id)}">[ EDIT ]</button>
                  <button type="button" class="retro-btn compact danger" data-prof-del="${esc(p.id)}">[ DELETE ]</button>
                </div>
              </td>
            </tr>`;
          }).join('')}
        </tbody>
      </table></div>
    `;

    selectEl.innerHTML = profiles.map((p) => (
      `<option value="${esc(p.id)}"${p.id === localState.activeBundleProfileId ? ' selected' : ''}>${esc(p.name)}</option>`
    )).join('');
  }

  async function openProfileModal(existing) {
    const isEdit = Boolean(existing);
    const firstPort = (existing && Array.isArray(existing.portChecks) && existing.portChecks[0])
      ? `${existing.portChecks[0].target}:${existing.portChecks[0].port}`
      : 'www.microsoft.com:443';

    const html = `
      <div class="form-field"><label for="np-name">Name *</label><input id="np-name" type="text" maxlength="80" value="${esc(isEdit ? existing.name : '')}" placeholder="e.g. Lab Building B" /></div>
      <div class="form-field"><label for="np-ping">Ping Target</label><input id="np-ping" type="text" value="${esc(isEdit ? existing.pingTarget : '8.8.8.8')}" placeholder="e.g. 8.8.8.8" /></div>
      <div class="form-field"><label for="np-dnshost">DNS Host</label><input id="np-dnshost" type="text" value="${esc(isEdit ? existing.dnsHost : 'microsoft.com')}" placeholder="e.g. microsoft.com" /></div>
      <div class="form-field"><label for="np-dnssrv">DNS Server (Optional)</label><input id="np-dnssrv" type="text" value="${esc(isEdit ? existing.dnsServer : '')}" placeholder="Blank = system DNS" /></div>
      <div class="form-field"><label for="np-dc">Domain Controller (Optional)</label><input id="np-dc" type="text" value="${esc(isEdit ? existing.domainController : '')}" placeholder="e.g. dc01.campus.local" /></div>
      <div class="form-field"><label for="np-fs">File Server (Optional)</label><input id="np-fs" type="text" value="${esc(isEdit ? existing.fileServer : '')}" placeholder="e.g. filesrv01.campus.local" /></div>
      <div class="form-field"><label for="np-printer">Printer (Optional)</label><input id="np-printer" type="text" value="${esc(isEdit ? existing.printer : '')}" placeholder="e.g. 192.168.1.50" /></div>
      <div class="form-field"><label for="np-trace">Trace Target</label><input id="np-trace" type="text" value="${esc(isEdit ? existing.traceTarget : '8.8.8.8')}" placeholder="e.g. 8.8.8.8" /></div>
      <div class="form-field"><label for="np-port">TCP Port Check (host:port)</label><input id="np-port" type="text" value="${esc(isEdit ? (existing.portChecks && existing.portChecks[0] ? firstPort : '') : firstPort)}" placeholder="e.g. www.microsoft.com:443" /></div>
    `;

    const result = await openFormModal({
      title: isEdit ? 'Edit Network Profile' : 'New Network Profile',
      html,
      okLabel: isEdit ? 'SAVE CHANGES' : 'CREATE PROFILE',
      onConfirm: (body) => {
        const getVal = (id) => {
          const el = body.querySelector(`#${id}`);
          return el ? el.value.trim() : '';
        };
        const name = getVal('np-name');
        if (!name) {
          toast('Profile name is required', 'warning');
          return false;
        }
        const hostInputs = [
          ['Ping Target', getVal('np-ping')],
          ['DNS Host', getVal('np-dnshost')],
          ['DNS Server', getVal('np-dnssrv')],
          ['Domain Controller', getVal('np-dc')],
          ['File Server', getVal('np-fs')],
          ['Printer', getVal('np-printer')],
          ['Trace Target', getVal('np-trace')],
        ];
        for (const [label, val] of hostInputs) {
          if (val && !isValidSafeHost(val)) {
            toast(`Invalid host/IP for ${label}: ${val}`, 'warning');
            return false;
          }
        }
        const parsedPort = parsePortCheckText(getVal('np-port'));
        if (!parsedPort.ok) {
          toast(parsedPort.error, 'warning');
          return false;
        }
        const extraPorts = (isEdit && Array.isArray(existing.portChecks) && existing.portChecks.length > 1)
          ? existing.portChecks.slice(1)
          : [];
        const payload = {
          name,
          pingTarget: hostInputs[0][1],
          dnsHost: hostInputs[1][1],
          dnsServer: hostInputs[2][1],
          domainController: hostInputs[3][1],
          fileServer: hostInputs[4][1],
          printer: hostInputs[5][1],
          traceTarget: hostInputs[6][1],
          portChecks: [...parsedPort.portChecks, ...extraPorts],
        };
        if (isEdit) {
          payload.id = existing.id;
          payload.builtIn = Boolean(existing.builtIn);
        }
        return payload;
      },
    });

    if (!result) return;
    try {
      const saved = await window.ittoolkit.network.saveProfile(result);
      const savedId = (saved && saved.id) || (saved && saved.profile && saved.profile.id) || '';
      if (savedId) localState.activeBundleProfileId = savedId;
      await loadProfiles();
      toast(`Profile "${result.name}" saved`, 'success');
    } catch (err) {
      toast(`Failed to save profile: ${err.message || err}`, 'error');
    }
  }

  async function deleteProfile(profileId) {
    const target = localState.profiles.find((p) => p.id === profileId);
    const name = target ? target.name : profileId;
    const ok = await confirmAction(
      'Delete Network Profile',
      `Remove saved profile "${name}" from config/network_profiles.json?`,
      `deleteProfile("${profileId}")`,
      'DELETE',
      true
    );
    if (!ok) return;
    try {
      await window.ittoolkit.network.deleteProfile(profileId);
      localState.selectedProfileIds.delete(profileId);
      await loadProfiles();
      toast(`Deleted profile "${name}"`, 'success');
    } catch (err) {
      toast(`Delete failed: ${err.message || err}`, 'error');
    }
  }

  async function importProfiles() {
    try {
      const res = await window.ittoolkit.network.importProfiles();
      if (res && (res.canceled || res.cancelled)) return;
      if (res && res.ok === false) {
        toast(errMessage(res, 'Import failed'), 'error');
        return;
      }
      await loadProfiles();
      const count = res && res.importedCount !== undefined ? res.importedCount : '';
      toast(`Imported ${count} profile(s)`.trim(), 'success');
    } catch (err) {
      toast(`Import failed: ${err.message || err}`, 'error');
    }
  }

  async function exportProfiles() {
    try {
      const ids = Array.from(localState.selectedProfileIds);
      const res = await window.ittoolkit.network.exportProfiles(ids);
      if (res && (res.canceled || res.cancelled)) return;
      if (res && res.ok === false) {
        toast(errMessage(res, 'Export failed'), 'error');
        return;
      }
      const count = res && res.count !== undefined ? res.count : (ids.length || localState.profiles.length);
      toast(`Exported ${count} profile(s)${res && res.path ? ` to ${res.path}` : ''}`, 'success', 3600);
    } catch (err) {
      toast(`Export failed: ${err.message || err}`, 'error');
    }
  }

  async function runBundle() {
    const netApi = window.ittoolkit && window.ittoolkit.network;
    if (!netApi || typeof netApi.runBundle !== 'function') {
      toast('Diagnostic bundle IPC bridge is unavailable', 'error');
      return;
    }
    const profileId = q('net-bundle-profile').value || localState.activeBundleProfileId || '';
    const checks = Array.from(localState.root.querySelectorAll('.net-bundle-chk:checked')).map((el) => el.value);
    if (checks.length === 0) {
      toast('Select at least one check for the diagnostic bundle', 'warning');
      return;
    }
    if (localState.activeRuns.bundle) {
      toast('Diagnostic bundle is already running', 'warning');
      return;
    }

    const runId = makeRunId('bundle');
    localState.activeRuns.bundle = runId;
    setRunControls('bundle', true);
    showProgress('net-bundle-progress', 2, 'Starting diagnostic bundle...');
    setBusy(1, 'NETWORK BUNDLE...');

    try {
      const report = await netApi.runBundle({ profileId, checks, targetOverrides: {}, runId });
      localState.lastBundleReport = report;
      renderBundleReport(report);
      if (report && report.ok) {
        toast('Diagnostic bundle complete', 'success');
      }
    } catch (err) {
      q('net-bundle-out').innerHTML = `<div class="callout error"><span class="mono">${esc(err.message || String(err))}</span></div>`;
      toast(`Bundle failed: ${err.message || err}`, 'error');
    } finally {
      if (localState.activeRuns.bundle === runId) {
        delete localState.activeRuns.bundle;
      }
      setRunControls('bundle', false);
      hideProgress('net-bundle-progress');
      setBusy(-1);
    }
  }

  function renderBundleReport(report) {
    const out = q('net-bundle-out');
    const badge = q('net-bundle-badge');
    if (!report) return;

    const counts = report.counts || { pass: 0, warn: 0, fail: 0, unknown: 0 };
    const overallTone = counts.fail > 0 ? 'error' : (counts.warn > 0 ? 'warning' : (counts.pass > 0 ? 'success' : ''));
    badge.className = `badge${overallTone ? ` ${overallTone}` : ''}`;
    badge.textContent = counts.fail > 0 ? 'FAILURES' : (counts.warn > 0 ? 'WARNINGS' : 'COMPLETE');
    badge.classList.remove('hidden');

    const results = Array.isArray(report.results) ? report.results : [];
    const htmlBtnDisabled = report.htmlPath ? '' : ' disabled';
    const jsonBtnDisabled = report.jsonPath ? '' : ' disabled';

    out.innerHTML = `
      <div class="net-kpi-row">
        <div class="net-kpi"><div class="kv-label">Pass</div><div class="kv-value mono"><span class="badge success">${esc(counts.pass ?? 0)}</span></div></div>
        <div class="net-kpi"><div class="kv-label">Warn</div><div class="kv-value mono"><span class="badge warning">${esc(counts.warn ?? 0)}</span></div></div>
        <div class="net-kpi"><div class="kv-label">Fail</div><div class="kv-value mono"><span class="badge error">${esc(counts.fail ?? 0)}</span></div></div>
        <div class="net-kpi"><div class="kv-label">Unknown</div><div class="kv-value mono"><span class="badge">${esc(counts.unknown ?? 0)}</span></div></div>
      </div>
      <div class="mono muted" style="margin-bottom:8px;">${esc(report.summary || '')}</div>
      <div class="inline-actions" style="margin-bottom:10px;">
        <button type="button" id="net-bundle-open-html" class="retro-btn compact primary"${htmlBtnDisabled}>[ OPEN HTML REPORT ]</button>
        <button type="button" id="net-bundle-open-json" class="retro-btn compact"${jsonBtnDisabled}>[ OPEN JSON ]</button>
      </div>
      ${results.length
        ? `<div class="table-wrap"><table class="retro-table">
            <thead><tr><th>Check</th><th>Target</th><th>Status</th><th>Summary</th><th>Duration</th></tr></thead>
            <tbody>
              ${results.map((r) => `<tr>
                <td><b>${esc(r.label || r.actionId || 'Check')}</b></td>
                <td class="cell-mono">${valueOrUnknown(r.target)}</td>
                <td>${statusLedAndBadge(r.status)}</td>
                <td class="cell-wrap">${valueOrUnknown(r.summary)}</td>
                <td class="cell-mono">${Number.isFinite(r.durationMs) ? esc(`${r.durationMs} ms`) : unknownBadge()}</td>
              </tr>`).join('')}
            </tbody>
          </table></div>`
        : '<div class="empty-inline mono">No diagnostic check rows returned.</div>'}
    `;

    const openReportPath = async (filePath) => {
      const openFn = window.ittoolkit && window.ittoolkit.system && window.ittoolkit.system.openPath;
      if (typeof openFn !== 'function') {
        toast('File open API is unavailable', 'error');
        return;
      }
      try {
        await openFn(filePath);
      } catch (err) {
        toast(`Could not open report: ${err.message || err}`, 'error');
      }
    };
    const openHtmlBtn = q('net-bundle-open-html');
    const openJsonBtn = q('net-bundle-open-json');
    if (openHtmlBtn && report.htmlPath) {
      openHtmlBtn.onclick = () => openReportPath(report.htmlPath);
    }
    if (openJsonBtn && report.jsonPath) {
      openJsonBtn.onclick = () => openReportPath(report.jsonPath);
    }
  }

  function bindEvents() {
    const root = localState.root;
    if (!root) return;

    root.querySelectorAll('[data-net-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.netTab));
    });

    q('net-ping-run').addEventListener('click', runPing);
    q('net-ping-cancel').addEventListener('click', () => cancelOperation('ping'));
    q('net-reach-run').addEventListener('click', runReachability);

    q('net-scan-auth').addEventListener('change', (e) => {
      q('net-scan-run').disabled = !e.target.checked || Boolean(localState.activeRuns.scan);
    });
    q('net-scan-run').addEventListener('click', runSubnetScan);
    q('net-scan-cancel').addEventListener('click', () => cancelOperation('scan'));

    q('net-ip-refresh').addEventListener('click', refreshAdapters);
    q('net-routes-refresh').addEventListener('click', refreshAdapters);

    q('net-dns-run').addEventListener('click', runDnsLookup);
    q('net-dns-flush').addEventListener('click', runFlushDns);

    q('net-port-run').addEventListener('click', runPortTest);
    q('net-conn-run').addEventListener('click', refreshConnections);
    q('net-conn-filter').addEventListener('input', renderConnections);

    q('net-trace-run').addEventListener('click', runTrace);
    q('net-trace-cancel').addEventListener('click', () => cancelOperation('trace'));

    q('net-wifi-refresh').addEventListener('click', refreshWifi);

    q('net-prof-new').addEventListener('click', () => openProfileModal(null));
    q('net-prof-import').addEventListener('click', importProfiles);
    q('net-prof-export').addEventListener('click', exportProfiles);
    q('net-bundle-profile').addEventListener('change', (e) => {
      localState.activeBundleProfileId = e.target.value;
    });
    q('net-bundle-run').addEventListener('click', runBundle);
    q('net-bundle-cancel').addEventListener('click', () => cancelOperation('bundle'));

    q('net-prof-list').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-prof-edit]');
      if (editBtn) {
        const found = localState.profiles.find((p) => p.id === editBtn.dataset.profEdit);
        if (found) openProfileModal(found);
        return;
      }
      const delBtn = e.target.closest('[data-prof-del]');
      if (delBtn) {
        deleteProfile(delBtn.dataset.profDel);
      }
    });

    q('net-prof-list').addEventListener('change', (e) => {
      const cb = e.target.closest('[data-prof-select]');
      if (!cb) return;
      const id = cb.dataset.profSelect;
      if (cb.checked) localState.selectedProfileIds.add(id);
      else localState.selectedProfileIds.delete(id);
    });
  }

  function ensureMounted(ctx) {
    if (ctx) localState.ctx = ctx;
    if (localState.mounted && localState.root) return true;
    const container = document.getElementById('screen-network');
    if (!container) return false;
    localState.root = container;
    container.innerHTML = renderHtml();
    bindEvents();
    localState.mounted = true;
    switchTab(localState.activeTab);
    return true;
  }

  function onProgress(data) {
    if (!data || typeof data !== 'object') return;
    const runId = data.runId ? String(data.runId) : '';
    const pct = data.percent ?? 0;
    const text = data.text || '';

    const progressMap = {
      ping: 'net-ping-progress',
      reach: 'net-reach-progress',
      scan: 'net-scan-progress',
      ip: 'net-ip-progress',
      dns: 'net-dns-progress',
      port: 'net-port-progress',
      connections: 'net-conn-progress',
      trace: 'net-trace-progress',
      wifi: 'net-wifi-progress',
      bundle: 'net-bundle-progress',
    };

    if (runId) {
      for (const [opKey, activeId] of Object.entries(localState.activeRuns)) {
        if (activeId === runId && progressMap[opKey]) {
          showProgress(progressMap[opKey], pct, text);
          return;
        }
      }
    }

    if (data.source === 'network_bundle' && localState.activeRuns.bundle) {
      showProgress('net-bundle-progress', pct, text);
    }
  }

  window.ITToolkitScreens = window.ITToolkitScreens || {};
  window.ITToolkitScreens.network = {
    mount(ctx) {
      ensureMounted(ctx);
    },
    onShow(ctx) {
      if (!ensureMounted(ctx)) return;
      if (!localState.profilesLoaded) {
        loadProfiles();
      }
    },
    onProgress,
  };
})();
