'use strict';

const UNGROUPED_ID = '__ungrouped__';
const VALID_FILTERS = new Set(['all', 'online', 'offline', 'amt']);

function normalizeHostKey(name) {
  if (typeof name !== 'string') return '';
  return name.trim().toLowerCase();
}

function shortHostKey(name) {
  const full = normalizeHostKey(name);
  if (!full) return '';
  const dotIdx = full.indexOf('.');
  return dotIdx > 0 ? full.slice(0, dotIdx) : full;
}

function normalizeTags(rawTags) {
  if (Array.isArray(rawTags)) {
    return rawTags
      .map((t) => String(t === null || t === undefined ? '' : t).replace(/\0/g, '').trim())
      .filter(Boolean);
  }
  if (typeof rawTags === 'string' && rawTags.trim()) {
    return rawTags
      .split(',')
      .map((t) => t.replace(/\0/g, '').trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeUsers(rawUsers) {
  if (Array.isArray(rawUsers)) {
    return rawUsers
      .map((u) => String(u === null || u === undefined ? '' : u).replace(/\0/g, '').trim())
      .filter(Boolean);
  }
  if (typeof rawUsers === 'string' && rawUsers.trim()) {
    return [rawUsers.replace(/\0/g, '').trim()];
  }
  return [];
}

function buildLocalAssetIndex(localAssets) {
  const exactMap = new Map();
  const shortMap = new Map();
  if (!Array.isArray(localAssets)) {
    return { exactMap, shortMap };
  }

  for (const asset of localAssets) {
    if (!asset || typeof asset !== 'object') continue;
    const machineId = typeof asset.machineId === 'string' && asset.machineId.trim()
      ? asset.machineId.trim()
      : (typeof asset.id === 'string' && asset.id.trim() ? asset.id.trim() : '');
    if (!machineId) continue;

    const rawName = asset.computerName || asset.hostname || asset.name || '';
    const exact = normalizeHostKey(rawName);
    const short = shortHostKey(rawName);
    if (exact && !exactMap.has(exact)) exactMap.set(exact, machineId);
    if (short && !shortMap.has(short)) shortMap.set(short, machineId);
  }

  return { exactMap, shortMap };
}

function matchAssetMachineId(deviceName, assetIndex) {
  const exact = normalizeHostKey(deviceName);
  if (exact && assetIndex.exactMap.has(exact)) {
    return assetIndex.exactMap.get(exact);
  }
  const short = shortHostKey(deviceName);
  if (short && assetIndex.shortMap.has(short)) {
    return assetIndex.shortMap.get(short);
  }
  return null;
}

function normalizeGroup(raw) {
  const id = typeof raw._id === 'string' && raw._id.trim()
    ? raw._id.trim()
    : (typeof raw.id === 'string' ? raw.id.trim() : '');
  if (!id) return null;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
  const desc = typeof raw.desc === 'string' ? raw.desc.replace(/\0/g, '').trim() : '';
  const mtype = raw.mtype !== undefined && raw.mtype !== null && Number.isFinite(Number(raw.mtype))
    ? Number(raw.mtype)
    : null;

  return {
    id,
    name,
    desc,
    mtype,
    devices: [],
    counts: { total: 0, online: 0, offline: 0, amt: 0 },
  };
}

function normalizeDevice(raw, assetIndex) {
  const id = typeof raw._id === 'string' && raw._id.trim()
    ? raw._id.trim()
    : (typeof raw.id === 'string' ? raw.id.trim() : '');
  if (!id) return null;

  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
  const meshid = typeof raw.meshid === 'string' && raw.meshid.trim()
    ? raw.meshid.trim()
    : UNGROUPED_ID;
  const rawConn = Number(raw.conn || 0);
  const conn = Number.isFinite(rawConn) ? rawConn : 0;
  const online = Boolean(raw.online === true || (conn & 1));
  const hasAmtProp = Boolean(
    raw.amt && (typeof raw.amt !== 'object' || Object.keys(raw.amt).length > 0)
  );
  const amt = Boolean(hasAmtProp || (conn & 2));

  return {
    id,
    name,
    meshid,
    groupId: meshid,
    conn,
    online,
    amt,
    ip: typeof raw.ip === 'string' ? raw.ip.trim() : '',
    osdesc: typeof raw.osdesc === 'string' ? raw.osdesc.replace(/\0/g, '').trim() : '',
    lboot: raw.lboot !== undefined && raw.lboot !== null ? raw.lboot : null,
    av: raw.av !== undefined && raw.av !== null ? raw.av : null,
    tags: normalizeTags(raw.tags),
    desc: typeof raw.desc === 'string' ? raw.desc.replace(/\0/g, '').trim() : '',
    users: normalizeUsers(raw.users),
    assetMachineId: matchAssetMachineId(name, assetIndex),
  };
}

function computeLabCounts(devices) {
  let online = 0;
  let amt = 0;
  for (const d of devices) {
    if (d.online) online += 1;
    if (d.amt) amt += 1;
  }
  const total = devices.length;
  return { total, online, offline: total - online, amt };
}

function buildLabTree(groups = [], devices = [], localAssets = []) {
  const safeGroups = Array.isArray(groups) ? groups : [];
  const safeDevices = Array.isArray(devices) ? devices : [];
  const assetIndex = buildLocalAssetIndex(localAssets);
  const labMap = new Map();

  for (const rawGroup of safeGroups) {
    if (!rawGroup || typeof rawGroup !== 'object') continue;
    const lab = normalizeGroup(rawGroup);
    if (lab && !labMap.has(lab.id)) {
      labMap.set(lab.id, lab);
    }
  }

  for (const rawDevice of safeDevices) {
    if (!rawDevice || typeof rawDevice !== 'object') continue;
    const device = normalizeDevice(rawDevice, assetIndex);
    if (!device) continue;

    let lab = labMap.get(device.meshid);
    if (!lab) {
      const fallbackName = typeof rawDevice.groupname === 'string' && rawDevice.groupname.trim()
        ? rawDevice.groupname.trim()
        : (device.meshid === UNGROUPED_ID ? 'Ungrouped' : device.meshid);
      lab = {
        id: device.meshid,
        name: fallbackName,
        desc: '',
        mtype: null,
        devices: [],
        counts: { total: 0, online: 0, offline: 0, amt: 0 },
      };
      labMap.set(lab.id, lab);
    }
    lab.devices.push(device);
  }

  const labs = Array.from(labMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  );

  let totalDevices = 0;
  let totalOnline = 0;
  let totalAmt = 0;

  for (const lab of labs) {
    lab.devices.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    lab.counts = computeLabCounts(lab.devices);
    totalDevices += lab.counts.total;
    totalOnline += lab.counts.online;
    totalAmt += lab.counts.amt;
  }

  return {
    fetchedAt: new Date().toISOString(),
    labs,
    totals: {
      labs: labs.length,
      devices: totalDevices,
      online: totalOnline,
      offline: totalDevices - totalOnline,
      amt: totalAmt,
    },
  };
}

function matchesSearch(device, labName, query) {
  if (!query) return true;
  const haystacks = [
    device.name,
    device.ip,
    device.osdesc,
    labName,
    device.desc,
    Array.isArray(device.tags) ? device.tags.join(' ') : '',
    Array.isArray(device.users) ? device.users.join(' ') : '',
  ];
  for (const value of haystacks) {
    if (value && String(value).toLowerCase().includes(query)) return true;
  }
  return false;
}

function matchesStatusFilter(device, filter) {
  if (filter === 'online') return Boolean(device.online);
  if (filter === 'offline') return !device.online;
  if (filter === 'amt') return Boolean(device.amt);
  return true;
}

function filterLabTree(tree, { search = '', filter = 'all', groupIds = [] } = {}) {
  if (!tree || !Array.isArray(tree.labs)) {
    return {
      fetchedAt: null,
      labs: [],
      totals: { labs: 0, devices: 0, online: 0, offline: 0, amt: 0 },
    };
  }

  const normalizedSearch = typeof search === 'string' ? search.trim().toLowerCase() : '';
  const normalizedFilter = typeof filter === 'string' && VALID_FILTERS.has(filter.trim().toLowerCase())
    ? filter.trim().toLowerCase()
    : 'all';
  const groupSet = new Set(
    Array.isArray(groupIds)
      ? groupIds.map((g) => (typeof g === 'string' ? g.trim() : '')).filter(Boolean)
      : []
  );
  const restrictEmptyLabs = Boolean(normalizedSearch) || normalizedFilter !== 'all';

  const labs = [];
  let totalDevices = 0;
  let totalOnline = 0;
  let totalAmt = 0;

  for (const lab of tree.labs) {
    if (!lab || typeof lab !== 'object') continue;
    if (groupSet.size > 0 && !groupSet.has(lab.id)) continue;

    const labDevices = Array.isArray(lab.devices) ? lab.devices : [];
    const matched = labDevices.filter((device) =>
      matchesStatusFilter(device, normalizedFilter) && matchesSearch(device, lab.name || '', normalizedSearch)
    );

    if (restrictEmptyLabs && matched.length === 0) continue;

    const counts = computeLabCounts(matched);
    labs.push({
      id: lab.id,
      name: lab.name,
      desc: lab.desc || '',
      mtype: lab.mtype !== undefined ? lab.mtype : null,
      devices: matched.map((d) => ({ ...d, tags: Array.isArray(d.tags) ? [...d.tags] : [], users: Array.isArray(d.users) ? [...d.users] : [] })),
      counts,
    });

    totalDevices += counts.total;
    totalOnline += counts.online;
    totalAmt += counts.amt;
  }

  return {
    fetchedAt: tree.fetchedAt || null,
    labs,
    totals: {
      labs: labs.length,
      devices: totalDevices,
      online: totalOnline,
      offline: totalDevices - totalOnline,
      amt: totalAmt,
    },
  };
}

class FleetInventory {
  constructor({ runner = null, auth = null, engine = null } = {}) {
    this.runner = runner;
    this.auth = auth;
    this.engine = engine;
    this._lastTree = null;
  }

  getCachedTree() {
    return this._lastTree;
  }

  clearCache() {
    this._lastTree = null;
  }

  findDevice(deviceId) {
    if (!this._lastTree || typeof deviceId !== 'string' || !deviceId.trim()) return null;
    const id = deviceId.trim();
    for (const lab of this._lastTree.labs) {
      for (const dev of lab.devices) {
        if (dev.id === id) {
          return { ...dev, labId: lab.id, labName: lab.name };
        }
      }
    }
    return null;
  }

  findGroup(groupId) {
    if (!this._lastTree || typeof groupId !== 'string' || !groupId.trim()) return null;
    const id = groupId.trim();
    for (const lab of this._lastTree.labs) {
      if (lab.id === id) return lab;
    }
    return null;
  }

  isDeviceOffline(deviceId) {
    const dev = this.findDevice(deviceId);
    if (!dev) return false;
    return !dev.online;
  }

  _readLocalAssets() {
    try {
      if (this.engine && typeof this.engine.listAssets === 'function') {
        const res = this.engine.listAssets();
        return Array.isArray(res) ? res : [];
      }
      if (this.engine && this.engine.assetEngine && typeof this.engine.assetEngine.listAssets === 'function') {
        const res = this.engine.assetEngine.listAssets();
        return Array.isArray(res) ? res : [];
      }
    } catch (_) {
      // Asset linking is optional; never block live inventory refresh.
    }
    return [];
  }

  _extractJsonArray(res, commandName) {
    if (!res || res.ok === false) {
      const msg = (res && (res.error || res.stderr || res.stdout)) || `${commandName} failed`;
      throw new Error(String(msg).trim());
    }
    if (Array.isArray(res.data)) return res.data;
    if (Array.isArray(res.json)) return res.json;
    if (res.stdout && typeof res.stdout === 'string') {
      const trimmed = res.stdout.trim();
      if (!trimmed) return [];
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    }
    throw new Error(`${commandName} did not return a JSON array`);
  }

  async fetch({ search = '', filter = 'all', groupIds = [], useCache = false } = {}) {
    if (useCache && this._lastTree) {
      return filterLabTree(this._lastTree, { search, filter, groupIds });
    }
    if (!this.runner || typeof this.runner.run !== 'function') {
      throw new Error('MeshCtrlRunner is not configured');
    }

    const credentials = (this.auth && typeof this.auth.getActiveCredentials === 'function')
      ? this.auth.getActiveCredentials()
      : null;
    const status = (this.auth && typeof this.auth.getSessionStatus === 'function')
      ? this.auth.getSessionStatus()
      : null;
    const cfg = (this.auth && typeof this.auth.getConfig === 'function')
      ? this.auth.getConfig()
      : null;
    const serverUrl = (status && status.serverUrl) || (cfg && cfg.serverUrl) || '';
    const pinnedFingerprint = (status && status.pinnedFingerprint) || (cfg && cfg.pinnedFingerprint) || '';

    if (this.auth && typeof this.auth.touchActivity === 'function') {
      this.auth.touchActivity();
    }

    const runOpts = {
      serverUrl,
      pinnedFingerprint,
      credentials,
      parseJson: true,
    };

    const [groupsRes, devicesRes] = await Promise.all([
      this.runner.run('ListDeviceGroups', ['--json'], runOpts),
      this.runner.run('ListDevices', ['--details', '--json'], runOpts),
    ]);

    const groups = this._extractJsonArray(groupsRes, 'ListDeviceGroups');
    const devices = this._extractJsonArray(devicesRes, 'ListDevices');
    const localAssets = this._readLocalAssets();

    this._lastTree = buildLabTree(groups, devices, localAssets);
    return filterLabTree(this._lastTree, { search, filter, groupIds });
  }
}

module.exports = {
  FleetInventory,
  buildLabTree,
  filterLabTree,
};
