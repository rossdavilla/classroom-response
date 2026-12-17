// Read a Canvas gradebook export (Grades > Export > CSV).
// Canvas columns used: Student, ID, SIS User ID, SIS Login ID, Section.
// Assignment columns are read only for their headers ("Name (123456)"), to
// link Monocle's export to a Canvas assignment; their grades are never read
// or stored (FERPA approval: in-class points only).
// Skipped: the "Points Possible" row (and any other row whose ID isn't a
// number) and Canvas's built-in "Student, Test" account.

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  text = text.replace(/^﻿/, '');

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else { inQuotes = false; }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

export function parseCanvasGradebook(text) {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new Error('The file is empty.');

  const header = rows[0].map((h) => h.trim());
  const col = (name) => header.indexOf(name);
  const idx = {
    name: col('Student'),
    id: col('ID'),
    sisUser: col('SIS User ID'),
    sisLogin: col('SIS Login ID'),
    section: col('Section'),
  };
  if (idx.name < 0 || idx.id < 0) {
    throw new Error('This doesn\'t look like a Canvas gradebook export. It needs "Student" and "ID" columns. In Canvas, go to Grades > Export > Export Entire Gradebook.');
  }

  const value = (row, i) => {
    if (i < 0) return null;
    const v = (row[i] ?? '').trim();
    return v === '' ? null : v;
  };

  const byId = new Map();
  const skipped = [];
  for (const row of rows.slice(1)) {
    const name = value(row, idx.name) ?? '';
    const id = value(row, idx.id) ?? '';
    if (!/^\d+$/.test(id)) {
      if (name) skipped.push(name);
      continue;
    }
    if (/^student,\s*test$/i.test(name) || /^test student$/i.test(name)) {
      skipped.push(name);
      continue;
    }
    byId.set(id, {
      canvas_user_id: id,
      name,
      sis_user_id: value(row, idx.sisUser),
      sis_login_id: value(row, idx.sisLogin),
      section: value(row, idx.section),
    });
  }

  return {
    students: [...byId.values()],
    skipped,
    hasSisLogin: idx.sisLogin >= 0,
    hasSisUser: idx.sisUser >= 0,
    assignments: assignmentColumns(header),
  };
}

// Canvas puts an assignment's ID in parentheses at the end of its column
// header, e.g. "Monocle Points (123456)".
const ASSIGNMENT_HEADER = /^(.*\S)\s*\((\d+)\)$/;

export function assignmentColumns(header) {
  return header
    .map((h) => h.trim().match(ASSIGNMENT_HEADER))
    .filter(Boolean)
    .map(([header, name, id]) => ({ header, name, id }));
}

// "Monocle Points (123456)" -> "Monocle Points"; "Monocle Points" stays.
export const columnName = (header) => (header.trim().match(ASSIGNMENT_HEADER)?.[1] ?? header.trim());
export const columnId = (header) => header.trim().match(ASSIGNMENT_HEADER)?.[2] ?? null;

// The column in a Canvas export that Monocle's saved header should become:
// the same assignment, now with its ID. Null when there's nothing to update.
export function matchSavedColumn(saved, assignments) {
  if (columnId(saved)) return null; // already linked
  const want = saved.trim().toLowerCase();
  const hits = assignments.filter((a) => a.name.toLowerCase() === want);
  return hits.length === 1 ? hits[0] : null;
}

// One CSV cell. Text starting with = + - @ gets a leading ' so a spreadsheet
// never runs it as a formula (numbers are passed as numbers and left alone).
export function csvCell(v) {
  if (typeof v === 'number') return String(v);
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function downloadCsvFile(rows, filename) {
  const text = `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' }));
  a.download = filename.replace(/[\\/:*?"<>|]/g, '-');
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
