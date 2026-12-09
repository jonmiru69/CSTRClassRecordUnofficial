/* Edit print settings directly so the registrar's workbook retains its
   subject tabs, formula cells, cached values, and other Excel features. */
(function (root) {
  'use strict';
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const officeRels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const margin = 0.4;
  const workbookPath = 'xl/workbook.xml';
  const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const children = (node, name) => [...node.children].filter(child => child.namespaceURI === ns && child.localName === name);
  const first = (node, name) => children(node, name)[0];
  const normalize = value => value.trim().replace(/\s+/g, ' ').toUpperCase();
  const columnNumber = name => [...name].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0);

  function element(doc, name, attributes = {}) {
    const node = doc.createElementNS(ns, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  }

  async function readXml(zip, path) {
    const file = zip.file(path);
    if (!file) throw new Error('This Excel workbook is missing a required worksheet file.');
    const doc = new DOMParser().parseFromString(await file.async('string'), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('This Excel workbook contains invalid worksheet data.');
    return doc;
  }

  function saveXml(zip, path, doc) {
    zip.file(path, new XMLSerializer().serializeToString(doc));
  }

  function partPath(target) {
    const part = new URL(target, 'https://workbook.invalid/xl/workbook.xml');
    if (part.origin !== 'https://workbook.invalid' || !part.pathname.startsWith('/xl/')) {
      throw new Error('The consolidated worksheet must be stored inside this workbook.');
    }
    return decodeURIComponent(part.pathname.slice(1));
  }

  function sheetCellText(cell, sharedStrings) {
    const value = first(cell, 'v')?.textContent ?? '';
    if (cell.getAttribute('t') === 's') return sharedStrings[Number(value)] ?? '';
    if (cell.getAttribute('t') === 'inlineStr') return first(cell, 'is')?.textContent ?? '';
    return value;
  }

  function getLayout(sheet, sharedStrings) {
    const data = first(sheet, 'sheetData');
    if (!data) throw new Error('The consolidated worksheet has no grade table.');
    const rows = new Map(children(data, 'row').map(row => [Number(row.getAttribute('r')), row]));
    const text = cell => sheetCellText(cell, sharedStrings);
    let header;
    for (const [number, row] of rows) {
      if (number > 40) break;
      const cells = children(row, 'c');
      const labels = new Map(cells.map(cell => [cell.getAttribute('r').replace(/\d+$/, ''), normalize(text(cell))]));
      const total = [...labels].find(([, value]) => value === 'TOTAL')?.[0];
      const last = [...labels].find(([, value]) => value === 'PERIODIC GRADE')?.[0];
      if (/^(NAMES?|LEARNER(?:'S)? NAMES?)$/.test(labels.get('A') || '') &&
          /^(QUARTER|PERIOD)$/.test(labels.get('B') || '') &&
          total && last && columnNumber(last) === columnNumber(total) + 1) {
        const subjects = [...labels].filter(([column]) => {
          const index = columnNumber(column);
          return index > 2 && index < columnNumber(total);
        });
        header = { number, row, last, columns: columnNumber(last), subjects: new Map(subjects.map(([column, label]) =>
          [columnNumber(column), label])) };
        break;
      }
    }
    if (!header || header.columns < 5 || header.columns > 16) {
      throw new Error('The consolidated worksheet needs Names, Quarter or Period, subject columns, Total, and Periodic Grade.');
    }
    let end = header.number;
    for (const [number, row] of rows) {
      if (number <= header.number) continue;
      if (children(row, 'c').some(cell =>
        columnNumber(cell.getAttribute('r').replace(/\d+$/, '')) <= header.columns &&
        (first(cell, 'f') || text(cell).trim()))) end = number;
    }
    const merges = first(sheet, 'mergeCells');
    const blocks = (merges ? children(merges, 'mergeCell') : []).map(node =>
      /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(node.getAttribute('ref'))
    ).filter(match => match && Number(match[2]) > header.number && Number(match[2]) <= end &&
      Number(match[4]) > Number(match[2]) && columnNumber(match[1]) <= header.columns
    ).map(([, col, start, lastCol, finish]) => ({ col, lastCol, start: Number(start), end: Number(finish) }));
    if (end === header.number) throw new Error('The consolidated worksheet has no rows to print.');
    end = Math.max(end, ...blocks.map(block => block.end));
    return { header, titleStart: Math.max(1, header.number - 2), rows, data, blocks, end, text };
  }

  function setColumns(doc, sheet, data, widths) {
    let cols = first(sheet, 'cols');
    if (!cols) {
      cols = element(doc, 'cols');
      sheet.insertBefore(cols, data);
    }
    const originals = children(cols, 'col');
    const outside = [];
    for (const item of originals) {
      const max = Number(item.getAttribute('max'));
      if (max <= widths.length) continue;
      const col = item.cloneNode(false);
      col.setAttribute('min', Math.max(widths.length + 1, Number(item.getAttribute('min'))));
      outside.push(col);
    }
    const updated = widths.map((width, index) => {
      const number = index + 1;
      const original = originals.find(col => Number(col.getAttribute('min')) <= number && Number(col.getAttribute('max')) >= number);
      const col = original ? original.cloneNode(false) : element(doc, 'col');
      for (const [key, value] of Object.entries({ min: number, max: number, width, customWidth: 1 })) col.setAttribute(key, value);
      col.removeAttribute('bestFit');
      return col;
    });
    cols.replaceChildren(...updated, ...outside);
  }

  function applyPrintLayout(doc, layout) {
    const sheet = doc.documentElement;
    const { header, titleStart, rows, data, blocks, end, text } = layout;
    const subjectWidths = Array.from({ length: header.columns - 4 }, (_, index) => {
      const label = header.subjects.get(index + 3) || '';
      const longest = Math.max(...label.split(/\s+/).map(word => [...word].length));
      return Math.max(6.25, Math.min(11, longest + (label.includes('&') ? 3.5 : 1.4)));
    });
    const widths = [23, 7, ...subjectWidths, 8.5, 9];
    // Reserve width for Excel's font metrics and the printer's printable area.
    const estimatedWidth = widths.reduce((sum, width) => sum + (7 * width + 5) * 0.75, 0);
    const scale = Math.min(100, Math.floor(100 * (8.5 - 2 * margin) * 72 / estimatedWidth) - 2);
    setColumns(doc, sheet, data, widths);
    const format = first(sheet, 'sheetFormatPr');
    const defaultHeight = Number(format?.getAttribute('defaultRowHeight')) || 15;
    const height = number => {
      const row = rows.get(number);
      return row?.getAttribute('hidden') === '1' ? 0 : Number(row?.getAttribute('ht')) || defaultHeight;
    };
    function minHeight(row, value) {
      if (row && height(Number(row.getAttribute('r'))) < value && row.getAttribute('hidden') !== '1') {
        row.setAttribute('ht', value);
        row.setAttribute('customHeight', '1');
      }
    }
    minHeight(header.row, 47);
    const learners = blocks.filter(block => block.col === 'A' && block.lastCol === 'A');
    for (const learner of learners) {
      const row = rows.get(learner.start);
      if (!row) continue;
      const name = children(row, 'c').find(cell => cell.getAttribute('r') === 'A' + learner.start);
      if (!name) continue;
      const current = Array.from({ length: learner.end - learner.start + 1 }, (_, i) => height(learner.start + i))
        .reduce((sum, value) => sum + value, 0);
      const required = Math.ceil([...text(name)].length / 22) * 15 + 3;
      if (required > current) minHeight(row, height(learner.start) + required - current);
    }
    let firstHeaderHeight = 0;
    let repeatedHeight = 0;
    for (let row = 1; row <= header.number; row++) {
      firstHeaderHeight += height(row);
      if (row >= titleStart) repeatedHeight += height(row);
    }
    const pageHeight = (13 - 2 * margin) * 72 / (scale / 100) - 24;
    let capacity = pageHeight - firstHeaderHeight;
    const footerStart = learners.reduce((last, block) => Math.max(last, block.start), 0);
    const keepTogether = new Map();
    for (const block of blocks) keepTogether.set(block.start, Math.max(keepTogether.get(block.start) || 0, block.end));
    if (footerStart) keepTogether.set(footerStart, end);
    const breaks = [];
    let used = 0;
    for (let start = header.number + 1; start <= end;) {
      let stop = start;
      let groupHeight = 0;
      for (let row = start; row <= stop; row++) {
        stop = Math.max(stop, keepTogether.get(row) || row);
        groupHeight += height(row);
      }
      if (used && used + groupHeight > capacity) {
        breaks.push(start - 1);
        used = 0;
        capacity = pageHeight - repeatedHeight;
      }
      if (groupHeight > capacity) throw new Error('A merged learner or signature block is too tall to print on one page.');
      used += groupHeight;
      start = stop + 1;
    }
    let properties = first(sheet, 'sheetPr');
    if (!properties) {
      properties = element(doc, 'sheetPr');
      sheet.prepend(properties);
    }
    first(properties, 'pageSetUpPr')?.remove();
    properties.appendChild(element(doc, 'pageSetUpPr', { fitToPage: 0, autoPageBreaks: 0 }));
    for (const tag of ['printOptions', 'pageMargins', 'pageSetup', 'rowBreaks', 'colBreaks']) first(sheet, tag)?.remove();
    const afterSetup = [...sheet.children].find(node => ['headerFooter', 'customProperties', 'cellWatches', 'ignoredErrors',
      'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls',
      'webPublishItems', 'tableParts', 'extLst'].includes(node.localName)) || null;
    sheet.insertBefore(element(doc, 'printOptions', { horizontalCentered: 1, verticalCentered: 1, gridLines: 0, headings: 0 }), afterSetup);
    sheet.insertBefore(element(doc, 'pageMargins', { left: margin, right: margin, top: margin, bottom: margin, header: 0.15, footer: 0.15 }), afterSetup);
    sheet.insertBefore(element(doc, 'pageSetup', { paperSize: 14, orientation: 'portrait', scale }), afterSetup);
    if (breaks.length) {
      const rowBreaks = element(doc, 'rowBreaks', { count: breaks.length, manualBreakCount: breaks.length });
      for (const id of breaks) rowBreaks.appendChild(element(doc, 'brk', { id, min: 0, max: 16383, man: 1 }));
      const footer = first(sheet, 'headerFooter');
      sheet.insertBefore(rowBreaks, footer ? footer.nextSibling : afterSetup);
    }
  }

  function setPrintNames(doc, tab, index, layout) {
    const book = doc.documentElement;
    let names = first(book, 'definedNames');
    if (!names) {
      names = element(doc, 'definedNames');
      const anchor = [...book.children].find(node => ['calcPr', 'oleSize', 'customWorkbookViews', 'pivotCaches', 'smartTagPr',
        'smartTagTypes', 'webPublishing', 'fileRecoveryPr', 'webPublishObjects', 'extLst'].includes(node.localName));
      book.insertBefore(names, anchor || null);
    }
    const sheetName = "'" + tab.replace(/'/g, "''") + "'!";
    for (const [name, reference] of [
      ['_xlnm.Print_Area', `$A$1:$${layout.header.last}$${layout.end}`],
      ['_xlnm.Print_Titles', `$${layout.titleStart}:$${layout.header.number}`]
    ]) {
      for (const existing of children(names, 'definedName')) {
        if (existing.getAttribute('name') === name && existing.getAttribute('localSheetId') === String(index)) existing.remove();
      }
      const entry = element(doc, 'definedName', { name, localSheetId: index });
      entry.textContent = sheetName + reference;
      names.appendChild(entry);
    }
  }

  async function build(bytes) {
    let zip;
    try {
      zip = await root.JSZip.loadAsync(bytes);
    } catch {
      throw new Error('Choose an unlocked Excel (.xlsx) workbook downloaded from the registrar’s sheet.');
    }
    const book = await readXml(zip, workbookPath);
    const sheets = first(book.documentElement, 'sheets');
    const tabs = sheets ? children(sheets, 'sheet') : [];
    const index = tabs.findIndex(tab => normalize(tab.getAttribute('name') || '') === 'CONSOLIDATED RATINGS');
    if (index === -1 || ![null, 'visible'].includes(tabs[index].getAttribute('state'))) {
      throw new Error('The workbook needs a visible Consolidated Ratings tab.');
    }
    const rels = await readXml(zip, 'xl/_rels/workbook.xml.rels');
    const relationships = [...rels.documentElement.children];
    const relationship = relationships.find(rel => rel.getAttribute('Id') === tabs[index].getAttributeNS(officeRels, 'id') &&
      rel.getAttribute('Type') === officeRels + '/worksheet' && rel.getAttribute('TargetMode') !== 'External');
    if (!relationship) throw new Error('The Consolidated Ratings tab could not be opened.');
    const worksheetPath = partPath(relationship.getAttribute('Target'));
    const worksheet = await readXml(zip, worksheetPath);
    const stringsRel = relationships.find(rel => rel.getAttribute('Type') === officeRels + '/sharedStrings' &&
      rel.getAttribute('TargetMode') !== 'External');
    const shared = stringsRel ? await readXml(zip, partPath(stringsRel.getAttribute('Target'))) : null;
    const strings = shared ? children(shared.documentElement, 'si').map(item =>
      [...item.getElementsByTagNameNS(ns, 't')].filter(node => node.parentNode.localName !== 'rPh').map(node => node.textContent).join('')
    ) : [];
    const layout = getLayout(worksheet.documentElement, strings);
    applyPrintLayout(worksheet, layout);
    setPrintNames(book, tabs[index].getAttribute('name'), index, layout);
    saveXml(zip, worksheetPath, worksheet);
    saveXml(zip, workbookPath, book);
    return zip.generateAsync({ type: 'blob', mimeType, compression: 'DEFLATE' });
  }

  root.CSTRConsolidatedPrint = { build };
})(window);
