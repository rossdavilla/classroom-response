// Read a Canvas gradebook export (Grades > Export > CSV).
// Canvas columns used: Student, ID, SIS User ID, SIS Login ID, Section.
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
  };
}
