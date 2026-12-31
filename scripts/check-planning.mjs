import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const planning = new URL('docs/planning/', root);
const read = (file) => fs.readFile(new URL(file, root), 'utf8');
const exists = (file) => fs.access(new URL(file, root)).then(() => true, () => false);
// The public repository leaves out the private execution record, gap register and planning archive.
// They are checked wherever they are present.
const privateOnly = ['docs/EXECUTION.md', 'docs/GAPS.md', 'docs/planning/archive/PACT-Platform-Upgrade-Plan-v0.2.md', 'docs/planning/archive/PACT-Platform-Upgrade-Plan-v0.2.html'];
const files = ['README.md', 'AGENTS.md', 'START-HERE.md', 'SECURITY.md', 'CONTRIBUTING.md', 'docs/README.md', 'docs/INSTANCE-SETUP.md', 'docs/OPERATIONS.md', 'docs/VERIFICATION.md', 'docs/architecture/platform.md'];
for (const file of privateOnly) if (await exists(file)) files.push(file);
for (const name of await fs.readdir(planning)) {
  if (/\.(md|html)$/.test(name)) files.push('docs/planning/' + name);
}
let checkedLinks = 0;
for (const file of files) {
  const text = await read(file);
  const ids = [...text.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  if (file.endsWith('.html')) assert.equal(ids.length, new Set(ids).size, `Duplicate HTML IDs in ${file}`);
  const links = [...text.matchAll(/href="([^"]+)"|\]\(([^)]+)\)/g)].map((match) => match[1] || match[2]);
  for (const link of links) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
    if (link.startsWith('#')) {
      if (file.endsWith('.html')) assert.ok(ids.includes(link.slice(1)), `Missing anchor ${link} in ${file}`);
      continue;
    }
    const target = new URL(link, new URL(file, root));
    target.hash = '';
    await fs.access(target).catch(() => { throw new Error(`Missing local link ${link} in ${file}`); });
    checkedLinks++;
  }
}
const manifest = await exists('docs/planning/import-manifest.json') ? JSON.parse(await read('docs/planning/import-manifest.json')) : { files: [] };
let matchingImports = 0;
for (const entry of manifest.files) {
  if (!(await exists('docs/planning/' + entry.file))) continue;
  const text = await fs.readFile(new URL(entry.file, planning), 'utf8');
  const hash = createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
  if (entry.file.startsWith('archive/')) {
    // An explicitly recorded editorial edition does not replace the import evidence.
    assert.match(entry.importedSha256, /^[a-f0-9]{64}$/, `Missing original import hash: ${entry.file}`);
    if (entry.editorialRevision) {
      assert.match(entry.editorialRevision.date, /^\d{4}-\d{2}-\d{2}$/, `Missing revision date: ${entry.file}`);
      assert.ok(entry.editorialRevision.reason?.trim(), `Missing revision reason: ${entry.file}`);
      assert.match(entry.editorialRevision.sha256, /^[a-f0-9]{64}$/, `Missing edition hash: ${entry.file}`);
    }
    assert.equal(hash, entry.editorialRevision?.sha256 ?? entry.importedSha256, `Historical archive changed without a recorded edition: ${entry.file}`);
  }
  if (hash === entry.importedSha256) matchingImports++;
  else console.log(`Import has evolved; review its recorded edition and git history: ${entry.file}`);
}
const existing = spawnSync(process.execPath, [fileURLToPath(new URL('scripts/check-docs.mjs', planning))], { cwd: fileURLToPath(root), stdio: 'inherit' });
assert.ifError(existing.error);
assert.equal(existing.status, 0, 'Product/FSD documentation checks failed');
console.log(`Planning checks passed: ${files.length} active/handoff documents, ${checkedLinks} local links, ${matchingImports}/${manifest.files.length} imports match baseline, archive editions verified against recorded hashes.`);
