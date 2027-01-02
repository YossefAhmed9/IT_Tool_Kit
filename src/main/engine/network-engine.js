const fs = require('fs');
const os = require('os');
const path = require('path');

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.\-:_]{0,253}$/;
const MAX_NAME_LENGTH = 80;
const MAX_PORT_CHECKS = 10;
const MAX_IMPORT_PROFILES = 100;

const ALLOWED_BUNDLE_CHECKS = [
  'net_adapters_ip',
  'net_reach',
  'net_ping',
  'net_dns',
  'net_port',
  'net_trace',
  'net_wifi_profiles',
  'net_connections',
];

const DEFAULT_BUNDLE_CHECKS = [
  'net_adapters_ip',
  'net_reach',
  'net_ping',
  'net_dns',
  'net_wifi_profiles',
  'net_connections',
];

const DEFAULT_NETWORK_PROFILE = {
  id: 'campus_default',
  name: 'Campus / Lab Standard',
  builtIn: true,
  pingTarget: '8.8.8.8',
  dnsHost: 'microsoft.com',
  dnsServer: '',
  fileServer: '',
  printer: '',
  portChecks: [{ target: 'www.microsoft.com', port: 443 }],
  traceTarget: '8.8.8.8',
  domainController: '',
};

const HOST_FIELDS = [
  'pingTarget',
  'dnsHost',
  'dnsServer',
  'fileServer',
  'printer',
  'traceTarget',
  'domainController',
];

function cloneProfile(profile) {
  return {
    id: profile.id,
    name: profile.name,
    builtIn: Boolean(profile.builtIn),
    pingTarget: profile.pingTarget || '',
    dnsHost: profile.dnsHost || '',
    dnsServer: profile.dnsServer || '',
    fileServer: profile.fileServer || '',
    printer: profile.printer || '',
    portChecks: Array.isArray(profile.portChecks)
      ? profile.portChecks.map((pc) => ({ target: String(pc.target), port: Number(pc.port) }))
      : [],
    traceTarget: profile.traceTarget || '',
    domainController: profile.domainController || '',
  };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeHostName(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return SAFE_HOST_RE.test(trimmed);
}

function slugifyProfileId(name) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return base || `profile_${Date.now()}`;
}

function validateHostField(fieldName, value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') {
    throw new Error(`Invalid ${fieldName}: expected string`);
  }
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (!isSafeHostName(trimmed)) {
    throw new Error(`Invalid host/IP for ${fieldName}: "${trimmed}"`);
  }
  return trimmed;
}

function validatePortChecks(rawPortChecks) {
  if (rawPortChecks === undefined || rawPortChecks === null) return [];
  if (!Array.isArray(rawPortChecks)) {
    throw new Error('portChecks must be an array');
  }
  if (rawPortChecks.length > MAX_PORT_CHECKS) {
    throw new Error(`portChecks cannot exceed ${MAX_PORT_CHECKS} entries`);
  }
  return rawPortChecks.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`portChecks[${idx}] must be an object`);
    }
    const target = typeof item.target === 'string' ? item.target.trim() : '';
    if (!isSafeHostName(target)) {
      throw new Error(`portChecks[${idx}].target is invalid: "${target}"`);
    }
    const portNum = Number(item.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error(`portChecks[${idx}].port must be an integer between 1 and 65535`);
    }
    return { target, port: portNum };
  });
}

function validateProfile(raw, { allowGenerateId = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Profile must be a JSON object');
  }
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) {
    throw new Error('Profile name is required');
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new Error(`Profile name must be ${MAX_NAME_LENGTH} characters or fewer`);
  }

  let id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id && allowGenerateId) {
    id = slugifyProfileId(name);
  }
  if (!SAFE_ID_RE.test(id)) {
    throw new Error(`Invalid profile id "${id}": use 1-64 characters [A-Za-z0-9_-]`);
  }

  const normalized = {
    id,
    name,
    builtIn: Boolean(raw.builtIn),
    pingTarget: '',
    dnsHost: '',
    dnsServer: '',
    fileServer: '',
    printer: '',
    portChecks: validatePortChecks(raw.portChecks),
    traceTarget: '',
    domainController: '',
  };

  for (const field of HOST_FIELDS) {
    normalized[field] = validateHostField(field, raw[field]);
  }
  return normalized;
}

function formatFileTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('-') + '_' + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function buildNetworkReportHtml(report) {
  const counts = report.counts || { pass: 0, warn: 0, fail: 0, unknown: 0 };
  const results = Array.isArray(report.results) ? report.results : [];
  const identity = report.identity || {};
  const pcName = identity.pcName || report.pcName || 'PC';

  const statusClass = (st) => {
    const s = String(st || '').toLowerCase();
    if (s === 'ok') return 'st-ok';
    if (s === 'warn') return 'st-warn';
    if (s === 'fail') return 'st-fail';
    return 'st-unknown';
  };

  const rowsHtml = results.length
    ? results.map((r) => {
      const label = r.label || r.actionId || 'Check';
      const st = String(r.status || 'unknown').toUpperCase();
      const targetStr = r.target ? String(r.target) : '-';
      const dur = Number.isFinite(r.durationMs) ? `${r.durationMs} ms` : '-';
      return `<tr>
        <td>${escapeHtml(r.actionId || '')}</td>
        <td>${escapeHtml(label)}</td>
        <td>${escapeHtml(targetStr)}</td>
        <td class="${statusClass(r.status)}">${escapeHtml(st)}</td>
        <td>${escapeHtml(r.summary || '')}</td>
        <td>${escapeHtml(dur)}</td>
      </tr>`;
    }).join('')
    : '<tr><td colspan="6">No diagnostic checks were executed.</td></tr>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>IT Toolkit Network Report - ${escapeHtml(pcName)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; border-radius: 0; }
    body { font-family: Consolas, 'Courier New', monospace; background: #F2EBDD; color: #1B1B1B; margin: 0; padding: 14px; font-size: 11px; line-height: 1.4; }
    h1 { font-size: 18px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 6px; margin: 0 0 10px 0; }
    h2 { font-size: 13px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 3px; margin: 14px 0 6px 0; break-after: avoid; }
    .box { background: #FBF6EA; border: 2px solid #1B1B1B; padding: 10px 12px; margin-bottom: 10px; break-inside: avoid; }
    .meta-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 10px; }
    .kpi { background: #FBF6EA; border: 2px solid #1B1B1B; padding: 8px 10px; }
    .label { font-size: 9px; color: #5C574D; text-transform: uppercase; }
    .val { font-size: 12px; font-weight: 700; word-break: break-word; }
    .kpi-num { font-size: 22px; font-weight: 700; }
    table { width: 100%; border-collapse: collapse; background: #FBF6EA; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td { border: 1px solid #1B1B1B; padding: 5px 6px; text-align: left; vertical-align: top; word-break: break-word; }
    th { background: #E8DFCB; font-size: 10px; text-transform: uppercase; }
    .st-ok { color: #0B7A43; font-weight: 700; }
    .st-warn { color: #8A6100; font-weight: 700; }
    .st-fail { color: #B3261E; font-weight: 700; }
    .st-unknown { color: #5C574D; font-weight: 700; }
    .footer { font-size: 9px; color: #5C574D; margin-top: 12px; }
  </style>
</head>
<body>
  <h1>IT TOOLKIT &mdash; NETWORK DIAGNOSTIC REPORT</h1>
  <div class="box">
    <div class="meta-grid">
      <div><div class="label">PC Name</div><div class="val">${escapeHtml(pcName)}</div></div>
      <div><div class="label">Profile</div><div class="val">${escapeHtml(report.profileName || report.profileId || '-')}</div></div>
      <div><div class="label">Generated</div><div class="val">${escapeHtml(report.generatedAt || '-')}</div></div>
      <div><div class="label">Duration</div><div class="val">${escapeHtml(`${report.durationMs || 0} ms`)}</div></div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi"><div class="label">Pass</div><div class="kpi-num st-ok">${escapeHtml(counts.pass)}</div></div>
    <div class="kpi"><div class="label">Warn</div><div class="kpi-num st-warn">${escapeHtml(counts.warn)}</div></div>
    <div class="kpi"><div class="label">Fail</div><div class="kpi-num st-fail">${escapeHtml(counts.fail)}</div></div>
    <div class="kpi"><div class="label">Unknown / Unsup</div><div class="kpi-num st-unknown">${escapeHtml(counts.unknown)}</div></div>
  </div>

  <h2>Summary</h2>
  <div class="box">${escapeHtml(report.summary || '')}</div>

  <h2>Diagnostic Results (${results.length})</h2>
  <table>
    <thead>
      <tr>
        <th>Action</th>
        <th>Check</th>
        <th>Target</th>
        <th>Status</th>
        <th>Summary</th>
        <th>Duration</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
  <div class="footer">Generated by IT Toolkit Network Toolbox &middot; Report ID: ${escapeHtml(report.id || '-')} &middot; Wi-Fi keys and credentials are never collected.</div>
</body>
</html>`;
}

class NetworkEngine {
  constructor(engine) {
    this.engine = engine;
    this.profilesPath = path.join(this.engine.writableRoot, 'config', 'network_profiles.json');
  }

  _log(level, message) {
    if (this.engine && typeof this.engine.log === 'function') {
      this.engine.log(level, 'Network', message);
    }
  }

  _emitProgress(payload) {
    if (this.engine && typeof this.engine.emit === 'function') {
      this.engine.emit('progress', payload);
    }
  }

  _writeProfilesFile(profiles) {
    fs.mkdirSync(path.dirname(this.profilesPath), { recursive: true });
    const payload = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      profiles: profiles.map(cloneProfile),
    };
    fs.writeFileSync(this.profilesPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  }

  _seedDefaultProfiles() {
    const starter = cloneProfile(DEFAULT_NETWORK_PROFILE);
    try {
      this._writeProfilesFile([starter]);
    } catch (e) {
      this._log('WARN', `Could not persist default network profile: ${e.message}`);
    }
    return [starter];
  }

  listProfiles() {
    if (!fs.existsSync(this.profilesPath)) {
      return this._seedDefaultProfiles();
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.profilesPath, 'utf8'));
      const rawList = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.profiles) ? raw.profiles : null);
      if (!rawList) {
        return this._seedDefaultProfiles();
      }
      const valid = [];
      const seen = new Set();
      for (const item of rawList) {
        try {
          const p = validateProfile(item, { allowGenerateId: false });
          if (!seen.has(p.id)) {
            seen.add(p.id);
            valid.push(p);
          }
        } catch (err) {
          this._log('WARN', `Skipping invalid network profile entry: ${err.message}`);
        }
      }
      if (valid.length === 0) {
        return this._seedDefaultProfiles();
      }
      return valid.map(cloneProfile);
    } catch (e) {
      this._log('WARN', `Failed reading network_profiles.json: ${e.message}`);
      return this._seedDefaultProfiles();
    }
  }

  saveProfile(profile) {
    const validated = validateProfile(profile, { allowGenerateId: true });
    const profiles = this.listProfiles();
    const idx = profiles.findIndex((p) => p.id === validated.id);
    if (idx >= 0) {
      profiles[idx] = validated;
    } else {
      profiles.push(validated);
    }
    this._writeProfilesFile(profiles);
    this._log('INFO', `Saved network profile "${validated.name}" (${validated.id})`);
    return cloneProfile(validated);
  }

  deleteProfile(profileId) {
    const id = typeof profileId === 'string' ? profileId.trim() : '';
    if (!SAFE_ID_RE.test(id)) {
      throw new Error(`Invalid profile id: "${id}"`);
    }
    const profiles = this.listProfiles();
    const idx = profiles.findIndex((p) => p.id === id);
    if (idx < 0) {
      throw new Error(`Network profile not found: "${id}"`);
    }
    profiles.splice(idx, 1);
    this._writeProfilesFile(profiles);
    this._log('INFO', `Deleted network profile "${id}"`);
    return { ok: true, deleted: id, profiles: profiles.map(cloneProfile) };
  }

  exportProfilesToJson(profileIds, targetPath) {
    const all = this.listProfiles();
    let selected = all;
    if (Array.isArray(profileIds) && profileIds.length > 0) {
      const wanted = new Set(profileIds.map((id) => String(id).trim()));
      selected = all.filter((p) => wanted.has(p.id));
    }

    const outPath = (typeof targetPath === 'string' && targetPath.trim())
      ? targetPath.trim()
      : path.join(this.engine.writableRoot, 'reports', `network_profiles_${formatFileTimestamp()}.json`);

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const payload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      profiles: selected.map(cloneProfile),
    };
    fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    this._log('INFO', `Exported ${selected.length} network profile(s) to ${outPath}`);
    return { ok: true, path: outPath, count: selected.length };
  }

  importProfilesFromJson(jsonText) {
    if (typeof jsonText !== 'string' || !jsonText.trim()) {
      throw new Error('Import JSON is empty');
    }
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch (e) {
      throw new Error(`Invalid JSON: ${e.message}`);
    }

    const rawProfiles = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === 'object' && Array.isArray(parsed.profiles) ? parsed.profiles : null);

    if (!rawProfiles) {
      throw new Error('Import JSON must be an array or an object with a "profiles" array');
    }
    if (rawProfiles.length === 0) {
      throw new Error('Import JSON contains no profiles');
    }
    if (rawProfiles.length > MAX_IMPORT_PROFILES) {
      throw new Error(`Import exceeds maximum of ${MAX_IMPORT_PROFILES} profiles`);
    }

    const incoming = rawProfiles.map((p, idx) => {
      try {
        return validateProfile(p, { allowGenerateId: false });
      } catch (e) {
        throw new Error(`profiles[${idx}]: ${e.message}`);
      }
    });

    const existing = this.listProfiles();
    const byId = new Map(existing.map((p) => [p.id, p]));
    for (const p of incoming) {
      byId.set(p.id, p);
    }
    const merged = Array.from(byId.values());
    this._writeProfilesFile(merged);
    this._log('INFO', `Imported ${incoming.length} network profile(s)`);
    return { ok: true, importedCount: incoming.length, profiles: merged.map(cloneProfile) };
  }

  async runDiagnosticBundle({ profileId, checks, targetOverrides, runId } = {}) {
    const startMs = Date.now();
    const allowedSet = new Set(ALLOWED_BUNDLE_CHECKS);
    let selectedChecks = DEFAULT_BUNDLE_CHECKS.slice();

    if (Array.isArray(checks) && checks.length > 0) {
      selectedChecks = [];
      const seen = new Set();
      for (const c of checks) {
        const id = String(c || '').trim();
        if (allowedSet.has(id) && !seen.has(id)) {
          seen.add(id);
          selectedChecks.push(id);
        }
      }
      if (selectedChecks.length === 0) {
        throw new Error('No allowlisted diagnostic checks selected');
      }
    }

    const profiles = this.listProfiles();
    let activeProfile = null;
    if (profileId) {
      activeProfile = profiles.find((p) => p.id === String(profileId).trim()) || null;
      if (!activeProfile) {
        throw new Error(`Network profile not found: "${profileId}"`);
      }
    } else {
      activeProfile = profiles[0] || cloneProfile(DEFAULT_NETWORK_PROFILE);
    }

    const effective = cloneProfile(activeProfile);
    if (targetOverrides && typeof targetOverrides === 'object' && !Array.isArray(targetOverrides)) {
      for (const field of HOST_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(targetOverrides, field)) {
          effective[field] = validateHostField(field, targetOverrides[field]);
        }
      }
      if (Object.prototype.hasOwnProperty.call(targetOverrides, 'portChecks')) {
        effective.portChecks = validatePortChecks(targetOverrides.portChecks);
      }
    }

    const tasks = [];
    for (const actionId of selectedChecks) {
      if (actionId === 'net_adapters_ip') {
        tasks.push({ actionId, label: 'Adapters & IP', target: 'local', params: {} });
      } else if (actionId === 'net_reach') {
        const params = {};
        if (effective.fileServer) params.Server = effective.fileServer;
        if (effective.printer) params.Printer = effective.printer;
        const tLabel = [effective.fileServer, effective.printer].filter(Boolean).join(', ') || 'gateway/DNS/internet';
        tasks.push({ actionId, label: 'Reachability', target: tLabel, params });
      } else if (actionId === 'net_ping') {
        const params = {};
        if (effective.pingTarget) params.Target = effective.pingTarget;
        tasks.push({ actionId, label: 'Ping', target: effective.pingTarget || 'default gateway', params });
      } else if (actionId === 'net_dns') {
        const dnsHost = effective.dnsHost || 'microsoft.com';
        const params = { Name: dnsHost };
        if (effective.dnsServer) params.Server = effective.dnsServer;
        tasks.push({
          actionId,
          label: 'DNS Lookup',
          target: effective.dnsServer ? `${dnsHost} @ ${effective.dnsServer}` : dnsHost,
          params,
        });
      } else if (actionId === 'net_port') {
        const checksToRun = effective.portChecks.length > 0
          ? effective.portChecks.slice(0, 3)
          : [{ target: 'www.microsoft.com', port: 443 }];
        for (const pc of checksToRun) {
          tasks.push({
            actionId,
            label: 'TCP Port',
            target: `${pc.target}:${pc.port}`,
            params: { Target: pc.target, Port: pc.port },
          });
        }
      } else if (actionId === 'net_trace') {
        const traceTarget = effective.traceTarget || '8.8.8.8';
        tasks.push({ actionId, label: 'Trace Route', target: traceTarget, params: { Target: traceTarget } });
      } else if (actionId === 'net_wifi_profiles') {
        tasks.push({ actionId, label: 'Wi-Fi Profiles', target: 'WLAN', params: {} });
      } else if (actionId === 'net_connections') {
        tasks.push({ actionId, label: 'Active Connections', target: 'TCP/UDP', params: {} });
      }
    }

    const counts = { pass: 0, warn: 0, fail: 0, unknown: 0 };
    const results = [];

    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const percent = Math.round((i / Math.max(1, tasks.length)) * 95);
      this._emitProgress({
        percent,
        text: `Running ${task.label} (${i + 1}/${tasks.length})`,
        source: 'network_bundle',
        ...(runId ? { runId } : {}),
      });

      const callParams = runId ? { ...task.params, _runId: runId } : { ...task.params };
      const stepStart = Date.now();
      let res;
      try {
        res = await this.engine.runAction(task.actionId, 'Apply', callParams);
      } catch (err) {
        res = {
          id: task.actionId,
          status: 'error',
          summary: `Exception running ${task.actionId}`,
          data: {},
          messages: [err.message],
          durationMs: Date.now() - stepStart,
        };
      }

      const rawStatus = res && res.status ? String(res.status).toLowerCase() : 'unknown';
      if (rawStatus === 'ok') counts.pass++;
      else if (rawStatus === 'warn') counts.warn++;
      else if (rawStatus === 'fail') counts.fail++;
      else counts.unknown++;

      results.push({
        actionId: task.actionId,
        label: task.label,
        target: task.target,
        status: rawStatus,
        summary: (res && res.summary) ? String(res.summary) : 'No summary returned',
        durationMs: (res && Number.isFinite(res.durationMs)) ? res.durationMs : (Date.now() - stepStart),
        messages: (res && Array.isArray(res.messages)) ? res.messages.map(String) : [],
        data: (res && res.data && typeof res.data === 'object') ? res.data : {},
      });
    }

    this._emitProgress({
      percent: 100,
      text: 'Network diagnostic bundle complete',
      source: 'network_bundle',
      ...(runId ? { runId } : {}),
    });

    const durationMs = Date.now() - startMs;
    const now = new Date();
    const generatedAt = now.toISOString();
    const rawPc = (this.engine.lastIdentity && this.engine.lastIdentity.pcName)
      || process.env.COMPUTERNAME
      || os.hostname()
      || 'PC';
    const safePc = String(rawPc).replace(/[^A-Za-z0-9_-]/g, '_');
    const stamp = formatFileTimestamp(now);
    const reportId = `network_report_${safePc}_${stamp}`;
    const reportsDir = path.join(this.engine.writableRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const jsonPath = path.join(reportsDir, `${reportId}.json`);
    const htmlPath = path.join(reportsDir, `${reportId}.html`);

    const summary = `Network bundle (${effective.name}): ${counts.pass} pass, ${counts.warn} warn, ${counts.fail} fail, ${counts.unknown} unknown`;
    const reportPayload = {
      ok: true,
      id: reportId,
      summary,
      counts,
      results,
      profileId: effective.id,
      profileName: effective.name,
      pcName: rawPc,
      identity: this.engine.lastIdentity || {},
      generatedAt,
      durationMs,
    };

    fs.writeFileSync(jsonPath, `${JSON.stringify(reportPayload, null, 2)}\n`, 'utf8');
    fs.writeFileSync(htmlPath, buildNetworkReportHtml(reportPayload), 'utf8');
    this._log('INFO', `Generated network diagnostic report ${reportId}.{json,html}`);

    return {
      ok: true,
      id: reportId,
      summary,
      counts,
      results,
      profileId: effective.id,
      jsonPath,
      htmlPath,
      generatedAt,
      durationMs,
    };
  }
}

module.exports = {
  NetworkEngine,
  DEFAULT_NETWORK_PROFILE,
  ALLOWED_BUNDLE_CHECKS,
  DEFAULT_BUNDLE_CHECKS,
  validateProfile,
  isSafeHostName,
};
