'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  NETWORK_ACTION_ALLOWLIST,
  isPlainObject,
  validateSafeHost,
  validatePort,
  validatePrivateCidr,
} = require('../ipc/security');
const { redactSensitiveObject, redactSensitiveText } = require('../services/redaction');

const VALID_DNS_TYPES = new Set(['A', 'AAAA', 'CNAME', 'MX', 'TXT']);
const VALID_CONN_STATES = new Set(['All', 'Listen', 'Established']);

const DEFAULT_NETWORK_PROFILES = Object.freeze([
  {
    id: 'default_local',
    name: 'Standard Connectivity',
    description: 'Default gateway ping, DNS lookup, internet reachability, IP configuration, and Wi-Fi metadata.',
    builtIn: true,
    pingTargets: [''],
    dnsHosts: ['microsoft.com'],
    dnsServer: '',
    portChecks: [{ host: 'www.microsoft.com', port: 443 }],
    fileServer: '',
    printer: '',
    traceTarget: '',
    includeIpConfig: true,
    includeWifi: true,
    includeConnections: false,
  },
  {
    id: 'campus_lab',
    name: 'Campus Lab Baseline',
    description: 'Template for lab gateway, DNS, optional domain/file server, printer, and active listening ports.',
    builtIn: true,
    pingTargets: [''],
    dnsHosts: ['microsoft.com'],
    dnsServer: '',
    portChecks: [],
    fileServer: '',
    printer: '',
    traceTarget: '8.8.8.8',
    includeIpConfig: true,
    includeWifi: true,
    includeConnections: true,
  },
]);

