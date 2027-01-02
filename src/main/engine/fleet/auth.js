'use strict';

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const tls = require('tls');
const { redactSensitiveText } = require('../security-utils');
const { normalizeFingerprint, normalizeServerUrl, toHttpsOrigin } = require('./meshctrl');

const DEFAULT_INACTIVITY_LOCK_MINUTES = 10;

const CONFIG_DEFAULTS = {
  schemaVersion: 1,
  serverUrl: '',
  pinnedFingerprint: '',
  inactivityLockMinutes: DEFAULT_INACTIVITY_LOCK_MINUTES,
  dryRunDefault: true,
};

function formatColonFingerprint(hex64) {
  const norm = normalizeFingerprint(hex64);
  if (!norm) return '';
  return norm.match(/.{2}/g).join(':');
}

function timingSafeFingerprintEqual(fpA, fpB) {
  const aHex = normalizeFingerprint(fpA);
  const bHex = normalizeFingerprint(fpB);
  if (!aHex || !bHex) return false;
  const aBuf = Buffer.from(aHex, 'hex');
  const bBuf = Buffer.from(bHex, 'hex');
  if (aBuf.length !== 32 || bBuf.length !== 32) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function pickCn(dnObj) {
  if (!dnObj || typeof dnObj !== 'object') return '';
  const cn = dnObj.CN;
  if (Array.isArray(cn)) return cn.length > 0 ? String(cn[0]) : '';
  return cn !== undefined && cn !== null ? String(cn) : '';
}

function inspectServerCertificate(serverUrl, timeoutMs = 10000) {
  const wsUrl = normalizeServerUrl(serverUrl);
  const origin = toHttpsOrigin(wsUrl);
  const parsed = new URL(origin);
  if (parsed.protocol !== 'https:') {
    return Promise.reject(new Error('TLS certificate inspection requires an https:// or wss:// server URL'));
  }

  const host = parsed.hostname;
  const port = parsed.port ? Number(parsed.port) : 443;
  const safeTimeoutMs = (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0)
    ? Math.floor(timeoutMs)
    : 10000;

  return new Promise((resolve, reject) => {
    let settled = false;
    let socket = null;
    let timer = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (socket) {
        try {
          socket.destroy();
        } catch (_) {
          // Ignore destroy errors.
        }
        socket = null;
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(redactSensitiveText((err && err.message) || String(err || 'TLS inspection failed'))));
    };

    timer = setTimeout(() => {
      fail(new Error(`TLS certificate inspection timed out after ${safeTimeoutMs}ms`));
    }, safeTimeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    const tlsOpts = {
      host,
      port,
      rejectUnauthorized: false,
    };
    if (!net.isIP(host)) {
      tlsOpts.servername = host;
    }

    try {
      socket = tls.connect(tlsOpts, () => {
        if (settled) return;
        let cert = null;
        try {
          cert = socket.getPeerCertificate(false);
        } catch (certErr) {
          fail(certErr);
          return;
        }
        if (!cert || !cert.fingerprint256) {
          fail(new Error('Server did not present a TLS certificate'));
          return;
        }
        const fp = normalizeFingerprint(cert.fingerprint256);
        if (!fp) {
          fail(new Error('Server certificate did not include a valid SHA-256 fingerprint'));
          return;
        }
        const subjectCN = pickCn(cert.subject);
        const issuerCN = pickCn(cert.issuer);
        const selfSigned = Boolean(
          cert.subject && cert.issuer && JSON.stringify(cert.subject) === JSON.stringify(cert.issuer)
        );
        const result = {
          ok: true,
          serverUrl: wsUrl,
          host,
          port,
          fingerprint256: fp,
          fingerprintColon: formatColonFingerprint(fp),
          subjectCN,
          issuerCN,
          validFrom: cert.valid_from ? String(cert.valid_from) : '',
          validTo: cert.valid_to ? String(cert.valid_to) : '',
          selfSigned,
        };
        settled = true;
        cleanup();
        resolve(result);
      });
      socket.once('error', fail);
    } catch (connErr) {
      fail(connErr);
    }
  });
}

function detectIsAdmin(userInfo) {
  if (!userInfo || typeof userInfo !== 'object') return false;
  if (userInfo.isAdmin === true) return true;
  if (userInfo.siteadmin === undefined || userInfo.siteadmin === null) return false;
  const sa = Number(userInfo.siteadmin);
  if (!Number.isFinite(sa)) return false;
  return (sa >>> 0) !== 0;
}

function parseLoginTokenResponse(res) {
  if (!res || !res.ok) return null;

  const extractFromObj = (obj) => {
    if (!obj || typeof obj !== 'object') return null;
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : '';
    if (typeof obj.tokenUser === 'string' && obj.tokenUser && typeof obj.tokenPass === 'string' && obj.tokenPass) {
      return { tokenUser: obj.tokenUser, tokenPass: obj.tokenPass, name };
    }
    if (typeof obj.token === 'string' && obj.token.trim()) {
      return { token: obj.token.trim(), name };
    }
    if (typeof obj.loginToken === 'string' && obj.loginToken.trim()) {
      return { token: obj.loginToken.trim(), name };
    }
    return null;
  };

  if (res.data !== null && res.data !== undefined) {
    if (typeof res.data === 'object') {
      const fromData = extractFromObj(res.data);
      if (fromData) return fromData;
    } else if (typeof res.data === 'string') {
      const trimmedData = res.data.trim();
      if (trimmedData && !/\s/.test(trimmedData)) {
        return { token: trimmedData, name: '' };
      }
    }
  }

  const rawStdout = typeof res.stdout === 'string' ? res.stdout.trim() : '';
  if (!rawStdout) return null;

  try {
    const parsedJson = JSON.parse(rawStdout);
    if (typeof parsedJson === 'object' && parsedJson !== null) {
      const fromJson = extractFromObj(parsedJson);
      if (fromJson) return fromJson;
    } else if (typeof parsedJson === 'string' && parsedJson.trim() && !/\s/.test(parsedJson.trim())) {
      return { token: parsedJson.trim(), name: '' };
    }
  } catch (_) {
    // MeshCentral 1.1.57 LoginTokens --add --json prints util.inspect format; parse safely with regex.
  }

  const tokenUserMatch = rawStdout.match(/\btokenUser['"]?\s*:\s*['"]([^'"\r\n]+)['"]/);
  const tokenPassMatch = rawStdout.match(/\btokenPass['"]?\s*:\s*['"]([^'"\r\n]+)['"]/);
  const nameMatch = rawStdout.match(/\bname['"]?\s*:\s*['"]([^'"\r\n]+)['"]/);
  if (tokenUserMatch && tokenPassMatch) {
    return {
      tokenUser: tokenUserMatch[1],
      tokenPass: tokenPassMatch[1],
      name: nameMatch ? nameMatch[1].trim() : '',
    };
  }

  const plainUserMatch = rawStdout.match(/^Username:\s*(\S+)\s*$/m);
  const plainPassMatch = rawStdout.match(/^Password:\s*(\S+)\s*$/m);
  const plainNameMatch = rawStdout.match(/^Token name:\s*(.+?)\s*$/m);
  if (plainUserMatch && plainPassMatch) {
    return {
      tokenUser: plainUserMatch[1],
      tokenPass: plainPassMatch[1],
      name: plainNameMatch ? plainNameMatch[1].trim() : '',
    };
  }

  const tokenFieldMatch = rawStdout.match(/\btoken['"]?\s*:\s*['"]([^'"\r\n]+)['"]/);
  if (tokenFieldMatch && tokenFieldMatch[1]) {
    return {
      token: tokenFieldMatch[1],
      name: nameMatch ? nameMatch[1].trim() : '',
    };
  }

  return null;
}

class FleetAuth {
  constructor({
    writableRoot,
    runner,
    certInspector = inspectServerCertificate,
    onStatusChanged = null,
    inactivityLockMs = DEFAULT_INACTIVITY_LOCK_MINUTES * 60 * 1000,
  } = {}) {
    if (typeof writableRoot !== 'string' || !writableRoot.trim()) {
      throw new Error('writableRoot is required for FleetAuth');
    }
    this._writableRoot = writableRoot;
    this._configPath = path.join(writableRoot, 'config', 'fleet_meshctrl.json');
    this._runner = runner;
    this._certInspector = certInspector;
    this._onStatusChanged = typeof onStatusChanged === 'function' ? onStatusChanged : null;
    this._inactivityLockMs = (
      typeof inactivityLockMs === 'number' && Number.isFinite(inactivityLockMs) && inactivityLockMs > 0
    )
      ? Math.floor(inactivityLockMs)
      : DEFAULT_INACTIVITY_LOCK_MINUTES * 60 * 1000;
    this._lockTimer = null;
    this._lockReason = 'locked';
    this._session = this._emptySession();
    this._config = this._loadConfig();
    this._dryRun = Boolean(this._config.dryRunDefault);
  }

  _emptySession() {
    return {
      signedIn: false,
      username: '',
      isAdmin: false,
      userRights: null,
      serverUrl: '',
      pinnedFingerprint: '',
      password: '',
      loginToken: null,
      loginTokenName: '',
      signedInAt: null,
      lastActivityAt: null,
      warning: '',
    };
  }

  _sanitizeConfig(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    let serverUrl = '';
    if (typeof src.serverUrl === 'string' && src.serverUrl.trim()) {
      serverUrl = normalizeServerUrl(src.serverUrl);
    }
    const pinnedFingerprint = normalizeFingerprint(src.pinnedFingerprint);
    const lockMinNum = Number(src.inactivityLockMinutes);
    const inactivityLockMinutes = (Number.isFinite(lockMinNum) && lockMinNum >= 1 && lockMinNum <= 1440)
      ? Math.round(lockMinNum)
      : DEFAULT_INACTIVITY_LOCK_MINUTES;
    const dryRunDefault = typeof src.dryRunDefault === 'boolean'
      ? src.dryRunDefault
      : CONFIG_DEFAULTS.dryRunDefault;

    return {
      schemaVersion: 1,
      serverUrl,
      pinnedFingerprint,
      inactivityLockMinutes,
      dryRunDefault,
    };
  }

  _loadConfig() {
    try {
      if (!fs.existsSync(this._configPath)) {
        return { ...CONFIG_DEFAULTS };
      }
      const raw = JSON.parse(fs.readFileSync(this._configPath, 'utf8'));
      return this._sanitizeConfig(raw);
    } catch (_) {
      return { ...CONFIG_DEFAULTS };
    }
  }

  _writeConfig(cfg) {
    const dir = path.dirname(this._configPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this._configPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(cfg, null, 2), 'utf8');
    fs.renameSync(tmpPath, this._configPath);
  }

  getConfig() {
    return { ...this._config };
  }

  saveNonSecretConfig(partial = {}) {
    const src = (partial && typeof partial === 'object') ? partial : {};
    const merged = {
      schemaVersion: 1,
      serverUrl: src.serverUrl !== undefined ? src.serverUrl : this._config.serverUrl,
      pinnedFingerprint: src.pinnedFingerprint !== undefined ? src.pinnedFingerprint : this._config.pinnedFingerprint,
      inactivityLockMinutes: src.inactivityLockMinutes !== undefined
        ? src.inactivityLockMinutes
        : this._config.inactivityLockMinutes,
      dryRunDefault: src.dryRunDefault !== undefined ? src.dryRunDefault : this._config.dryRunDefault,
    };
    const sanitized = this._sanitizeConfig(merged);
    this._config = sanitized;
    this._writeConfig(sanitized);
    return { ...this._config };
  }

  async inspectCert(serverUrl) {
    const normalizedUrl = normalizeServerUrl(serverUrl);
    return this._certInspector(normalizedUrl);
  }

  async pinCert(serverUrl, expectedFingerprint) {
    const normalizedUrl = normalizeServerUrl(serverUrl);
    const expected = normalizeFingerprint(expectedFingerprint);
    if (!expected) {
      throw new Error('Expected SHA-256 certificate fingerprint must be 64 hex characters');
    }
    const live = await this._certInspector(normalizedUrl);
    const liveFp = normalizeFingerprint(live && live.fingerprint256);
    if (!liveFp) {
      throw new Error('Server did not return a valid SHA-256 certificate fingerprint');
    }
    if (!timingSafeFingerprintEqual(liveFp, expected)) {
      throw new Error('TLS certificate fingerprint mismatch — refusing to pin');
    }
    this.saveNonSecretConfig({
      serverUrl: normalizedUrl,
      pinnedFingerprint: liveFp,
    });
    this._emitStatus();
    return {
      ok: true,
      serverUrl: normalizedUrl,
      pinnedFingerprint: liveFp,
      fingerprintColon: formatColonFingerprint(liveFp),
      cert: live,
    };
  }

  async signIn({ serverUrl, username, password, token2fa = '' } = {}) {
    if (!this._runner || typeof this._runner.run !== 'function') {
      throw new Error('MeshCtrl runner is not configured');
    }
    const normalizedUrl = normalizeServerUrl(serverUrl);
    const cleanUser = typeof username === 'string' ? username.trim() : '';
    const cleanPass = typeof password === 'string' ? password : '';
    const cleanToken = token2fa == null ? '' : String(token2fa).trim();

    if (!cleanUser) throw new Error('Username is required');
    if (!cleanPass) throw new Error('Password is required');

    const cfg = this.getConfig();
    const pinnedFp = normalizeFingerprint(cfg.pinnedFingerprint);
    if (!pinnedFp) {
      throw new Error('Server TLS certificate is not pinned — inspect and pin the certificate first');
    }
    if (cfg.serverUrl && normalizeServerUrl(cfg.serverUrl) !== normalizedUrl) {
      throw new Error('Server URL does not match the pinned server — inspect and pin the certificate first');
    }

    const liveCert = await this._certInspector(normalizedUrl);
    const liveFp = normalizeFingerprint(liveCert && liveCert.fingerprint256);
    if (!liveFp || !timingSafeFingerprintEqual(liveFp, pinnedFp)) {
      throw new Error('TLS certificate fingerprint mismatch — sign-in aborted');
    }

    const initCreds = {
      loginuser: cleanUser,
      loginpass: cleanPass,
    };
    if (cleanToken) {
      initCreds.token = cleanToken;
    }

    const userRes = await this._runner.run('UserInfo', ['--json'], {
      serverUrl: normalizedUrl,
      credentials: initCreds,
      pinnedFingerprint: pinnedFp,
      parseJson: true,
    });

    if (!userRes || !userRes.ok) {
      const detail = (userRes && (userRes.error || userRes.stderr || userRes.stdout)) || 'Authentication failed';
      throw new Error(`Sign-in failed: ${redactSensitiveText(detail)}`);
    }

    let userInfo = null;
    if (userRes.data && typeof userRes.data === 'object') {
      userInfo = (userRes.data.userinfo && typeof userRes.data.userinfo === 'object')
        ? userRes.data.userinfo
        : userRes.data;
    }
    if (!userInfo) {
      const detail = userRes.stdout || 'Invalid credentials or unexpected server response';
      throw new Error(`Sign-in failed: ${redactSensitiveText(detail)}`);
    }

    const isAdmin = detectIsAdmin(userInfo);
    const userRights = userInfo.siteadmin !== undefined ? userInfo.siteadmin : null;
    const resolvedUsername = typeof userInfo.name === 'string' && userInfo.name.trim()
      ? userInfo.name.trim()
      : cleanUser;

    let loginToken = null;
    let loginTokenName = '';
    let retainedPassword = cleanPass;
    let warning = '';

    try {
      const tokRes = await this._runner.run(
        'LoginTokens',
        ['--add', 'fleet', '--expire', '60', '--json'],
        {
          serverUrl: normalizedUrl,
          credentials: initCreds,
          pinnedFingerprint: pinnedFp,
          parseJson: true,
          redactOutput: false,
        }
      );
      const parsedToken = parseLoginTokenResponse(tokRes);
      if (parsedToken) {
        loginToken = parsedToken;
        loginTokenName = parsedToken.name || 'fleet';
        retainedPassword = '';
      } else {
        warning = 'Server did not issue an ephemeral login token; password is held in memory only until lock or shutdown.';
      }
    } catch (_) {
      warning = 'Unable to mint ephemeral login token; password is held in memory only until lock or shutdown.';
    }

    initCreds.loginpass = '';
    if (initCreds.token) initCreds.token = '';

    const now = Date.now();
    this._clearLockTimer();
    this._lockReason = '';
    this._session = {
      signedIn: true,
      username: resolvedUsername,
      isAdmin,
      userRights,
      serverUrl: normalizedUrl,
      pinnedFingerprint: pinnedFp,
      password: retainedPassword,
      loginToken,
      loginTokenName,
      signedInAt: now,
      lastActivityAt: now,
      warning,
    };

    this._resetLockTimer();
    this._emitStatus();
    return this.getSessionStatus();
  }

  _clearLockTimer() {
    if (this._lockTimer) {
      clearTimeout(this._lockTimer);
      this._lockTimer = null;
    }
  }

  _resetLockTimer() {
    this._clearLockTimer();
    if (!this._session.signedIn) return;
    this._lockTimer = setTimeout(() => {
      void this.lock('inactivity');
    }, this._inactivityLockMs);
    if (this._lockTimer && typeof this._lockTimer.unref === 'function') {
      this._lockTimer.unref();
    }
  }

  _emitStatus() {
    if (this._onStatusChanged) {
      try {
        this._onStatusChanged(this.getSessionStatus());
      } catch (_) {
        // Status listeners must never break auth state transitions.
      }
    }
  }

  _credentialsFromParts(username, password, loginToken) {
    if (loginToken && typeof loginToken === 'object') {
      if (loginToken.tokenUser && loginToken.tokenPass) {
        return {
          loginuser: loginToken.tokenUser,
          loginpass: loginToken.tokenPass,
        };
      }
      if (loginToken.token) {
        return {
          loginuser: username,
          loginkey: loginToken.token,
        };
      }
    }
    if (password) {
      return {
        loginuser: username,
        loginpass: password,
      };
    }
    return null;
  }

  touchActivity() {
    if (!this._session.signedIn) return false;
    this._session.lastActivityAt = Date.now();
    this._resetLockTimer();
    return true;
  }

  getActiveCredentials() {
    if (!this._session.signedIn) {
      throw new Error('Fleet console is locked — please sign in');
    }
    const creds = this._credentialsFromParts(
      this._session.username,
      this._session.password,
      this._session.loginToken
    );
    if (!creds) {
      throw new Error('Fleet console is locked — please sign in');
    }
    this.touchActivity();
    return creds;
  }

  async lock(reason = 'manual') {
    this._clearLockTimer();

    const wasSignedIn = this._session.signedIn;
    const tokenName = this._session.loginTokenName;
    const serverUrl = this._session.serverUrl;
    const pinnedFingerprint = this._session.pinnedFingerprint;
    const revokeCreds = this._session.loginToken
      ? this._credentialsFromParts(this._session.username, '', this._session.loginToken)
      : null;

    // Zero sensitive session state synchronously before awaiting network cleanup.
    if (this._session.loginToken && typeof this._session.loginToken === 'object') {
      this._session.loginToken.tokenPass = '';
      this._session.loginToken.tokenUser = '';
      this._session.loginToken.token = '';
    }
    this._session.password = '';
    this._session.loginToken = null;
    this._session.loginTokenName = '';
    this._session = this._emptySession();
    this._lockReason = String(reason || 'manual');

    if (wasSignedIn && tokenName && serverUrl && revokeCreds && this._runner && typeof this._runner.run === 'function') {
      try {
        await this._runner.run('LoginTokens', ['--remove', tokenName], {
          serverUrl,
          credentials: revokeCreds,
          pinnedFingerprint,
          timeoutMs: 5000,
        });
      } catch (_) {
        // Best-effort token revocation; session is already locked locally.
      } finally {
        if (revokeCreds.loginpass) revokeCreds.loginpass = '';
        if (revokeCreds.loginkey) revokeCreds.loginkey = '';
      }
    }

    this._emitStatus();
    return this.getSessionStatus();
  }

  async shutdown() {
    return this.lock('shutdown');
  }

  setDryRun(enabled) {
    this._dryRun = Boolean(enabled);
    this._emitStatus();
    return this._dryRun;
  }

  getSessionStatus() {
    const signedIn = Boolean(this._session.signedIn);
    const inactivityRemainingMs = (signedIn && this._session.lastActivityAt)
      ? Math.max(0, this._inactivityLockMs - (Date.now() - this._session.lastActivityAt))
      : 0;
    return {
      signedIn,
      locked: !signedIn,
      lockReason: signedIn ? '' : (this._lockReason || 'locked'),
      username: signedIn ? this._session.username : '',
      isAdmin: signedIn ? Boolean(this._session.isAdmin) : false,
      serverUrl: signedIn ? this._session.serverUrl : (this._config.serverUrl || ''),
      pinnedFingerprint: signedIn ? this._session.pinnedFingerprint : (this._config.pinnedFingerprint || ''),
      hasEphemeralToken: Boolean(signedIn && this._session.loginToken),
      inactivityLockMinutes: Math.max(1, Math.round(this._inactivityLockMs / 60000)),
      inactivityRemainingMs,
      dryRun: Boolean(this._dryRun),
    };
  }
}

module.exports = {
  FleetAuth,
  inspectServerCertificate,
  DEFAULT_INACTIVITY_LOCK_MINUTES,
};
