const fs = require('node:fs');
const path = require('node:path');
const { cfg, projectPaths } = require('./lib.cjs');
const { readEdit, withEditLock, withNamedLock } = require('./project-edit.cjs');

function refused(message) {
  return Object.assign(new Error(message), { status: 403 });
}

// Walk from the configured data root, including ancestors of missing children.
function pinned(target) {
  const rel = path.relative(cfg.root, target);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw refused('Path outside the data folder.');
  let current = path.resolve(cfg.root);
  for (const component of rel.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const st = fs.lstatSync(current, { throwIfNoEntry: false });
    if (st?.isSymbolicLink() || (st && path.relative(current, fs.realpathSync.native(current)))) {
      throw refused('This storage path is redirected: ' + current);
    }
  }
  return current;
}

function checkProjectName(name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,80}$/i.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) {
    throw refused('Invalid project name.');
  }
}

function checkedInput(name) {
  pinned(cfg.input);
  if (name && (/[<>:"/\\|?*%\x00-\x1f]|[. ]$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i.test(name))) throw refused('Enter a plain download filename.');
}

function checkedProject(name) {
  checkProjectName(name);
  const p = projectPaths(name);
  for (const entry of [p.editPath, p.media, p.build, p.review, path.join(p.build, 'snapshots')]) pinned(entry);
  return p;
}

function cachePath(name) {
  checkProjectName(name);
  return pinned(path.join(cfg.remotion, 'public', 'projects', name));
}

function sourceReferences(project, source) {
  const sharedBy = [], unresolved = [];
  const original = fs.statSync(source, { bigint: true });
  for (const entry of fs.readdirSync(pinned(cfg.projects), { withFileTypes: true })) {
    if (entry.name.toLowerCase() === project.toLowerCase()) continue;
    if (entry.isSymbolicLink()) { unresolved.push(entry.name); continue; }
    if (!entry.isDirectory()) continue;
    try {
      const manifest = pinned(path.join(cfg.projects, entry.name, 'edit.json'));
      if (!fs.lstatSync(manifest, { throwIfNoEntry: false })) continue;
      const other = readEdit(manifest).edit.source;
      if (typeof other !== 'string' || !path.isAbsolute(other)) throw new Error('Missing source');
      const st = fs.statSync(other, { bigint: true, throwIfNoEntry: false });
      if (!st) continue;
      if (!st.isFile()) throw new Error('Invalid source');
      if ((st.ino && st.ino === original.ino && st.dev === original.dev) ||
          !path.relative(fs.realpathSync.native(source), fs.realpathSync.native(other))) sharedBy.push(entry.name);
    } catch { unresolved.push(entry.name); }
  }
  return { sharedBy, unresolved };
}

function canonicalSourceIdentity(source) {
  const resolved = path.resolve(source);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

async function withSourceLock(source, work) {
  return withNamedLock(
    'w1-source-',
    canonicalSourceIdentity(source),
    work,
    'This source video is in use by another project operation. Try again.'
  );
}

module.exports = { pinned, checkedInput, checkedProject, cachePath, sourceReferences, withSourceLock };

if (require.main === module) {
  (async () => {
    const [action, name, ...flags] = process.argv.slice(2);
    if (action === 'input') return checkedInput(name);
    const p = checkedProject(name);
    if (action === 'project') return;
    if (action !== 'clean') throw new Error('Unknown operation.');
    await withEditLock(p.editPath, async () => {
      const cache = cachePath(name);
      const output = flags.includes('output') ? pinned(path.join(cfg.output, name)) : null;
      if (flags.includes('source')) {
        const source = readEdit(p.editPath).edit.source;
        if (typeof source === 'string' && path.isAbsolute(source) &&
            !path.relative(path.dirname(source), cfg.input) && fs.existsSync(source)) {
          const file = pinned(source);
          await withSourceLock(file, () => {
            if (!fs.existsSync(file)) return;
            if (!fs.statSync(file).isFile()) throw refused('Expected a regular source video.');
            const { sharedBy, unresolved } = sourceReferences(name, file);
            if (sharedBy.length || unresolved.length) console.log('Kept source. Check references in: ' + [...sharedBy, ...unresolved].join(', '));
            else fs.unlinkSync(file);
          });
        }
      }
      for (const target of [output, cache, p.dir].filter(Boolean)) fs.rmSync(target, { recursive: true, force: true });
      console.log('Deleted project working files: ' + p.dir);
    });
  })().catch((err) => { console.error(err.message); process.exitCode = 1; });
}