function escapeHtmlLocal(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clampInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeProfileId(rawId, fallbackName) {
  const base = String(rawId || fallbackName || 'profile')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return base || `profile_${Date.now()}`;
}

function validateNetworkProfile(raw, { requireId = false } = {}) {
  if (!isPlainObject(raw)) {
    throw new Error('Profile must be a plain object');
  }
  const name = String(raw.name || '').trim();
  if (!name || name.length > 80) {
    throw new Error('Profile name must be 1–80 characters');
  }
  const description = String(raw.description || '').trim().slice(0, 300);

  const pingTargets = [];
  if (raw.pingTargets !== undefined) {
    if (!Array.isArray(raw.pingTargets) || raw.pingTargets.length > 10) {
      throw new Error('pingTargets must be an array of at most 10 targets');
    }
    for (const t of raw.pingTargets) {
      const s = String(t ?? '').trim();
      if (s && !validateSafeHost(s)) throw new Error(`Invalid ping target: ${s}`);
      pingTargets.push(s);
    }
  }

  const dnsHosts = [];
  if (raw.dnsHosts !== undefined) {
    if (!Array.isArray(raw.dnsHosts) || raw.dnsHosts.length > 10) {
      throw new Error('dnsHosts must be an array of at most 10 hostnames');
    }
    for (const h of raw.dnsHosts) {
      const s = String(h ?? '').trim();
      if (!s) continue;
      if (!validateSafeHost(s)) throw new Error(`Invalid DNS hostname: ${s}`);
      dnsHosts.push(s);
    }
  }

  const dnsServer = String(raw.dnsServer || '').trim();
  if (dnsServer && !validateSafeHost(dnsServer)) {
    throw new Error(`Invalid DNS server: ${dnsServer}`);
  }

  const portChecks = [];
  if (raw.portChecks !== undefined) {
    if (!Array.isArray(raw.portChecks) || raw.portChecks.length > 20) {
      throw new Error('portChecks must be an array of at most 20 entries');
    }
    for (const pc of raw.portChecks) {
      if (!isPlainObject(pc)) throw new Error('Each portCheck must be an object { host, port }');
      const host = String(pc.host || '').trim();
      if (!validateSafeHost(host)) throw new Error(`Invalid portCheck host: ${host}`);
      if (!validatePort(pc.port)) throw new Error(`Invalid portCheck port: ${pc.port}`);
      portChecks.push({ host, port: Number(pc.port) });
    }
  }

  const fileServer = String(raw.fileServer || '').trim();
  if (fileServer) {
    const cleanHost = fileServer.replace(/^\\\\/, '').split(/[\\/]/)[0];
    if (!validateSafeHost(cleanHost)) throw new Error(`Invalid file server host: ${fileServer}`);
  }

  const printer = String(raw.printer || '').trim();
  if (printer) {
    const cleanPrinter = printer.replace(/^\\\\/, '').split(/[\\/]/)[0];
    if (!validateSafeHost(cleanPrinter)) throw new Error(`Invalid printer host: ${printer}`);
  }

  const traceTarget = String(raw.traceTarget || '').trim();
  if (traceTarget && !validateSafeHost(traceTarget)) {
    throw new Error(`Invalid traceTarget: ${traceTarget}`);
  }

  const id = sanitizeProfileId(raw.id, name);
  if (requireId && DEFAULT_NETWORK_PROFILES.some((p) => p.id === id)) {
    throw new Error(`Cannot overwrite built-in profile "${id}"`);
  }

  return {
    id: DEFAULT_NETWORK_PROFILES.some((p) => p.id === id) ? `${id}_${Date.now()}` : id,
    name,
    description,
    builtIn: false,
    pingTargets,
    dnsHosts,
    dnsServer,
    portChecks,
    fileServer,
    printer,
    traceTarget,
    includeIpConfig: raw.includeIpConfig !== false,
    includeWifi: raw.includeWifi !== false,
    includeConnections: Boolean(raw.includeConnections),
  };
}

function validateNetworkParams(actionId, params = {}) {
  if (!NETWORK_ACTION_ALLOWLIST.has(actionId)) {
    throw new Error(`Disallowed network action: ${String(actionId)}`);
  }
  const p = isPlainObject(params) ? params : {};

  if (actionId === 'net_ping') {
    const target = String(p.Target || '').trim();
    if (target && !validateSafeHost(target)) {
      throw new Error(`Invalid ping target: ${target}`);
    }
    return {
      Target: target,
      Count: clampInt(p.Count, 4, 1, 20),
      TimeoutMs: clampInt(p.TimeoutMs, 2000, 200, 10000),
    };
  }

  if (actionId === 'net_dns') {
    const name = String(p.Name || 'microsoft.com').trim();
    if (!validateSafeHost(name)) {
      throw new Error(`Invalid DNS hostname: ${name}`);
    }
    const server = String(p.Server || '').trim();
    if (server && !validateSafeHost(server)) {
      throw new Error(`Invalid DNS server: ${server}`);
    }
    const recordType = String(p.RecordType || 'A').trim().toUpperCase();
    if (!VALID_DNS_TYPES.has(recordType)) {
      throw new Error(`Invalid DNS record type: ${recordType}`);
    }
    return { Name: name, Server: server, RecordType: recordType };
  }

  if (actionId === 'net_port') {
    const target = String(p.Target || '').trim();
    if (!validateSafeHost(target)) {
      throw new Error(`Invalid port test target: ${target}`);
    }
    if (!validatePort(p.Port)) {
      throw new Error(`Invalid TCP port: ${String(p.Port)}`);
    }
    return {
      Target: target,
      Port: Number(p.Port),
      TimeoutMs: clampInt(p.TimeoutMs, 2000, 200, 15000),
    };
  }

  if (actionId === 'net_reach') {
    const server = String(p.Server || '').trim();
    if (server) {
      const host = server.replace(/^\\\\/, '').split(/[\\/]/)[0];
      if (!validateSafeHost(host)) throw new Error(`Invalid server host: ${server}`);
    }
    const printer = String(p.Printer || '').trim();
    if (printer) {
      const host = printer.replace(/^\\\\/, '').split(/[\\/]/)[0];
      if (!validateSafeHost(host)) throw new Error(`Invalid printer host: ${printer}`);
    }
    return { Server: server, Printer: printer };
  }

  if (actionId === 'net_trace') {
    const target = String(p.Target || '8.8.8.8').trim();
    if (!validateSafeHost(target)) {
      throw new Error(`Invalid traceroute target: ${target}`);
    }
    return {
      Target: target,
      MaxHops: clampInt(p.MaxHops, 15, 1, 30),
    };
  }

  if (actionId === 'net_connections') {
    const rawState = String(p.State || 'All').trim();
    const matched = Array.from(VALID_CONN_STATES).find((s) => s.toLowerCase() === rawState.toLowerCase());
    if (!matched) {
      throw new Error(`Invalid connection state filter: ${rawState}`);
    }
    return {
      State: matched,
      Limit: clampInt(p.Limit, 250, 10, 1000),
    };
  }

  if (actionId === 'net_discover') {
    const authorized = p.Authorized === true || String(p.Authorized || '').toLowerCase() === 'true';
    if (!authorized) {
      throw new Error('Explicit authorization is required for subnet discovery');
    }
    const cidr = String(p.SubnetCidr || '').trim();
    if (!validatePrivateCidr(cidr)) {
      throw new Error('Subnet must be private RFC1918 (10.x, 172.16-31.x, 192.168.x) or link-local (169.254.x) with prefix /24 to /30');
    }
    return {
      SubnetCidr: cidr,
      Authorized: 'true',
      TimeoutMs: clampInt(p.TimeoutMs, 400, 100, 2000),
      Concurrency: clampInt(p.Concurrency, 16, 1, 32),
    };
  }

  // net_wifi_profiles, net_ipconfig, dns_flush take no user parameters
  return {};
}

function buildNetworkReportHtml(report) {
  const s = report.summary || { ok: 0, warn: 0, fail: 0, unknown: 0, total: 0 };
  const checks = Array.isArray(report.checks) ? report.checks : [];

  const statusColor = (st) => {
    if (st === 'ok') return '#0B7A43';
    if (st === 'warn') return '#8A6100';
    if (st === 'fail' || st === 'error') return '#B3261E';
    return '#5C574D';
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>IT Toolkit Network Report - ${escapeHtmlLocal(report.pcName)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: Inter, Segoe UI, sans-serif; background: #F2EBDD; color: #1B1B1B; margin: 0; padding: 16px; font-size: 12px; }
    h1 { font-family: Consolas, monospace; font-size: 18px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 6px; margin: 0 0 10px 0; }
    h2 { font-family: Consolas, monospace; font-size: 13px; text-transform: uppercase; margin: 14px 0 6px 0; }
    .meta { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; background: #FBF6EA; border: 2px solid #1B1B1B; padding: 10px; margin-bottom: 12px; }
    .lbl { font-family: Consolas, monospace; font-size: 10px; color: #5C574D; text-transform: uppercase; }
    .val { font-family: Consolas, monospace; font-weight: 700; }
    table { width: 100%; border-collapse: collapse; background: #FBF6EA; }
    th, td { border: 1px solid #1B1B1B; padding: 6px 8px; text-align: left; vertical-align: top; word-break: break-word; }
    th { background: #E8DFCB; font-family: Consolas, monospace; font-size: 10px; text-transform: uppercase; }
  </style>
</head>
<body>
  <h1>Network Diagnostic Report &mdash; ${escapeHtmlLocal(report.pcName)}</h1>
  <div class="meta">
    <div><div class="lbl">Generated</div><div class="val">${escapeHtmlLocal(report.generatedAt)}</div></div>
    <div><div class="lbl">Profile</div><div class="val">${escapeHtmlLocal(report.profileName)}</div></div>
    <div><div class="lbl">Checks</div><div class="val">${escapeHtmlLocal(s.total)} total</div></div>
    <div><div class="lbl">Results</div><div class="val">${escapeHtmlLocal(s.ok)} OK / ${escapeHtmlLocal(s.warn)} WARN / ${escapeHtmlLocal(s.fail)} FAIL / ${escapeHtmlLocal(s.unknown)} UNKNOWN</div></div>
  </div>
  <h2>Check Results</h2>
  <table>
    <thead><tr><th>Check</th><th>Target</th><th>Status</th><th>Summary</th><th>Duration</th></tr></thead>
    <tbody>
      ${checks.length
        ? checks.map((c) => `<tr>
            <td>${escapeHtmlLocal(c.name || c.actionId)}</td>
            <td>${escapeHtmlLocal(c.target || '-')}</td>
            <td style="font-weight:700;color:${statusColor(c.status)}">${escapeHtmlLocal(String(c.status || 'unknown').toUpperCase())}</td>
            <td>${escapeHtmlLocal(c.summary || '')}</td>
            <td>${escapeHtmlLocal(c.durationMs !== undefined ? `${c.durationMs} ms` : '-')}</td>
          </tr>`).join('')
        : '<tr><td colspan="5">No checks were executed.</td></tr>'}
    </tbody>
  </table>
</body>
</html>`;
}

class NetworkEngine {
  constructor(engine) {
    this.engine = engine;
    this.activeRunId = null;
    this.bundleCancelled = false;
  }

  get profilesPath() {
    return path.join(this.engine.writableRoot, 'config', 'network_profiles.json');
  }

  _readCustomProfiles() {
    try {
      if (!fs.existsSync(this.profilesPath)) return [];
      const raw = JSON.parse(fs.readFileSync(this.profilesPath, 'utf8'));
      const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.profiles) ? raw.profiles : []);
      return list.filter((p) => p && typeof p === 'object' && !p.builtIn);
    } catch (_) {
      return [];
    }
  }

  _writeCustomProfiles(list) {
    fs.mkdirSync(path.dirname(this.profilesPath), { recursive: true });
    const payload = { schemaVersion: 1, updatedAt: new Date().toISOString(), profiles: list };
    fs.writeFileSync(this.profilesPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  }

  listProfiles() {
    const custom = this._readCustomProfiles();
    return [...DEFAULT_NETWORK_PROFILES.map((p) => ({ ...p })), ...custom];
  }

  saveProfile(rawProfile) {
    const validated = validateNetworkProfile(rawProfile);
    const custom = this._readCustomProfiles();
    const existingIdx = rawProfile && rawProfile.id
      ? custom.findIndex((p) => p.id === rawProfile.id)
      : -1;
    if (existingIdx >= 0) {
      validated.id = custom[existingIdx].id;
      custom[existingIdx] = validated;
    } else {
      custom.push(validated);
    }
    this._writeCustomProfiles(custom);
    this.engine.log?.('INFO', 'Network', `Saved network profile "${validated.name}" (${validated.id})`);
    return validated;
  }

  deleteProfile(id) {
    if (DEFAULT_NETWORK_PROFILES.some((p) => p.id === id)) {
      throw new Error(`Cannot delete built-in profile "${id}"`);
    }
    const custom = this._readCustomProfiles();
    const next = custom.filter((p) => p.id !== id);
    if (next.length === custom.length) return false;
    this._writeCustomProfiles(next);
    this.engine.log?.('INFO', 'Network', `Deleted network profile "${id}"`);
    return true;
  }

  exportProfiles() {
    const payload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      profiles: this._readCustomProfiles(),
    };
    return JSON.stringify(payload, null, 2);
  }

  importProfiles(rawJson) {
    let parsed;
    try {
      parsed = JSON.parse(String(rawJson || ''));
    } catch (e) {
      throw new Error(`Invalid JSON: ${e.message}`);
    }
    const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.profiles) ? parsed.profiles : null);
    if (!list) {
      throw new Error('Expected JSON array or { profiles: [...] } object');
    }
    if (list.length > 50) {
      throw new Error('Too many profiles in import file (max 50)');
    }
    const validated = list.map((item) => validateNetworkProfile(item));
    const existing = this._readCustomProfiles();
    const byId = new Map(existing.map((p) => [p.id, p]));
    for (const prof of validated) {
      byId.set(prof.id, prof);
    }
    const merged = Array.from(byId.values());
    this._writeCustomProfiles(merged);
    return { importedCount: validated.length, profiles: this.listProfiles() };
  }

  cancelActiveTask() {
    this.bundleCancelled = true;
    if (this.activeRunId && typeof this.engine.cancelOperation === 'function') {
      const ok = this.engine.cancelOperation(this.activeRunId);
      this.activeRunId = null;
      return ok;
    }
    return false;
  }

  async runNetworkAction(actionId, params = {}) {
    let safeParams;
    try {
      safeParams = validateNetworkParams(actionId, params);
    } catch (e) {
      return {
        id: String(actionId || 'network'),
        status: 'error',
        summary: e.message,
        data: { badArgs: true },
        messages: [e.message],
        findings: [],
        warnings: [],
        changes: [],
        resultSchemaVersion: 2,
      };
    }

    const runId = `net:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`;
    this.activeRunId = runId;
    try {
      return await this.engine.runAction(actionId, 'Apply', safeParams, { runId });
    } finally {
      if (this.activeRunId === runId) this.activeRunId = null;
    }
  }

  async runDiagnosticBundle({ profileId = 'default_local', profile = null, checks = null } = {}) {
    this.bundleCancelled = false;
    const activeProfile = profile
      ? validateNetworkProfile(profile)
      : (this.listProfiles().find((p) => p.id === profileId) || DEFAULT_NETWORK_PROFILES[0]);

    const queue = [];
    if (Array.isArray(checks) && checks.length > 0) {
      for (const c of checks) {
        if (c && NETWORK_ACTION_ALLOWLIST.has(c.actionId)) {
          queue.push({
            actionId: c.actionId,
            name: String(c.name || c.actionId),
            target: String(c.target || ''),
            params: isPlainObject(c.params) ? c.params : {},
          });
        }
      }
    } else {
      if (activeProfile.includeIpConfig) {
        queue.push({ actionId: 'net_ipconfig', name: 'IP Configuration', target: 'local', params: {} });
      }
      for (const pt of activeProfile.pingTargets || []) {
        queue.push({ actionId: 'net_ping', name: 'Ping', target: pt || 'default gateway', params: { Target: pt, Count: 2, TimeoutMs: 1500 } });
      }
      for (const dh of activeProfile.dnsHosts || []) {
        queue.push({
          actionId: 'net_dns',
          name: 'DNS Lookup',
          target: dh,
          params: { Name: dh, Server: activeProfile.dnsServer || '', RecordType: 'A' },
        });
      }
      queue.push({
        actionId: 'net_reach',
        name: 'Reachability',
        target: [activeProfile.fileServer, activeProfile.printer].filter(Boolean).join(', ') || 'gateway/DNS/internet',
        params: { Server: activeProfile.fileServer || '', Printer: activeProfile.printer || '' },
      });
      for (const pc of activeProfile.portChecks || []) {
        queue.push({
          actionId: 'net_port',
          name: 'TCP Port',
          target: `${pc.host}:${pc.port}`,
          params: { Target: pc.host, Port: pc.port, TimeoutMs: 2000 },
        });
      }
      if (activeProfile.traceTarget) {
        queue.push({
          actionId: 'net_trace',
          name: 'Trace Route',
          target: activeProfile.traceTarget,
          params: { Target: activeProfile.traceTarget, MaxHops: 12 },
        });
      }
      if (activeProfile.includeWifi) {
        queue.push({ actionId: 'net_wifi_profiles', name: 'Wi-Fi Metadata', target: 'local', params: {} });
      }
      if (activeProfile.includeConnections) {
        queue.push({ actionId: 'net_connections', name: 'Active Connections', target: 'local', params: { State: 'Listen', Limit: 100 } });
      }
    }

    const executed = [];
    const counts = { ok: 0, warn: 0, fail: 0, unknown: 0, total: 0 };

    for (const step of queue) {
      if (this.bundleCancelled) {
        counts.unknown++;
        counts.total++;
        executed.push({
          actionId: step.actionId,
          name: step.name,
          target: step.target,
          status: 'unknown',
          summary: 'Skipped (bundle cancelled)',
          durationMs: 0,
          data: {},
        });
        continue;
      }

      const res = await this.runNetworkAction(step.actionId, step.params);
      const rawStatus = String(res && res.status ? res.status : 'unknown').toLowerCase();
      // Never treat unsupported, cancelled, or unavailable data as a passing check
      let normStatus = 'unknown';
      if (rawStatus === 'ok') normStatus = 'ok';
      else if (rawStatus === 'warn') normStatus = 'warn';
      else if (rawStatus === 'fail' || rawStatus === 'error') normStatus = 'fail';
      else normStatus = 'unknown';

      counts[normStatus]++;
      counts.total++;
      executed.push({
        actionId: step.actionId,
        name: step.name,
        target: step.target,
        status: normStatus,
        rawStatus,
        summary: redactSensitiveText(res && res.summary ? res.summary : 'No summary'),
        durationMs: Number(res && res.durationMs ? res.durationMs : 0),
        data: redactSensitiveObject((res && res.data) || {}),
      });
    }

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const pcName = (process.env.COMPUTERNAME || os.hostname() || 'PC').replace(/[^A-Za-z0-9_-]/g, '_');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    const overallStatus = counts.fail > 0
      ? 'fail'
      : (counts.warn > 0 ? 'warn' : (counts.unknown > 0 && counts.ok === 0 ? 'unknown' : 'ok'));

    const report = redactSensitiveObject({
      schemaVersion: 1,
      generatedAt: now.toISOString(),
      pcName,
      profileId: activeProfile.id,
      profileName: activeProfile.name,
      overallStatus,
      summary: counts,
      checks: executed,
    });

    const reportsDir = path.join(this.engine.writableRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const base = path.join(reportsDir, `network_${pcName}_${stamp}`);
    const jsonPath = `${base}.json`;
    const htmlPath = `${base}.html`;

    fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    fs.writeFileSync(htmlPath, buildNetworkReportHtml(report), 'utf8');
    this.engine.log?.('INFO', 'Network', `Generated network bundle report ${path.basename(base)}.{json,html}`);

    return {
      status: overallStatus,
      summary: `Network bundle (${activeProfile.name}): ${counts.ok} ok, ${counts.warn} warn, ${counts.fail} fail, ${counts.unknown} unknown`,
      report,
      jsonPath,
      htmlPath,
    };
  }
}

module.exports = {
  DEFAULT_NETWORK_PROFILES,
  NetworkEngine,
  validateNetworkProfile,
  validateNetworkParams,
  buildNetworkReportHtml,
};
