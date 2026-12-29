// Turns a pasted or uploaded list into questions. Accepts one question per line
// with an optional answer after a "|" or a tab (what you get when copying two
// spreadsheet columns), or a CSV file.

export function parseQuestions(input, { csv = false } = {}) {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rows = csv ? parseCsv(text) : text.split('\n').map(splitLine);
  return rows
    .map(([question = '', answer = '']) => ({
      text: question.trim().replace(/^\d{1,3}[.)]\s+/, ''), // "12. What…" from a numbered list
      answer: answer.trim(),
    }))
    .filter(({ text: question }, i) => question && !(i === 0 && /^questions?$/i.test(question)));
}

function splitLine(line) {
  const at = line.search(/[\t|]/);
  return at < 0 ? [line] : [line.slice(0, at), line.slice(at + 1)];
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
