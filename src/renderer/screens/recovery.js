(() => {
  'use strict';

  const WINPE_TABS = [
    { id: 'builder', label: 'WinPE Builder' },
    { id: 'offline_tools', label: 'Offline Tools' },
  ];

  const DEFAULT_ADK_URL = 'https://learn.microsoft.com/en-us/windows-hardware/get-started/adk-install';

  const local = {
    ctx: null,
    root: null,
    mounted: false,
    activeTab: 'builder',
    busyCount: 0,
    progress: { percent: 0, text: '' },
    env: null,
    selectedDiskNumber: null,
    builderForm: {
      workspaceDir: '',
      isoPath: '',
      driversDir: '',
    },
    manifestResult: null,
    builderOutput: null,
    offlineForm: {
      targetVolume: 'C:',
      outputDir: '',
      sourcePath: '',
      destPath: '',
    },
    lastCopyPreviewKey: '',
    lastCopyPreview: null,
    offlineOutput: null,
  };

  function getApi() {
    return (typeof window !== 'undefined' && window.ittoolkit) ? window.ittoolkit : null;
  }

  function getWinpeApi() {
    const api = getApi();
    return (api && api.winpe) ? api.winpe : null;
  }

  function esc(value) {
    if (local.ctx && typeof local.ctx.escapeHtml === 'function') {
      return local.ctx.escapeHtml(value);
    }
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg, kind = 'info', durationMs = 3000) {
    if (local.ctx && typeof local.ctx.showToast === 'function') {
      local.ctx.showToast(msg, kind, durationMs);
    }
  }

  function isBusy() {
    return local.busyCount > 0;
  }

  function setBusy(delta, label) {
    local.busyCount = Math.max(0, local.busyCount + delta);
    if (local.ctx && typeof local.ctx.setBusy === 'function') {
      local.ctx.setBusy(delta, label);
    }
  }

  function confirmAction(title, desc, cmd, runLabel = 'RUN', isDanger = false) {
    if (local.ctx && typeof local.ctx.confirmAction === 'function') {
      return local.ctx.confirmAction(title, desc, cmd, runLabel, isDanger);
    }
    return Promise.resolve(false);
  }

  function openFormModal(opts) {
    if (local.ctx && typeof local.ctx.openFormModal === 'function') {
      return local.ctx.openFormModal(opts);
    }
    return Promise.resolve(null);
  }

  function makeAsciiBar(pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    if (local.ctx && typeof local.ctx.asciiBar === 'function') {
      return local.ctx.asciiBar(clamped);
    }
    const filled = Math.round((clamped / 100) * 20);
    return `[${'█'.repeat(filled)}${'░'.repeat(20 - filled)}] ${clamped}%`;
  }

  function formatBytes(bytes) {
    if (local.ctx && typeof local.ctx.formatBytesShort === 'function') {
      return local.ctx.formatBytesShort(bytes);
    }
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function isIntegrityBlocked() {
    const st = (local.ctx && local.ctx.state) ? local.ctx.state : {};
    return Boolean(st.integrity && st.integrity.ok === false);
  }

  function statusBadgeClass(status) {
    const s = String(status || '').trim().toLowerCase();
    if (s === 'ok' || s === 'pass' || s === 'verified') return 'success';
    if (s === 'warn' || s === 'warning' || s === 'needs_admin' || s === 'unsupported') return 'warning';
    if (s === 'fail' || s === 'error' || s === 'blocked') return 'error';
    return 'info';
  }

  function safeHttpsUrl(rawUrl) {
    const s = String(rawUrl || '').trim();
    return /^https:\/\//i.test(s) ? s : '';
  }

  function getSelectedDisk() {
    const disks = (local.env && Array.isArray(local.env.usbDisks)) ? local.env.usbDisks : [];
    if (local.selectedDiskNumber === null) return null;
    return disks.find((d) => Number(d.diskNumber) === Number(local.selectedDiskNumber)) || null;
  }

  function copyKeyForCurrentForm() {
    return `${String(local.offlineForm.sourcePath || '').trim()}|${String(local.offlineForm.destPath || '').trim()}`;
  }

  function syncFormsFromDom() {
    if (!local.root) return;
    const ws = local.root.querySelector('#winpe-workspace-dir');
    const iso = local.root.querySelector('#winpe-iso-path');
    const drv = local.root.querySelector('#winpe-drivers-dir');
    if (ws) local.builderForm.workspaceDir = ws.value;
    if (iso) local.builderForm.isoPath = iso.value;
    if (drv) local.builderForm.driversDir = drv.value;

    const vol = local.root.querySelector('#winpe-target-vol');
    const out = local.root.querySelector('#winpe-output-dir');
    const src = local.root.querySelector('#winpe-source-path');
    const dst = local.root.querySelector('#winpe-dest-path');
    if (vol) local.offlineForm.targetVolume = vol.value;
    if (out) local.offlineForm.outputDir = out.value;
    if (src) local.offlineForm.sourcePath = src.value;
    if (dst) local.offlineForm.destPath = dst.value;
  }

  function patchProgressInPlace() {
    if (!local.root) return;
    const card = local.root.querySelector('#winpe-progress-card');
    if (!card) return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(local.progress.percent) || 0)));
    const barEl = card.querySelector('#winpe-progress-bar');
    const textEl = card.querySelector('#winpe-progress-text');
    const pctEl = card.querySelector('#winpe-progress-pct');
    if (barEl) barEl.textContent = makeAsciiBar(pct);
    if (textEl) textEl.textContent = local.progress.text || 'Working...';
    if (pctEl) pctEl.textContent = `${pct}%`;
  }

  function renderProgressCard() {
    if (!isBusy()) return '';
    const pct = Math.max(0, Math.min(100, Math.round(Number(local.progress.percent) || 0)));
    return `
      <div class="retro-card winpe-progress" id="winpe-progress-card">
        <div class="retro-card-header">
          <h3>OPERATION PROGRESS</h3>
          <span id="winpe-progress-pct" class="badge primary">${pct}%</span>
        </div>
        <div class="retro-card-body">
          <div id="winpe-progress-bar" class="ascii-bar">${esc(makeAsciiBar(pct))}</div>
          <div id="winpe-progress-text" class="mono muted">${esc(local.progress.text || 'Working...')}</div>
        </div>
      </div>`;
  }

  function renderHeader() {
    return `
      <div class="screen-header">
        <div>
          <h1>WINPE RECOVERY</h1>
          <div class="screen-sub mono">BOOTABLE RECOVERY MEDIA BUILDER &amp; OFFLINE DIAGNOSTICS (BITLOCKER NEVER BYPASSED)</div>
        </div>
        <div class="spacer"></div>
        ${isIntegrityBlocked() ? '<span class="badge error">INTEGRITY MISMATCH &mdash; APPLY BLOCKED</span>' : ''}
      </div>
      <div class="tabs winpe-tabs">
        ${WINPE_TABS.map((t) => `
          <button class="retro-btn ${local.activeTab === t.id ? 'primary' : ''}" data-winpe-tab="${esc(t.id)}">[ ${esc(t.label)} ]</button>
        `).join('')}
      </div>`;
  }

  function renderAdkCards() {
    const env = local.env;
    const adkUrl = safeHttpsUrl(env && env.adkDownloadUrl) || DEFAULT_ADK_URL;
    if (!env) {
      return `
        <div class="winpe-status-grid two-col">
          <div class="retro-card winpe-card">
            <div class="retro-card-header"><h3>WINDOWS ADK</h3><span class="badge">UNCHECKED</span></div>
            <div class="retro-card-body"><div class="mono muted">Click [ DETECT ADK &amp; USB DRIVES ] to check ADK status.</div></div>
          </div>
          <div class="retro-card winpe-card">
            <div class="retro-card-header"><h3>WINPE ADD-ON</h3><span class="badge">UNCHECKED</span></div>
            <div class="retro-card-body"><div class="mono muted">Click [ DETECT ADK &amp; USB DRIVES ] to check WinPE Add-on status.</div></div>
          </div>
        </div>`;
    }

    const adkOk = Boolean(env.adkInstalled);
    const addonOk = Boolean(env.winpeAddonInstalled);
    const downloadNotice = (!adkOk || !addonOk)
      ? `<div class="callout warning winpe-danger-note">
          <span class="mono">Missing Windows ADK or WinPE Add-on. Download official Microsoft packages before building ISO/USB media.</span>
          <button class="retro-btn compact" data-winpe-open-url="${esc(adkUrl)}">[ OPEN MICROSOFT ADK PAGE ]</button>
        </div>`
      : '';

    return `
      ${downloadNotice}
      <div class="winpe-status-grid two-col">
        <div class="retro-card winpe-card">
          <div class="retro-card-header">
            <h3>WINDOWS ADK</h3>
            <span class="badge ${adkOk ? 'success' : 'warning'}">${adkOk ? 'INSTALLED' : 'MISSING'}</span>
          </div>
          <div class="retro-card-body">
            <div class="kv-grid">
              <div><div class="kv-label">Architecture</div><div class="kv-value mono">${esc(env.architecture || 'amd64')}</div></div>
              <div><div class="kv-label">DISM Path</div><div class="kv-value mono">${esc(env.dismPath || 'Not detected')}</div></div>
            </div>
            ${!adkOk ? `<div class="mono muted" style="margin-top:8px;">Source: <span class="ext-link" data-winpe-open-url="${esc(adkUrl)}">${esc(adkUrl)}</span></div>` : ''}
          </div>
        </div>
        <div class="retro-card winpe-card">
          <div class="retro-card-header">
            <h3>WINPE ADD-ON</h3>
            <span class="badge ${addonOk ? 'success' : 'warning'}">${addonOk ? 'INSTALLED' : 'MISSING'}</span>
          </div>
          <div class="retro-card-body">
            <div class="kv-grid">
              <div><div class="kv-label">copype.cmd</div><div class="kv-value mono">${esc(env.copypePath || 'Not detected')}</div></div>
              <div><div class="kv-label">MakeWinPEMedia.cmd</div><div class="kv-value mono">${esc(env.makeWinPePath || 'Not detected')}</div></div>
            </div>
            ${!addonOk ? `<div class="mono muted" style="margin-top:8px;">Install the Windows PE Add-on for the ADK from Microsoft Learn.</div>` : ''}
          </div>
        </div>
      </div>`;
  }

  function renderUsbTable() {
    const disks = (local.env && Array.isArray(local.env.usbDisks)) ? local.env.usbDisks : [];
    const selected = getSelectedDisk();
    const blocked = isIntegrityBlocked() || isBusy();

    const rowsHtml = !local.env
      ? '<tr><td colspan="7"><div class="empty-inline mono">Click [ DETECT ADK &amp; USB DRIVES ] to enumerate removable USB disks.</div></td></tr>'
      : (!disks.length
        ? '<tr><td colspan="7"><div class="empty-inline mono">No non-system, non-boot removable USB disks detected.</div></td></tr>'
        : disks.map((d) => {
          const isSel = selected && Number(selected.diskNumber) === Number(d.diskNumber);
          return `
            <tr class="clickable ${isSel ? 'selected' : ''}" data-winpe-select-disk="${esc(d.diskNumber)}">
              <td class="cell-mono"><b>${esc(d.diskNumber)}</b></td>
              <td class="cell-wrap"><b>${esc(d.friendlyName || 'Unknown USB')}</b></td>
              <td class="cell-mono">${esc(d.sizeGb)} GB</td>
              <td><span class="badge info">${esc(d.busType || 'USB')}</span></td>
              <td class="cell-mono">${esc(d.partitionStyle || '-')}</td>
              <td class="cell-mono">${esc(d.operationalStatus || '-')}</td>
              <td>
                <div class="inline-actions">
                  <button class="retro-btn compact ${isSel ? 'primary' : ''}" data-winpe-select-disk="${esc(d.diskNumber)}">[ ${isSel ? 'SELECTED' : 'SELECT'} ]</button>
                  <button class="retro-btn danger compact" data-winpe-create-usb="${esc(d.diskNumber)}" ${blocked ? 'disabled' : ''}>[ CREATE BOOTABLE USB ]</button>
                </div>
              </td>
            </tr>`;
        }).join(''));

    return `
      <div class="retro-card winpe-card">
        <div class="retro-card-header">
          <h3>REMOVABLE USB DISKS (${disks.length})</h3>
          <div class="inline-actions">
            <span class="badge warning">ONLY NON-SYSTEM USB DISKS</span>
            <button class="retro-btn danger compact" data-winpe-action="create-usb-selected" ${(!selected || blocked) ? 'disabled' : ''}>[ CREATE BOOTABLE USB ]</button>
          </div>
        </div>
        <div class="retro-card-body table-wrap">
          <table class="retro-table winpe-usb-table">
            <thead>
              <tr>
                <th>Disk #</th>
                <th>Friendly Name</th>
                <th>Size GB</th>
                <th>BusType</th>
                <th>Partition Style</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
          ${selected ? `<div class="callout warning winpe-usb-warn" style="margin-top:10px;margin-bottom:0;"><span class="mono">Selected target: <b>Disk ${esc(selected.diskNumber)}</b> &mdash; <b>${esc(selected.friendlyName)}</b> (${esc(selected.sizeGb)} GB). Formatting will ERASE ALL DATA on this USB drive.</span></div>` : ''}
        </div>
      </div>`;
  }

  function renderManifestResult() {
    const res = local.manifestResult;
    if (!res) return '';
    const ok = Boolean(res.ok);
    const mismatches = Array.isArray(res.mismatches) ? res.mismatches : [];
    const missing = Array.isArray(res.missing) ? res.missing : [];

    return `
      <div class="retro-card winpe-manifest-box">
        <div class="retro-card-header">
          <h3>MEDIA MANIFEST VERIFICATION (SHA-256)</h3>
          <span class="badge ${ok ? 'success' : 'error'}">${ok ? 'VERIFIED' : 'FAILED'}</span>
        </div>
        <div class="retro-card-body">
          <div class="kv-grid" style="margin-bottom:10px;">
            <div><div class="kv-label">Status</div><div class="kv-value mono">${ok ? 'All hashes matched' : 'Verification failed'}</div></div>
            <div><div class="kv-label">Build Version</div><div class="kv-value mono">${esc(res.buildVersion || '-')}</div></div>
            <div><div class="kv-label">Architecture</div><div class="kv-value mono">${esc(res.architecture || '-')}</div></div>
            <div><div class="kv-label">Files Checked</div><div class="kv-value mono">${esc(res.checkedCount ?? 0)}</div></div>
          </div>
          ${res.error ? `<div class="callout error" style="margin-bottom:8px;"><span class="mono">${esc(res.error)}</span></div>` : ''}
          ${missing.length ? `<div class="mono" style="color:var(--warning);margin-bottom:8px;"><b>Missing (${missing.length}):</b><div class="pre-box">${esc(missing.join('\n'))}</div></div>` : ''}
          ${mismatches.length ? `
            <div class="table-wrap">
              <table class="retro-table">
                <thead><tr><th>File</th><th>Reason</th><th>Expected SHA-256</th><th>Actual SHA-256</th></tr></thead>
                <tbody>
                  ${mismatches.map((m) => `
                    <tr>
                      <td class="cell-mono">${esc(m.rel || '-')}</td>
                      <td><span class="badge error">${esc(m.reason || 'mismatch')}</span></td>
                      <td class="cell-mono cell-wrap">${esc(m.expectedSha256 || '-')}</td>
                      <td class="cell-mono cell-wrap">${esc(m.actualSha256 || '-')}</td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>` : ''}
        </div>
      </div>`;
  }

  function renderStructuredOutput(title, res) {
    if (!res) return '';
    const status = String(res.status || (res.ok ? 'ok' : 'info'));
    const bCls = statusBadgeClass(status);
    const data = (res.data && typeof res.data === 'object') ? res.data : {};
    const messages = Array.isArray(res.messages) ? res.messages.filter(Boolean) : [];
    const warnings = Array.isArray(res.warnings) ? res.warnings.filter(Boolean) : [];
    const changed = Array.isArray(res.changed) ? res.changed : [];
    const commands = Array.isArray(data.commands) ? data.commands : (data.command ? [data.command] : []);
    const guidance = Array.isArray(data.guidance) ? data.guidance : [];

    let specialHtml = '';

    if (Array.isArray(data.volumes) && data.volumes.length > 0) {
      specialHtml += `
        <div class="table-wrap" style="margin-top:10px;">
          <table class="retro-table">
            <thead>
              <tr><th>Volume</th><th>Label</th><th>FS</th><th>Type</th><th>Size / Free</th><th>Offline Windows</th><th>BitLocker</th></tr>
            </thead>
            <tbody>
              ${data.volumes.map((v) => {
                const bl = String(v.bitLockerStatus || 'Unknown');
                const blCls = bl === 'Locked' ? 'error' : (bl === 'Unlocked' ? 'warning' : (bl === 'Unencrypted' ? 'success' : 'info'));
                return `
                  <tr>
                    <td class="cell-mono"><b>${esc(v.volume)}</b></td>
                    <td>${esc(v.label || '-')}</td>
                    <td class="cell-mono">${esc(v.fileSystem || '-')}</td>
                    <td class="cell-mono">${esc(v.driveType || '-')}</td>
                    <td class="cell-mono">${esc(v.sizeGb)} GB / ${esc(v.freeGb)} GB free</td>
                    <td class="cell-mono">${v.hasOfflineWindows ? `YES (${esc(v.osVersion || 'Windows')})` : 'NO'}</td>
                    <td><span class="badge ${blCls}">${esc(bl)}</span></td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`;
    }

    if (Array.isArray(data.dumps)) {
      specialHtml += data.dumps.length > 0
        ? `<div class="table-wrap" style="margin-top:10px;">
            <table class="retro-table">
              <thead><tr><th>Kind</th><th>Name</th><th>Size</th><th>Modified (UTC)</th><th>Path</th></tr></thead>
              <tbody>
                ${data.dumps.map((dm) => `
                  <tr>
                    <td><span class="badge ${dm.kind === 'memory_dump' ? 'warning' : 'info'}">${esc(dm.kind || 'dump')}</span></td>
                    <td class="cell-mono"><b>${esc(dm.name || '-')}</b></td>
                    <td class="cell-mono">${esc(dm.sizeMb !== undefined ? `${dm.sizeMb} MB` : formatBytes(dm.bytes))}</td>
                    <td class="cell-mono">${esc(dm.lastWriteTime || '-')}</td>
                    <td class="cell-mono cell-wrap">${esc(dm.path || '-')}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>`
        : '<div class="empty-inline mono">No crash dump files found on target volume.</div>';
    }

    if (data.bcdOutput) {
      specialHtml += `<div style="margin-top:10px;"><div class="kv-label">READ-ONLY BCDEDIT /ENUM OUTPUT</div><div class="pre-box">${esc(data.bcdOutput)}</div></div>`;
    }

    if (data.fileCount !== undefined && (data.sourcePath || data.destPath)) {
      specialHtml += `
        <div class="kv-grid" style="margin-top:10px;">
          <div><div class="kv-label">Source</div><div class="kv-value mono">${esc(data.sourcePath || '-')}</div></div>
          <div><div class="kv-label">Destination</div><div class="kv-value mono">${esc(data.destPath || '-')}</div></div>
          <div><div class="kv-label">Files</div><div class="kv-value mono">${esc(data.copiedCount !== undefined ? `${data.copiedCount} / ${data.fileCount}` : data.fileCount)}</div></div>
          <div><div class="kv-label">Size</div><div class="kv-value mono">${esc(data.totalMb !== undefined ? `${data.totalMb} MB` : formatBytes(data.totalBytes))}</div></div>
          <div><div class="kv-label">Skipped Reparse</div><div class="kv-value mono">${esc(data.skippedReparse ?? 0)}</div></div>
          <div><div class="kv-label">Skipped / Failed</div><div class="kv-value mono">${esc(data.failedCount !== undefined ? data.failedCount : (data.skippedErrors ?? 0))}</div></div>
          <div><div class="kv-label">BitLocker Status</div><div class="kv-value mono">${esc(data.bitLockerStatus || 'Unknown')}</div></div>
          ${data.logPath ? `<div><div class="kv-label">Copy Log</div><div class="kv-value mono">${esc(data.logPath)}</div></div>` : ''}
        </div>`;
    } else if (data.infCount !== undefined) {
      specialHtml += `
        <div class="kv-grid" style="margin-top:10px;">
          <div><div class="kv-label">Target Volume</div><div class="kv-value mono">${esc(data.targetVolume || '-')}</div></div>
          <div><div class="kv-label">Output Dir</div><div class="kv-value mono">${esc(data.outputDir || '-')}</div></div>
          <div><div class="kv-label">Exported INF Count</div><div class="kv-value mono">${esc(data.infCount)}</div></div>
        </div>`;
    }

    const kvScalarEntries = Object.entries(data).filter(([_k, v]) =>
      (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') &&
      _k !== 'bcdOutput' && _k !== 'command'
    );

    return `
      <div class="retro-card winpe-output">
        <div class="retro-card-header">
          <h3>${esc(title)}</h3>
          <span class="badge ${bCls}">${esc(status.toUpperCase())}</span>
        </div>
        <div class="retro-card-body">
          <div class="mono" style="margin-bottom:8px;"><b>${esc(res.summary || '')}</b></div>
          ${commands.length ? `<div class="kv-label">COMMAND PREVIEW</div><div class="cmd-box mono">${esc(commands.join('\n'))}</div>` : ''}
          ${warnings.length ? `<div class="callout warning" style="margin-top:8px;"><div class="mono">${warnings.map((w) => esc(w)).join('<br/>')}</div></div>` : ''}
          ${messages.length ? `<div style="margin-top:8px;"><div class="kv-label">MESSAGES</div><div class="pre-box">${esc(messages.join('\n'))}</div></div>` : ''}
          ${guidance.length ? `<div style="margin-top:8px;"><div class="kv-label">GUIDANCE</div><div class="pre-box">${esc(guidance.map((g, i) => `${i + 1}. ${g}`).join('\n'))}</div></div>` : ''}
          ${specialHtml}
          ${changed.length ? `<div style="margin-top:10px;"><div class="kv-label">CHANGES (${changed.length})</div><div class="pre-box">${esc(changed.map((c) => `[${c.type || 'change'}] ${c.target || ''}: ${c.after || ''}`).join('\n'))}</div></div>` : ''}
          ${(!specialHtml && kvScalarEntries.length) ? `
            <div class="kv-grid" style="margin-top:10px;">
              ${kvScalarEntries.slice(0, 12).map(([k, v]) => `<div><div class="kv-label">${esc(k)}</div><div class="kv-value mono">${esc(v)}</div></div>`).join('')}
            </div>` : ''}
        </div>
      </div>`;
  }

  function renderBuilderTab() {
    const blocked = isIntegrityBlocked() || isBusy();
    return `
      <div class="inline-actions winpe-actions" style="margin-bottom:12px;">
        <button class="retro-btn primary" data-winpe-action="detect" ${isBusy() ? 'disabled' : ''}>[ DETECT ADK &amp; USB DRIVES ]</button>
      </div>
      ${renderProgressCard()}
      ${renderAdkCards()}
      ${renderUsbTable()}
      <div class="retro-card winpe-card">
        <div class="retro-card-header">
          <h3>WORKSPACE, STAGING &amp; ISO BUILD</h3>
          <span class="badge warning">VERIFY SHA-256 BEFORE USE</span>
        </div>
        <div class="retro-card-body">
          <div class="winpe-form-grid">
            <div class="form-field">
              <label for="winpe-workspace-dir">Workspace Directory</label>
              <input id="winpe-workspace-dir" type="text" placeholder="e.g. D:\\WinPE_amd64" value="${esc(local.builderForm.workspaceDir)}" />
            </div>
            <div class="form-field">
              <label for="winpe-iso-path">ISO Output Path (.iso)</label>
              <input id="winpe-iso-path" type="text" placeholder="e.g. D:\\WinPE_amd64\\ITToolkit_WinPE.iso" value="${esc(local.builderForm.isoPath)}" />
            </div>
            <div class="form-field">
              <label for="winpe-drivers-dir">Drivers Directory (Optional)</label>
              <input id="winpe-drivers-dir" type="text" placeholder="e.g. D:\\Drivers\\WinPE" value="${esc(local.builderForm.driversDir)}" />
            </div>
          </div>
          <div class="inline-actions winpe-actions" style="margin-top:12px;">
            <button class="retro-btn" data-winpe-action="stage-preview" ${isBusy() ? 'disabled' : ''}>[ PREVIEW STAGE ]</button>
            <button class="retro-btn primary" data-winpe-action="stage-apply" ${blocked ? 'disabled' : ''}>[ STAGE WORKSPACE ]</button>
            <button class="retro-btn" data-winpe-action="verify-manifest" ${isBusy() ? 'disabled' : ''}>[ VERIFY MEDIA MANIFEST ]</button>
            <button class="retro-btn" data-winpe-action="iso-preview" ${isBusy() ? 'disabled' : ''}>[ PREVIEW ISO BUILD ]</button>
            <button class="retro-btn danger" data-winpe-action="iso-build" ${blocked ? 'disabled' : ''}>[ BUILD ISO ]</button>
          </div>
          <div class="mono muted" style="margin-top:8px;">Note: copype.cmd requires a non-existent workspace folder for initial WinPE media creation. Stage toolkit files and verify the SHA-256 manifest before booting recovery media.</div>
        </div>
      </div>
      ${renderManifestResult()}
      ${renderStructuredOutput('BUILDER OUTPUT', local.builderOutput)}`;
  }

  function renderOfflineToolsTab() {
    const blocked = isIntegrityBlocked() || isBusy();
    const copyPreviewMatches = Boolean(
      local.lastCopyPreview &&
      local.lastCopyPreview.status === 'ok' &&
      local.lastCopyPreviewKey &&
      local.lastCopyPreviewKey === copyKeyForCurrentForm()
    );

    return `
      <div class="callout warning winpe-danger-note">
        <div class="mono"><b>SAFETY NOTICE:</b> BitLocker is never bypassed; valid recovery credentials are required before accessing encrypted or locked volumes.</div>
      </div>
      ${renderProgressCard()}
      <div class="retro-card winpe-card">
        <div class="retro-card-header">
          <h3>OFFLINE RECOVERY PARAMETERS</h3>
          <span class="badge info">READ-ONLY BY DEFAULT</span>
        </div>
        <div class="retro-card-body">
          <div class="winpe-form-grid">
            <div class="form-field">
              <label for="winpe-target-vol">Target Volume</label>
              <input id="winpe-target-vol" type="text" placeholder="C:" value="${esc(local.offlineForm.targetVolume)}" />
            </div>
            <div class="form-field">
              <label for="winpe-output-dir">Driver Export Output Dir</label>
              <input id="winpe-output-dir" type="text" placeholder="e.g. D:\\Backup\\OfflineDrivers" value="${esc(local.offlineForm.outputDir)}" />
            </div>
            <div class="form-field">
              <label for="winpe-source-path">SafeDataCopy Source Path</label>
              <input id="winpe-source-path" type="text" placeholder="e.g. C:\\Users\\Tech\\Documents" value="${esc(local.offlineForm.sourcePath)}" />
            </div>
            <div class="form-field">
              <label for="winpe-dest-path">SafeDataCopy Dest Path</label>
              <input id="winpe-dest-path" type="text" placeholder="e.g. D:\\Recovery\\UserDocs" value="${esc(local.offlineForm.destPath)}" />
            </div>
          </div>

          <div class="inline-actions winpe-actions" style="margin-top:12px;">
            <button class="retro-btn primary" data-winpe-offline="InspectDisksAndImages" data-winpe-mode="Preview" ${isBusy() ? 'disabled' : ''}>[ INSPECT DISKS &amp; IMAGES ]</button>
            <button class="retro-btn" data-winpe-offline="CrashDumpCheck" data-winpe-mode="Preview" ${isBusy() ? 'disabled' : ''}>[ CRASH DUMP CHECK ]</button>
            <button class="retro-btn" data-winpe-offline="BootRepairDiag" data-winpe-mode="Preview" ${isBusy() ? 'disabled' : ''}>[ BOOT REPAIR DIAG ]</button>
          </div>
          <div class="inline-actions winpe-actions" style="margin-top:8px;">
            <button class="retro-btn" data-winpe-offline="OfflineDriverExport" data-winpe-mode="Preview" ${isBusy() ? 'disabled' : ''}>[ PREVIEW DRIVER EXPORT ]</button>
            <button class="retro-btn primary" data-winpe-offline="OfflineDriverExport" data-winpe-mode="Apply" ${blocked ? 'disabled' : ''}>[ APPLY DRIVER EXPORT ]</button>
            <button class="retro-btn" data-winpe-offline="SafeDataCopy" data-winpe-mode="Preview" ${isBusy() ? 'disabled' : ''}>[ PREVIEW COPY ]</button>
            <button class="retro-btn danger" data-winpe-offline="SafeDataCopy" data-winpe-mode="Apply" ${(blocked || !copyPreviewMatches) ? 'disabled' : ''} title="${copyPreviewMatches ? 'Run confirmed safe file copy' : 'Run [ PREVIEW COPY ] for current paths first'}">[ APPLY COPY ]</button>
          </div>
          ${!copyPreviewMatches ? '<div class="mono muted" style="margin-top:8px;">Run [ PREVIEW COPY ] for the current Source and Dest paths to unlock [ APPLY COPY ].</div>' : '<div class="mono" style="margin-top:8px;color:var(--success);">Copy preview verified for current paths. You may now run confirmed [ APPLY COPY ].</div>'}
        </div>
      </div>
      ${renderStructuredOutput('OFFLINE TOOL OUTPUT', local.offlineOutput)}`;
  }

  function render() {
    if (!local.root) return;
    local.root.innerHTML = `
      <div class="winpe-root">
        ${renderHeader()}
        ${local.activeTab === 'builder' ? renderBuilderTab() : renderOfflineToolsTab()}
      </div>`;
  }

  async function handleDetect() {
    if (local.busyCount > 0) return;
    const winpe = getWinpeApi();
    if (!winpe || typeof winpe.detectEnvironment !== 'function') {
      toast('WinPE API is not available', 'error');
      return;
    }
    syncFormsFromDom();
    local.progress = { percent: 10, text: 'Detecting Windows ADK and USB disks...' };
    setBusy(1, 'DETECTING WINPE ENV');
    render();
    try {
      const res = await winpe.detectEnvironment();
      local.builderOutput = res;
      if (res && res.data) {
        local.env = res.data;
        const disks = Array.isArray(res.data.usbDisks) ? res.data.usbDisks : [];
        if (disks.length > 0 && !disks.some((d) => Number(d.diskNumber) === Number(local.selectedDiskNumber))) {
          local.selectedDiskNumber = Number(disks[0].diskNumber);
        } else if (disks.length === 0) {
          local.selectedDiskNumber = null;
        }
      }
      toast(res && res.summary ? res.summary : 'Detection complete', res && res.status === 'ok' ? 'success' : 'warning');
    } catch (err) {
      local.builderOutput = { status: 'error', summary: err.message || String(err), data: {}, messages: [] };
      toast(`Detect failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleStage(mode) {
    if (local.busyCount > 0) return;
    const winpe = getWinpeApi();
    if (!winpe || typeof winpe.stageWorkspace !== 'function') {
      toast('WinPE API is not available', 'error');
      return;
    }
    syncFormsFromDom();
    const workspaceDir = local.builderForm.workspaceDir.trim();
    const driversDir = local.builderForm.driversDir.trim();
    if (!workspaceDir) {
      toast('Enter a Workspace Directory first', 'warning');
      return;
    }
    if (mode === 'Apply') {
      if (isIntegrityBlocked()) {
        toast('Apply disabled due to integrity mismatch', 'error');
        return;
      }
      const ok = await confirmAction(
        'Stage WinPE Workspace',
        `Copy offline toolkit files and generate winpe_manifest.json (SHA-256) inside ${workspaceDir}.`,
        `winpe_builder.ps1 -Mode Apply -Operation StageWorkspace -WorkspaceDir "${workspaceDir}"`,
        'STAGE WORKSPACE',
        false
      );
      if (!ok) return;
    }

    if (local.busyCount > 0) return;
    local.progress = { percent: 10, text: `${mode} staging workspace...` };
    setBusy(1, mode === 'Apply' ? 'STAGING WINPE WORKSPACE' : 'PREVIEWING STAGE');
    render();
    try {
      const res = await winpe.stageWorkspace({ workspaceDir, driversDir, mode });
      local.builderOutput = res;
      toast(res && res.summary ? res.summary : 'Stage complete', res && res.status === 'ok' ? 'success' : 'warning');
    } catch (err) {
      local.builderOutput = { status: 'error', summary: err.message || String(err), data: {}, messages: [] };
      toast(`Stage failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleVerifyManifest() {
    if (local.busyCount > 0) return;
    const winpe = getWinpeApi();
    if (!winpe || typeof winpe.verifyMedia !== 'function') {
      toast('WinPE API is not available', 'error');
      return;
    }
    syncFormsFromDom();
    const workspaceDir = local.builderForm.workspaceDir.trim();
    if (!workspaceDir) {
      toast('Enter the Workspace Directory containing winpe_manifest.json', 'warning');
      return;
    }
    local.progress = { percent: 25, text: 'Verifying media manifest SHA-256...' };
    setBusy(1, 'VERIFYING MANIFEST SHA-256');
    render();
    try {
      const res = await winpe.verifyMedia(workspaceDir);
      local.manifestResult = res;
      toast(
        res && res.ok
          ? `Manifest verified (${res.checkedCount || 0} files)`
          : `Manifest verification failed${res && res.error ? `: ${res.error}` : ''}`,
        res && res.ok ? 'success' : 'error',
        4000
      );
    } catch (err) {
      local.manifestResult = { ok: false, error: err.message || String(err), checkedCount: 0, mismatches: [], missing: [] };
      toast(`Verification error: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleBuildIso(mode) {
    if (local.busyCount > 0) return;
    const winpe = getWinpeApi();
    if (!winpe || typeof winpe.buildIso !== 'function') {
      toast('WinPE API is not available', 'error');
      return;
    }
    syncFormsFromDom();
    const workspaceDir = local.builderForm.workspaceDir.trim();
    const isoPath = local.builderForm.isoPath.trim();
    if (!workspaceDir || !isoPath) {
      toast('Enter both Workspace Directory and ISO Output Path', 'warning');
      return;
    }
    if (!isoPath.toLowerCase().endsWith('.iso')) {
      toast('ISO Output Path must end with .iso', 'warning');
      return;
    }
    if (mode === 'Apply') {
      if (isIntegrityBlocked()) {
        toast('Build ISO disabled due to integrity mismatch', 'error');
        return;
      }
      const ok = await confirmAction(
        'Build Bootable WinPE ISO',
        `Generate a bootable WinPE ISO image at ${isoPath} from ${workspaceDir}. Requires Windows ADK & WinPE Add-on and Administrator privileges.`,
        `MakeWinPEMedia.cmd /ISO /F "${workspaceDir}" "${isoPath}"`,
        'BUILD ISO',
        true
      );
      if (!ok) return;
    }

    if (local.busyCount > 0) return;
    local.progress = { percent: 15, text: mode === 'Apply' ? 'Building WinPE ISO...' : 'Previewing ISO build...' };
    setBusy(1, mode === 'Apply' ? 'BUILDING WINPE ISO' : 'PREVIEWING ISO');
    render();
    try {
      const res = await winpe.buildIso({ workspaceDir, isoPath, mode });
      local.builderOutput = res;
      toast(res && res.summary ? res.summary : 'ISO operation finished', res && res.status === 'ok' ? 'success' : 'warning');
    } catch (err) {
      local.builderOutput = { status: 'error', summary: err.message || String(err), data: {}, messages: [] };
      toast(`ISO build failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleCreateUsb(diskNumber) {
    if (local.busyCount > 0) return;
    const winpe = getWinpeApi();
    if (!winpe || typeof winpe.createUsb !== 'function') {
      toast('WinPE API is not available', 'error');
      return;
    }
    if (isIntegrityBlocked()) {
      toast('USB creation disabled due to integrity mismatch', 'error');
      return;
    }
    syncFormsFromDom();
    const disks = (local.env && Array.isArray(local.env.usbDisks)) ? local.env.usbDisks : [];
    const targetDisk = disks.find((d) => Number(d.diskNumber) === Number(diskNumber));
    if (!targetDisk) {
      toast('Select a valid removable USB disk first', 'warning');
      return;
    }
    const workspaceDir = local.builderForm.workspaceDir.trim();
    if (!workspaceDir) {
      toast('Enter the WinPE Workspace Directory before creating a bootable USB', 'warning');
      return;
    }

    const expectedName = String(targetDisk.friendlyName || '').trim();
    if (!expectedName) {
      toast('Target USB disk has no Friendly Name; creation blocked for safety.', 'error');
      return;
    }

    const confirmation = await openFormModal({
      title: 'DESTRUCTIVE: CREATE BOOTABLE USB',
      html: `
        <div class="callout error" style="margin-bottom:12px;">
          <div class="mono"><b>ALL DATA WILL BE PERMANENTLY ERASED</b> on <b>Disk ${esc(targetDisk.diskNumber)}</b> (${esc(targetDisk.sizeGb)} GB, ${esc(targetDisk.busType)}, ${esc(targetDisk.partitionStyle)}).</div>
        </div>
        <div class="kv-grid" style="margin-bottom:10px;">
          <div><div class="kv-label">Target Friendly Name</div><div class="kv-value mono"><b>${esc(expectedName)}</b></div></div>
          <div><div class="kv-label">Workspace Dir</div><div class="kv-value mono">${esc(workspaceDir)}</div></div>
        </div>
        <div class="form-field">
          <label for="winpe-confirm-usb-name">Type the EXACT USB Friendly Name to unlock formatting</label>
          <input id="winpe-confirm-usb-name" type="text" autocomplete="off" placeholder="${esc(expectedName)}" />
        </div>
        <div id="winpe-confirm-usb-error" class="mono hidden" style="color:var(--error);margin-top:4px;"></div>`,
      okLabel: 'FORMAT & CREATE USB',
      cancelLabel: 'ABORT',
      onRender: (modalRoot) => {
        const okBtn = document.getElementById('form-modal-ok');
        const inputEl = modalRoot.querySelector('#winpe-confirm-usb-name');
        const errEl = modalRoot.querySelector('#winpe-confirm-usb-error');
        if (okBtn) okBtn.className = 'retro-btn danger';
        if (inputEl && errEl) {
          inputEl.oninput = () => {
            const matches = inputEl.value.trim() === expectedName;
            errEl.classList.toggle('hidden', matches || inputEl.value.trim() === '');
            if (!matches && inputEl.value.trim() !== '') {
              errEl.textContent = `Exact match required: "${expectedName}"`;
            }
          };
        }
      },
      onConfirm: (modalRoot) => {
        const inputEl = modalRoot.querySelector('#winpe-confirm-usb-name');
        const errEl = modalRoot.querySelector('#winpe-confirm-usb-error');
        const typed = inputEl ? inputEl.value.trim() : '';
        if (typed !== expectedName) {
          if (errEl) {
            errEl.textContent = `BLOCKED: You must type the exact Friendly Name "${expectedName}".`;
            errEl.classList.remove('hidden');
          }
          return false;
        }
        return { confirmDeviceName: typed };
      },
    });

    if (!confirmation || confirmation.confirmDeviceName !== expectedName) {
      return;
    }
    if (local.busyCount > 0) return;

    local.progress = { percent: 20, text: `Creating bootable USB on Disk ${targetDisk.diskNumber}...` };
    setBusy(1, 'CREATING BOOTABLE USB');
    render();
    try {
      const res = await winpe.createUsb({
        workspaceDir,
        diskNumber: Number(targetDisk.diskNumber),
        confirmDeviceName: confirmation.confirmDeviceName,
        targetFriendlyName: expectedName,
        mode: 'Apply',
      });
      local.builderOutput = res;
      toast(res && res.summary ? res.summary : 'USB operation completed', res && res.status === 'ok' ? 'success' : 'error', 4500);
    } catch (err) {
      local.builderOutput = { status: 'error', summary: err.message || String(err), data: {}, messages: [] };
      toast(`USB creation failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleOfflineOp(operation, mode) {
    if (local.busyCount > 0) return;
    const winpe = getWinpeApi();
    if (!winpe || typeof winpe.runOfflineTool !== 'function') {
      toast('WinPE API is not available', 'error');
      return;
    }
    syncFormsFromDom();
    const targetVolume = local.offlineForm.targetVolume.trim() || 'C:';
    const outputDir = local.offlineForm.outputDir.trim();
    const sourcePath = local.offlineForm.sourcePath.trim();
    const destPath = local.offlineForm.destPath.trim();

    if (operation === 'OfflineDriverExport' && !outputDir) {
      toast('Enter Driver Export Output Dir first', 'warning');
      return;
    }
    if (operation === 'SafeDataCopy' && (!sourcePath || !destPath)) {
      toast('Enter both Source Path and Dest Path for SafeDataCopy', 'warning');
      return;
    }

    if (operation === 'SafeDataCopy' && mode === 'Apply') {
      if (isIntegrityBlocked()) {
        toast('Apply disabled due to integrity mismatch', 'error');
        return;
      }
      const curKey = copyKeyForCurrentForm();
      if (!local.lastCopyPreview || local.lastCopyPreviewKey !== curKey || local.lastCopyPreview.status !== 'ok') {
        toast('Run [ PREVIEW COPY ] for the current paths before applying copy', 'warning');
        return;
      }
      const pd = local.lastCopyPreview.data || {};
      const ok = await confirmAction(
        'Confirm SafeDataCopy',
        `Copy ${pd.fileCount ?? '?'} file(s) (${pd.totalMb ?? '?'} MB) from "${sourcePath}" to "${destPath}". Reparse points are skipped; BitLocker is never bypassed.`,
        `winpe_offline_tools.ps1 -Mode Apply -Operation SafeDataCopy -SourcePath "${sourcePath}" -DestPath "${destPath}"`,
        'APPLY COPY',
        true
      );
      if (!ok) return;
    }

    if (operation === 'OfflineDriverExport' && mode === 'Apply') {
      if (isIntegrityBlocked()) {
        toast('Apply disabled due to integrity mismatch', 'error');
        return;
      }
      const ok = await confirmAction(
        'Confirm Offline Driver Export',
        `Export third-party drivers from offline Windows volume ${targetVolume} into ${outputDir}.`,
        `dism.exe /Image:"${targetVolume}\\" /Export-Driver /Destination:"${outputDir}"`,
        'EXPORT DRIVERS',
        false
      );
      if (!ok) return;
    }

    if (local.busyCount > 0) return;
    local.progress = { percent: 15, text: `Running ${operation} (${mode})...` };
    setBusy(1, `${operation.toUpperCase()}`);
    render();
    try {
      const req = { operation, mode, targetVolume };
      if (operation === 'OfflineDriverExport') req.outputDir = outputDir;
      if (operation === 'SafeDataCopy') {
        req.sourcePath = sourcePath;
        req.destPath = destPath;
      }
      const res = await winpe.runOfflineTool(req);
      local.offlineOutput = res;
      if (operation === 'SafeDataCopy' && mode === 'Preview') {
        local.lastCopyPreviewKey = copyKeyForCurrentForm();
        local.lastCopyPreview = res;
      }
      toast(res && res.summary ? res.summary : `${operation} complete`, res && res.status === 'ok' ? 'success' : 'warning');
    } catch (err) {
      local.offlineOutput = { status: 'error', summary: err.message || String(err), data: {}, messages: [] };
      if (operation === 'SafeDataCopy' && mode === 'Preview') {
        local.lastCopyPreview = null;
        local.lastCopyPreviewKey = '';
      }
      toast(`${operation} failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  function bindEvents() {
    if (!local.root) return;

    local.root.addEventListener('input', (ev) => {
      const t = ev.target;
      if (!t || !t.id) return;
      if (t.id === 'winpe-workspace-dir') local.builderForm.workspaceDir = t.value;
      else if (t.id === 'winpe-iso-path') local.builderForm.isoPath = t.value;
      else if (t.id === 'winpe-drivers-dir') local.builderForm.driversDir = t.value;
      else if (t.id === 'winpe-target-vol') local.offlineForm.targetVolume = t.value;
      else if (t.id === 'winpe-output-dir') local.offlineForm.outputDir = t.value;
      else if (t.id === 'winpe-source-path' || t.id === 'winpe-dest-path') {
        if (t.id === 'winpe-source-path') local.offlineForm.sourcePath = t.value;
        else local.offlineForm.destPath = t.value;
        const applyBtn = local.root.querySelector('[data-winpe-offline="SafeDataCopy"][data-winpe-mode="Apply"]');
        if (applyBtn) {
          const ok = Boolean(local.lastCopyPreview && local.lastCopyPreview.status === 'ok' && local.lastCopyPreviewKey === copyKeyForCurrentForm());
          applyBtn.disabled = !ok || isIntegrityBlocked() || isBusy();
        }
      }
    });

    local.root.addEventListener('click', (ev) => {
      const tabBtn = ev.target.closest('[data-winpe-tab]');
      if (tabBtn) {
        syncFormsFromDom();
        local.activeTab = tabBtn.dataset.winpeTab;
        render();
        return;
      }

      const openUrlEl = ev.target.closest('[data-winpe-open-url]');
      if (openUrlEl) {
        const url = safeHttpsUrl(openUrlEl.dataset.winpeOpenUrl);
        const api = getApi();
        if (url && api && api.system && typeof api.system.openExternal === 'function') {
          api.system.openExternal(url);
        }
        return;
      }

      const createUsbBtn = ev.target.closest('[data-winpe-create-usb]');
      if (createUsbBtn && !createUsbBtn.disabled) {
        ev.stopPropagation();
        const dn = Number.parseInt(createUsbBtn.dataset.winpeCreateUsb, 10);
        if (Number.isInteger(dn)) {
          local.selectedDiskNumber = dn;
          handleCreateUsb(dn);
        }
        return;
      }

      const selectDiskEl = ev.target.closest('[data-winpe-select-disk]');
      if (selectDiskEl) {
        syncFormsFromDom();
        const dn = Number.parseInt(selectDiskEl.dataset.winpeSelectDisk, 10);
        if (Number.isInteger(dn)) {
          local.selectedDiskNumber = dn;
          render();
        }
        return;
      }

      const actionBtn = ev.target.closest('[data-winpe-action]');
      if (actionBtn && !actionBtn.disabled) {
        const act = actionBtn.dataset.winpeAction;
        if (act === 'detect') handleDetect();
        else if (act === 'stage-preview') handleStage('Preview');
        else if (act === 'stage-apply') handleStage('Apply');
        else if (act === 'verify-manifest') handleVerifyManifest();
        else if (act === 'iso-preview') handleBuildIso('Preview');
        else if (act === 'iso-build') handleBuildIso('Apply');
        else if (act === 'create-usb-selected' && local.selectedDiskNumber !== null) {
          handleCreateUsb(local.selectedDiskNumber);
        }
        return;
      }

      const offlineBtn = ev.target.closest('[data-winpe-offline]');
      if (offlineBtn && !offlineBtn.disabled) {
        handleOfflineOp(offlineBtn.dataset.winpeOffline, offlineBtn.dataset.winpeMode || 'Preview');
      }
    });
  }

  function mount(ctx) {
    local.ctx = ctx || local.ctx;
    local.root = document.getElementById('screen-recovery');
    if (!local.root) return;
    if (!local.mounted) {
      bindEvents();
      local.mounted = true;
    }
    render();
  }

  function onShow(ctx) {
    local.ctx = ctx || local.ctx;
    if (!local.mounted) {
      mount(local.ctx);
      return;
    }
    render();
  }

  function onProgress(data) {
    if (!data) return;
    const src = String(data.source || '').toLowerCase();
    if (src && !src.includes('winpe')) return;
    local.progress = {
      percent: Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0))),
      text: String(data.text || ''),
    };
    patchProgressInPlace();
  }

  window.ITToolkitScreens = window.ITToolkitScreens || {};
  window.ITToolkitScreens.recovery = {
    mount,
    onShow,
    onProgress,
  };
})();
