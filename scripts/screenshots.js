'use strict';
/**
 * Startet die App mit den Beispieldateien, klickt durch alle Ansichten und
 * speichert Screenshots (für Doku und Sichtprüfung).
 *   node scripts/screenshots.js <ausgabeordner>
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron: electron } = require('playwright');

(async () => {
  const out = path.resolve(process.argv[2] || 'screenshots');
  fs.mkdirSync(out, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-'));
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'beispiele'))) {
    if (!f.includes('_geprüft')) fs.copyFileSync(path.join(__dirname, '..', 'beispiele', f), path.join(work, f));
  }
  const env = { ...process.env, NODE_OPTIONS: '' };
  const app = await electron.launch({
    args: [path.join(__dirname, '..'), '--no-sandbox', `--user-data-dir=${path.join(work, '.userdata')}`],
    env,
    executablePath: require('electron'),
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForSelector('.nav-item');
  const shot = (name) => page.screenshot({ path: path.join(out, name + '.png') });

  await page.evaluate((dir) => openFolder(dir), work);
  await page.waitForSelector('[data-action="run"]');
  await shot('01-projekt');
  await page.click('[data-action="run"]');
  await page.waitForSelector('.pos-row');
  await page.click('.pos-row:nth-of-type(2)');
  await shot('02-vergleich');
  // Position bearbeiten
  await page.fill('.editor [data-field="kurztext"]', 'Rückkühler liefern, montieren und anschließen');
  await page.click('[data-action="save-pos"]');
  await page.waitForTimeout(800);
  await shot('03-bearbeitet');
  // fehlende Position anzeigen
  await page.click('[data-filter-chip="fehlt"]');
  await page.waitForTimeout(200);
  await shot('04-fehlt');
  await page.click('[data-view="rechtschreibung"]');
  await shot('05-rechtschreibung');
  await page.click('[data-view="plausibilitaet"]');
  await shot('06-plausibilitaet');
  await page.click('[data-view="einstellungen"]');
  await shot('07-einstellungen');
  await app.close();
  console.log('Screenshots in', out);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
