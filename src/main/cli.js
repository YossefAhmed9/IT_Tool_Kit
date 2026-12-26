const VALID_MODES = new Set(['Preview', 'Apply', 'Undo']);

function parseCliArgs(argv = [], isPackaged = false) {
  // Packaged: [exePath, ...flags]
  // Dev: [electronExe, appEntry, ...flags]
  const startIdx = isPackaged ? 1 : 2;
  const tokens = argv.slice(startIdx);

  const recognized = ['--list', '--run', '--report', '--mode', '--param', '--json', '--silent', '--lab', '--room', '--technician'];
  const hasCliCommand = tokens.some((t) => t === '--list' || t === '--run' || t === '--report');
  if (!hasCliCommand) {
    return { isCli: false, command: null, error: null };
  }

  const parsed = {
    isCli: true,
    command: null,
    actionId: '',
    mode: 'Apply',
    params: {},
    json: false,
    silent: false,
    reportOpts: {},
    error: null,
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--list') {
      if (parsed.command && parsed.command !== 'list') {
        parsed.error = 'Conflicting CLI commands';
        return parsed;
      }
      parsed.command = 'list';
    } else if (t === '--report') {
      if (parsed.command && parsed.command !== 'report') {
        parsed.error = 'Conflicting CLI commands';
        return parsed;
      }
      parsed.command = 'report';
    } else if (t === '--run') {
      if (parsed.command && parsed.command !== 'run') {
        parsed.error = 'Conflicting CLI commands';
        return parsed;
      }
      parsed.command = 'run';
      const next = tokens[++i];
      if (!next || next.startsWith('--')) {
        parsed.error = 'Missing actionId after --run';
        return parsed;
      }
      parsed.actionId = next;
    } else if (t === '--mode') {
      const next = tokens[++i];
      if (!next || !VALID_MODES.has(next)) {
        parsed.error = `Invalid --mode "${next || ''}". Expected Preview, Apply, or Undo.`;
        return parsed;
      }
      parsed.mode = next;
    } else if (t === '--param') {
      const next = tokens[++i];
      if (!next || !next.includes('=')) {
        parsed.error = `Invalid --param "${next || ''}". Expected key=value.`;
        return parsed;
      }
      const eq = next.indexOf('=');
      const k = next.slice(0, eq).trim();
      const v = next.slice(eq + 1);
      if (!k) {
        parsed.error = 'Empty parameter key in --param';
        return parsed;
      }
      parsed.params[k] = v;
    } else if (t === '--json') {
      parsed.json = true;
    } else if (t === '--silent') {
      parsed.silent = true;
    } else if (t === '--lab') {
      parsed.reportOpts.lab = tokens[++i] || '';
    } else if (t === '--room') {
      parsed.reportOpts.room = tokens[++i] || '';
    } else if (t === '--technician') {
      parsed.reportOpts.technician = tokens[++i] || '';
    } else if (t.startsWith('--') && !recognized.includes(t)) {
      // Ignore Electron/Chromium flags like --disable-gpu or --user-data-dir=...
      if (t.includes('=') || t.startsWith('--disable-') || t.startsWith('--enable-') || t.startsWith('--no-sandbox') || t.startsWith('--headless')) {
        continue;
      }
      parsed.error = `Unknown CLI flag: ${t}`;
      return parsed;
    }
  }

  return parsed;
}

function mapResultToExitCode(res) {
  if (!res || typeof res !== 'object') return 1;
  if (res.data && res.data.badArgs) return 3;
  if (res.status === 'ok' || res.status === 'warn') return 0;
  if (res.status === 'needs_admin') return 2;
  return 1;
}

function writeOut(obj, jsonMode = true, silent = false) {
  if (silent) return;
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  } else if (obj && typeof obj === 'object') {
    if (obj.summary) process.stdout.write(`[${String(obj.status || 'info').toUpperCase()}] ${obj.summary}\n`);
    else process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
  }
}

async function runCli(engine, parsed, { renderPdfFn = null } = {}) {
  if (parsed.error) {
    writeOut({ id: 'cli', status: 'error', summary: parsed.error, data: { badArgs: true }, messages: [parsed.error] }, true, parsed.silent);
    return 3;
  }

  if (parsed.command === 'list') {
    const manifest = engine.loadActions();
    writeOut(manifest, true, parsed.silent);
    return manifest.errors && Object.keys(manifest.errors).length > 0 ? 1 : 0;
  }

  if (parsed.command === 'run') {
    const manifest = engine.loadActions();
    const action = manifest.actions.find((a) => a.id === parsed.actionId);
    if (!action) {
      writeOut({ id: parsed.actionId, status: 'error', summary: `Unknown action: ${parsed.actionId}`, data: { badArgs: true }, messages: ['Run --list to view available actions.'] }, true, parsed.silent);
      return 3;
    }
    const res = await engine.runAction(parsed.actionId, parsed.mode, parsed.params);
    writeOut(res, parsed.json || true, parsed.silent);
    return mapResultToExitCode(res);
  }

  if (parsed.command === 'report') {
    const idRes = await engine.runScript('sys_identity.ps1', [], 30000, null, { silent: true });
    if (idRes.status === 'ok') engine.lastIdentity = idRes.data || {};
    await engine.runDiagnosticsAll();
    const paths = await engine.generateReport({ ...(parsed.reportOpts || {}), renderPdfFn });
    writeOut({ id: 'report', status: 'ok', summary: 'Report generated', data: paths, messages: [] }, true, parsed.silent);
    return 0;
  }

  writeOut({ id: 'cli', status: 'error', summary: 'No CLI command specified', data: { badArgs: true }, messages: [] }, true, parsed.silent);
  return 3;
}

module.exports = {
  parseCliArgs,
  mapResultToExitCode,
  runCli,
};
