'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { chromium } = require('playwright-core');
const JSZip = require('../ASSETS/vendor/jszip.min.js');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const title = 'Consolidated Ratings';
const vendor = {};
vm.runInNewContext(fs.readFileSync(path.join(root, 'ASSETS/vendor/xlsx.min.js'), 'utf8'), vendor);
const { XLSX } = vendor;

function fixture(count, { unmerged = false, tallerRows = false } = {}) {
  const book = XLSX.utils.book_new();
  const grades = [['Grade']];
  const table = [
    ['CST-R FORM 4-A'], [], ['Synthetic School'], [], [],
    ['REPORT ON CONSOLIDATED RATINGS'], ['SY 2026-2027'], ['FIRST SEMESTER'], ['GRADE 11'],
    ['Names', 'Quarter', 'Subject 1', 'Subject 2', 'Subject 3', 'Subject 4', 'Subject 5',
      'Subject 6', 'Subject 7', 'Subject 8', 'Subject 9', 'Total', 'Periodic Grade']
  ];
  const heights = Array.from({ length: 10 }, () => ({ hpt: 15 }));
  const merges = [2, 5, 6, 7, 8].map(r => ({ s: { r, c: 0 }, e: { r, c: 12 } }));
  for (let i = 0; i < count; i++) {
    const row = table.length + 1;
    grades.push([{ t: 'n', v: 86, f: '80+6' }], [90]);
    for (let quarter = 0; quarter < 3; quarter++) {
      const value = [86, 90, 88][quarter];
      table.push([quarter === 0 || unmerged ? `Synthetic learner ${i + 1}` : null, [1, 2, 'F'][quarter],
        ...Array.from({ length: 9 }, (_, subject) => {
          const col = String.fromCharCode(67 + subject);
          const formula = quarter === 2 ? `(${col}${row}+${col}${row + 1})/2` : `'Subject grades'!A${2 * i + quarter + 2}`;
          return { t: 'n', v: value, f: formula };
        }),
        { t: 'n', v: value * 9, f: `SUM(C${row + quarter}:K${row + quarter})` },
        { t: 'n', v: value, f: `L${row + quarter}/9` }]);
      heights.push({ hpt: tallerRows && i % 5 === 0 ? 22 : 15 });
    }
    if (!unmerged) merges.push({ s: { r: row - 1, c: 0 }, e: { r: row + 1, c: 0 } });
  }
  table.push([], ['SUBMITTED TO / CHECKED BY:'], [], ['Synthetic Principal'], ['School Principal']);
  const sheet = XLSX.utils.aoa_to_sheet(table);
  sheet['!merges'] = merges;
  sheet['!rows'] = heights;
  // A note outside the official table survives export and stays out of the print area.
  sheet.Z300 = { t: 's', v: 'Internal note' };
  sheet['!ref'] = 'A1:Z300';
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(grades), 'Subject grades');
  XLSX.utils.book_append_sheet(book, sheet, title);
  return Buffer.from(XLSX.write(book, { type: 'buffer', bookType: 'xlsx', bookSST: true }));
}

async function assertWorkbook(input, output) {
  const before = await JSZip.loadAsync(input);
  const after = await JSZip.loadAsync(output);
  const files = Object.keys(before.files).filter(name => !before.files[name].dir);
  for (const name of files) {
    if (['xl/workbook.xml', 'xl/worksheets/sheet2.xml'].includes(name)) continue;
    assert.deepEqual(await after.file(name).async('nodebuffer'), await before.file(name).async('nodebuffer'), name);
  }
  const worksheet = await after.file('xl/worksheets/sheet2.xml').async('string');
  const workbook = await after.file('xl/workbook.xml').async('string');
  assert.match(worksheet, /paperSize="14" orientation="portrait"/);
  assert.match(worksheet, /horizontalCentered="1" verticalCentered="1"/);
  assert.match(worksheet, /left="0.4" right="0.4" top="0.4" bottom="0.4"/);
  assert.match(workbook, /Print_Area" localSheetId="1">'Consolidated Ratings'!\$A\$1:\$M\$\d+/);
  assert.match(workbook, /Print_Titles" localSheetId="1">'Consolidated Ratings'!\$8:\$10/);
  const original = XLSX.read(input, { type: 'buffer' });
  const result = XLSX.read(output, { type: 'buffer' });
  for (const sheet of original.SheetNames) {
    for (const address of Object.keys(original.Sheets[sheet]).filter(key => !key.startsWith('!'))) {
      const { t, v, f } = original.Sheets[sheet][address];
      const actual = result.Sheets[sheet][address];
      assert.deepEqual([actual.t, actual.v, actual.f], [t, v, f], sheet + '!' + address);
    }
  }
  return [...worksheet.matchAll(/<brk id="(\d+)"/g)].map(match => Number(match[1]));
}

const serve = http.createServer((req, res) => {
  const name = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
  if (!name.startsWith(root + path.sep) || !fs.existsSync(name) || !fs.statSync(name).isFile()) return res.writeHead(404).end();
  if (name.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript');
  if (name.endsWith('.html')) res.setHeader('Content-Type', 'text/html');
  if (name.endsWith('.css')) res.setHeader('Content-Type', 'text/css');
  fs.createReadStream(name).pipe(res);
});

(async () => {
  execFileSync(process.execPath, [path.join(__dirname, 'create-mobile-preview.cjs')]);
  await new Promise(resolve => serve.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${serve.address().port}`;
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route =>
      route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    await page.goto(origin + '/test-preview/index.html');
    await page.getByRole('button', { name: 'Print consolidated ratings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Print consolidated ratings' });
    const picker = dialog.getByLabel('Registrar’s Excel workbook');
    const download = dialog.getByRole('button', { name: 'Download print-ready Excel' });
    const choose = buffer => picker.setInputFiles({ name: 'synthetic.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
    await choose(Buffer.from('not an Excel workbook'));
    await download.click();
    await dialog.getByText(/Choose an unlocked Excel/).waitFor();
    for (const [count, format] of [[2], [21], [22], [34], [46, { unmerged: true, tallerRows: true }], [67]]) {
      const input = fixture(count, format);
      await choose(input);
      const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
      assert.equal(file.suggestedFilename(), 'synthetic - print-ready.xlsx');
      const breaks = await assertWorkbook(input, fs.readFileSync(await file.path()));
      if (count === 2) assert.deepEqual(breaks, []);
      for (const boundary of breaks) assert.equal((boundary - 10) % 3, 0, 'learner block stays on one page');
      const endpoints = [10, ...breaks, 10 + count * 3];
      const counts = endpoints.slice(1).map((end, index) => (end - endpoints[index]) / 3);
      assert.ok(counts.every(value => value > 1), 'no single learner pages: ' + counts.join(', '));
      assert.ok(Math.max(...counts) - Math.min(...counts) <= 2, 'evenly distributed roster: ' + counts.join(', '));
    }
    console.log('PASS Folio download, formula preservation, and balanced pages across merged and unmerged rosters');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => serve.close());
