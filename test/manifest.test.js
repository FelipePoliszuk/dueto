const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

test('existen todos los archivos que nombran el manifest y el popup', () => {
  const popup = manifest.action.default_popup;
  const html = fs.readFileSync(path.join(root, popup), 'utf8');
  const fromPopup = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map((m) => path.join(path.dirname(popup), m[1]));
  const files = [
    popup,
    manifest.background.service_worker,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts.flatMap((c) => c.js),
    ...fromPopup,
  ];
  for (const file of files) assert.ok(fs.existsSync(path.join(root, file)), file);
});

test('el hook y el content script corren en los mismos sitios', () => {
  const [hook, content] = manifest.content_scripts;
  assert.equal(hook.world, 'MAIN');
  assert.deepEqual(hook.matches, content.matches);
});
