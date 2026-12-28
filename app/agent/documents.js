// Reads, writes and edits Word documents. A .docx is a zip of XML files.
const zlib = require("node:zlib");

function unzip(data) {
  let end = data.length - 22;
  while (end >= 0 && data.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw Error("That isn’t a readable Word document.");
  const entries = new Map();
  let at = data.readUInt32LE(end + 16),
    total = 0;
  for (let n = data.readUInt16LE(end + 10); n; n--) {
    const method = data.readUInt16LE(at + 10),
      size = data.readUInt32LE(at + 20),
      length = data.readUInt16LE(at + 28),
      local = data.readUInt32LE(at + 42);
    const name = data.toString("utf8", at + 46, at + 46 + length);
    const start =
      local +
      30 +
      data.readUInt16LE(local + 26) +
      data.readUInt16LE(local + 28);
    const body = data.subarray(start, start + size);
    const file = method
      ? zlib.inflateRawSync(body, { maxOutputLength: 50e6 })
      : body;
    if ((total += file.length) > 100e6)
      throw Error("That document is too large.");
    entries.set(name, file);
    at += 46 + length + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
  }
  return entries;
}
function zip(entries) {
  const files = [],
    central = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const body = Buffer.from(value),
      id = Buffer.from(name),
      crc = zlib.crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(id.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    local.copy(record, 6, 4, 30);
    record.writeUInt32LE(offset, 42);
    files.push(local, id, body);
    central.push(record, id);
    offset += 30 + id.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.size, 8);
  end.writeUInt16LE(entries.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
}

const escape = (text) =>
  String(text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const unescape = (text) =>
  text
    .replace(/&#(x[\da-f]+|\d+);/gi, (all, n) => {
      const at = Number(n[0] === "x" || n[0] === "X" ? "0" + n : n);
      return at <= 0x10ffff ? String.fromCodePoint(at) : all;
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

const run = (text, bold) =>
  "<w:r>" +
  (bold ? "<w:rPr><w:b/></w:rPr>" : "") +
  '<w:t xml:space="preserve">' +
  escape(text) +
  "</w:t></w:r>";
function paragraph(line) {
  const heading = /^(#{1,3})\s+(.*)$/.exec(line);
  const text = heading ? heading[2] : line.replace(/^\s*[-*]\s+/, "• ");
  const style = heading
    ? '<w:pPr><w:pStyle w:val="Heading' + heading[1].length + '"/></w:pPr>'
    : "";
  const runs = text
    .split("**")
    .map((part, i) => part && run(part, i % 2 === 1))
    .join("");
  return "<w:p>" + style + runs + "</w:p>";
}
const style = (id, name, size) =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
const main =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const rels =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

// Plain Markdown in: headings, bullets and bold.
function createDocx(markdown) {
  const body = String(markdown).split(/\r?\n/).filter(Boolean).map(paragraph);
  return zip(
    new Map([
      [
        "[Content_Types].xml",
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
      ],
      [
        "_rels/.rels",
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rels}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ],
      [
        "word/_rels/document.xml.rels",
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rels}/styles" Target="styles.xml"/></Relationships>`,
      ],
      [
        "word/styles.xml",
        `<?xml version="1.0" encoding="UTF-8"?><w:styles ${main}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="23"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>${style("Heading1", "heading 1", 36)}${style("Heading2", "heading 2", 30)}${style("Heading3", "heading 3", 26)}</w:styles>`,
      ],
      [
        "word/document.xml",
        `<?xml version="1.0" encoding="UTF-8"?><w:document ${main}><w:body>${body.join("")}</w:body></w:document>`,
      ],
    ]),
  );
}
// Paragraph edges, words, tabs and line breaks. Word names them w: and slides
// a:. Tab stops and page breaks carry settings, so only bare forms count.
const tokens = (ns) =>
  new RegExp(
    `<${ns}:p(?=[ />])[^>]*?(\\/?)>|(<\\/${ns}:p>)|<${ns}:t(?: [^>]*[^/>])?>([^<]*)<\\/${ns}:t>|<${ns}:(tab|br|cr)\\s*\\/>`,
    "g",
  );
function documentXml(entries) {
  const xml = entries.get("word/document.xml");
  if (!xml) throw Error("That isn’t a readable Word document.");
  return xml.toString("utf8");
}
// A text box puts paragraphs inside a paragraph, so each keeps its own words.
function paragraphsOf(xml, ns) {
  const all = [],
    open = [];
  for (const match of xml.matchAll(tokens(ns))) {
    const [found, empty, close, words, mark] = match;
    if (empty !== undefined) {
      const pieces = [];
      all.push(pieces);
      if (!empty) open.push(pieces);
    } else if (close) open.pop();
    else
      open.at(-1)?.push({
        at: match.index,
        length: found.length,
        mark,
        text: mark ? (mark === "tab" ? "\t" : "\n") : unescape(words),
      });
  }
  return all;
}
const joinedText = (pieces) => pieces.map((p) => p.text).join("");
const readText = (xml, ns) => paragraphsOf(xml, ns).map(joinedText).join("\n");
const readDocx = (data) => readText(documentXml(unzip(data)), "w");
const wordsXml = (text, ns) =>
  (ns === "w" ? '<w:t xml:space="preserve">' : "<a:t>") +
  escape(text)
    .replace(/\t/g, '</w:t><w:tab/><w:t xml:space="preserve">')
    .replace(/\r?\n/g, '</w:t><w:br/><w:t xml:space="preserve">') +
  `</${ns}:t>`;
// Replaces words where they are, so the rest keeps its formatting. A match may
// span several runs. The new words take the first run's look.
function replaceText(xml, ns, find, replace) {
  const changes = [];
  let count = 0;
  for (const pieces of paragraphsOf(xml, ns)) {
    const joined = joinedText(pieces);
    const hits = [];
    for (
      let at = joined.indexOf(find);
      at >= 0;
      at = joined.indexOf(find, at + find.length)
    )
      hits.push(at);
    count += hits.length;
    let start = 0;
    for (const piece of pieces) {
      const from = start,
        to = (start += piece.text.length);
      let out = "",
        at = from;
      for (const hit of hits) {
        const stop = hit + find.length;
        if (stop <= from || hit >= to) continue;
        if (hit >= from) out += joined.slice(at, hit) + replace;
        at = Math.min(stop, to);
      }
      out += joined.slice(at, to);
      if (out !== piece.text)
        changes.push({ ...piece, next: out ? wordsXml(out, ns) : "" });
    }
  }
  let result = "",
    done = 0;
  for (const change of changes.sort((a, b) => a.at - b.at)) {
    result += xml.slice(done, change.at) + change.next;
    done = change.at + change.length;
  }
  return { xml: result + xml.slice(done), count };
}
function editDocx(data, find, replace) {
  const entries = unzip(data);
  const result = replaceText(documentXml(entries), "w", find, replace);
  entries.set("word/document.xml", Buffer.from(result.xml));
  return { data: zip(entries), count: result.count };
}
module.exports = {
  createDocx,
  readDocx,
  editDocx,
  unzip,
  zip,
  escape,
  unescape,
  readText,
  replaceText,
};
