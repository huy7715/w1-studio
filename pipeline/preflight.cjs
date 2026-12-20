const fs = require('node:fs');
const path = require('node:path');

const REQUIRED_CONFIG_STRINGS = ['root', 'ffmpeg', 'ffprobe', 'python'];
const OPTIONAL_CONFIG_STRINGS = ['filmcraft', 'photocraft', 'effectcraft', 'remotion', 'omnivoicePython', 'rembg', 'u2netHome', 'hfCache'];

function validateStudioConfig(config) {
  const errors = [];
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { valid: false, errors: ['studio.config.json must be a JSON object'] };
  }
  for (const key of REQUIRED_CONFIG_STRINGS) {
    if (typeof config[key] !== 'string' || !config[key].trim()) {
      errors.push(`Missing or invalid required string config "${key}"`);
    }
  }
  for (const key of OPTIONAL_CONFIG_STRINGS) {
    if (config[key] !== undefined && (typeof config[key] !== 'string' || !config[key].trim())) {
      errors.push(`Optional config "${key}" must be a non-empty string when set`);
    }
  }
  if (config.postProcess !== undefined) {
    if (!config.postProcess || typeof config.postProcess !== 'object' || Array.isArray(config.postProcess)) {
      errors.push('Config "postProcess" must be an object');
    } else if (config.postProcess.effectcraft !== undefined) {
      const ec = config.postProcess.effectcraft;
      if (!ec || typeof ec !== 'object' || Array.isArray(ec)) {
        errors.push('Config "postProcess.effectcraft" must be an object');
      } else if (ec.bitrateKbps !== undefined && (!Number.isFinite(ec.bitrateKbps) || ec.bitrateKbps <= 0)) {
        errors.push('Config "postProcess.effectcraft.bitrateKbps" must be a positive number');
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

function pathExists(target, directory = false) {
  if (!target || typeof target !== 'string') return false;
  try {
    fs.accessSync(target, fs.constants.R_OK);
    const stat = fs.statSync(target);
    return directory ? stat.isDirectory() : stat.isFile();
  } catch {
    return false;
  }
}

function checkDiskSpace(dirPath, minFreeBytes = 2 * 1024 * 1024 * 1024) {
  try {
    if (typeof fs.statfsSync !== 'function' || !pathExists(dirPath, true)) {
      return { ok: true, freeBytes: null, minFreeBytes, skipped: true };
    }
    const stat = fs.statfsSync(dirPath);
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    return {
      ok: Number.isFinite(freeBytes) ? freeBytes >= minFreeBytes : true,
      freeBytes: Number.isFinite(freeBytes) ? freeBytes : null,
      minFreeBytes,
    };
  } catch {
    return { ok: true, freeBytes: null, minFreeBytes, skipped: true };
  }
}

function runPreflight(config = require('../studio.config.json'), opts = {}) {
  const schema = validateStudioConfig(config);
  const remotionCli = !opts.skipRemotionCli && pathExists(config?.remotion, true)
    ? path.join(config.remotion, 'node_modules', '@remotion', 'cli', 'remotion-cli.js')
    : null;
  const root = typeof config?.root === 'string' && config.root.trim() ? config.root : null;

  const required = {
    configSchema: schema.valid,
    root: pathExists(root, true),
    ffmpeg: pathExists(config?.ffmpeg),
    ffprobe: pathExists(config?.ffprobe),
    python: pathExists(config?.python),
  };

  const disk = checkDiskSpace(config?.root, opts.minFreeBytes);
  required.diskSpace = disk.ok;

  const optional = {
    filmcraft: pathExists(config?.filmcraft),
    photocraft: pathExists(config?.photocraft),
    effectcraft: pathExists(config?.effectcraft),
    remotionCli: opts.skipRemotionCli ? null : pathExists(remotionCli),
    omnivoicePython: pathExists(config?.omnivoicePython),
    inputDir: pathExists(root && path.join(root, 'input'), true),
    outputDir: pathExists(root && path.join(root, 'output'), true),
  };

  const ready = Object.values(required).every(Boolean);
  return {
    app: 'w1-studio',
    ok: ready,
    ready,
    checks: { required, optional, disk },
    errors: schema.errors,
  };
}

if (require.main === module) {
  const result = runPreflight(undefined, { skipRemotionCli: process.env.W1_SKIP_REMOTION_CLI_CHECK === '1' });
  const asJson = process.argv.includes('--json');
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`W1 Studio Preflight: ${result.ready ? 'READY' : 'NOT READY'}`);
    for (const [k, v] of Object.entries(result.checks.required)) {
      console.log(`  [required] ${k}: ${v ? 'OK' : 'MISSING/FAIL'}`);
    }
    for (const [k, v] of Object.entries(result.checks.optional)) {
      console.log('  [optional] ' + k + ': ' + (v === null ? 'skipped' : v ? 'OK' : 'unavailable'));
    }
    if (result.checks.disk.freeBytes != null) {
      const gb = (result.checks.disk.freeBytes / (1024 ** 3)).toFixed(1);
      console.log(`  [disk] free: ${gb} GB`);
    }
    for (const err of result.errors) console.error('  ERROR:', err);
  }
  process.exit(result.ready ? 0 : 1);
}

module.exports = { validateStudioConfig, checkDiskSpace, runPreflight };
