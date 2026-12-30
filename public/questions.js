// Turns a pasted or uploaded list into questions. Accepts one question per line
// with an optional answer after a "|" or a tab (what you get when copying
// spreadsheet columns), or a CSV file. A "# Music" line, or a third column,
// says which round the questions are in. A fourth column is a hint.

export function parseQuestions(input, { csv = false } = {}) {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rows = csv ? parseCsv(text) : text.split('\n').map((line) => line.split(/[\t|]/));
  const found = [];
  let heading = '';
  rows.forEach(([question = '', answer = '', column = '', hint = ''], i) => {
    const first = question.trim();
    if (!first || (i === 0 && /^questions?$/i.test(first))) return;
    const title = /^#+\s*(.+)$/.exec(first);
    if (title && !answer.trim()) {
      heading = title[1].trim();
      return;
    }
    const round = column.trim() || heading;
    found.push({
      text: first.replace(/^\d{1,3}[.)]\s+/, ''), // "12. What…" from a numbered list
      answer: answer.trim(),
      ...(round && { round }),
      ...(hint.trim() && { hint: hint.trim() }),
    });
  });
  return found;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const endRow = () => { row.push(cell); rows.push(row); row = []; cell = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') endRow();
    else cell += c;
  }
  endRow();
  return rows;
}
