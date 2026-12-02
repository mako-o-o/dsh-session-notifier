// Validate screenshots.json against the awesome-dsh-plugin registry rules.
// Run: node _validate-screenshots.mjs <plugin dir>
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] ?? '.';
const file = path.join(dir, 'screenshots.json');

if (!fs.existsSync(file)) {
  console.log('screenshots.json absent — market falls back to README extraction');
  process.exit(0);
}

const raw = fs.readFileSync(file, 'utf8');
let parsed;
try {
  parsed = JSON.parse(raw);
} catch (error) {
  console.log('FAIL: JSON invalid —', error.message);
  process.exit(1);
}

const list = Array.isArray(parsed) ? parsed : (parsed.screenshots ?? []);
const raster = /\.(png|jpe?g|webp)$/i;
const failures = [];

if (!Array.isArray(list)) failures.push('screenshots is not an array');
if (list.length < 1 || list.length > 8) failures.push(`count ${list.length} outside 1..8`);
if (list.length !== new Set(list).size) failures.push('duplicate paths');

for (const entry of list) {
  const why = [];
  if (typeof entry !== 'string' || entry.length === 0) why.push('not a non-empty string');
  else {
    if (/^https?:/i.test(entry)) {
      // Absolute URLs are allowed only on GitHub hosting.
      if (!/(raw\.githubusercontent\.com|user-images\.githubusercontent\.com|camo\.githubusercontent\.com|github\.com)/i.test(entry)) {
        why.push('absolute URL on a third-party host');
      }
      if (!entry.startsWith('https://')) why.push('absolute URL is not https');
    } else {
      if (entry.startsWith('/')) why.push('leading slash');
      if (entry.includes('..')) why.push('parent traversal');
    }
    if (!raster.test(entry)) why.push('not a raster image (png/jpg/jpeg/webp)');
  }
  if (why.length) failures.push(`${entry}: ${why.join('; ')}`);
}

console.log('screenshots.json entries:', list.length);
for (const entry of list) {
  const exists = typeof entry === 'string' && !/^https?:/i.test(entry) && fs.existsSync(path.join(dir, entry));
  console.log(' ', exists ? 'present ' : 'MISSING ', entry);
}

if (failures.length) {
  console.log('\nFAIL');
  for (const failure of failures) console.log(' -', failure);
  process.exit(1);
}

const missing = list.filter((entry) => !/^https?:/i.test(entry) && !fs.existsSync(path.join(dir, entry)));
console.log('\nRULE CHECKS PASSED');
console.log(missing.length
  ? `WARNING: ${missing.length} declared image(s) still missing — the market will 404 until they land`
  : 'all declared images present');
