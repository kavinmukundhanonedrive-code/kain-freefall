// Excel and PowerPoint files are zips of XML, like Word documents.
const {
  unzip,
  zip,
  escape,
  unescape,
  replaceText,
  readText,
} = require("./documents");

// Formulas that reach outside the workbook are never written.
const reaches =
  /\[|\||\b(webservice|filterxml|hyperlink|rtd|dde|call|register\.id|image|importdata)\b/i;
const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rels =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const header = '<?xml version="1.0" encoding="UTF-8"?>';

const text = (entries, name) => entries.get(name)?.toString("utf8") || "";
const attribute = (tag, name) =>
  unescape(new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? "");
const column = (letters) =>
  [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const letters = (n) =>
  n
    ? letters(Math.floor((n - 1) / 26)) +
      String.fromCharCode(65 + ((n - 1) % 26))
    : "";

function sheets(entries) {
  const targets = new Map(
    [
      ...text(entries, "xl/_rels/workbook.xml.rels").matchAll(
        /<Relationship\b[^>]*>/g,
      ),
    ].map(([tag]) => [attribute(tag, "Id"), attribute(tag, "Target")]),
  );
  const found = [
    ...text(entries, "xl/workbook.xml").matchAll(/<sheet\b[^>]*>/g),
  ]
    .map(([tag]) => {
      const target = targets.get(attribute(tag, "r:id")) || "";
      return {
        name: attribute(tag, "name"),
        path: target.startsWith("/") ? target.slice(1) : "xl/" + target,
      };
    })
    .filter((sheet) => entries.has(sheet.path));
  if (!found.length) throw Error("That isn’t a readable spreadsheet.");
  return found;
}
const cells = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const words = (xml) =>
  [
    ...xml
      .replace(/<rPh\b[\s\S]*?<\/rPh>/g, "")
      .matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g),
  ]
    .map((m) => unescape(m[1]))
    .join("");

// One line for each filled cell, such as “Budget!B2: 500”.
function readXlsx(data) {
  const entries = unzip(data);
  const shared = [
    ...text(entries, "xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g),
  ].map((m) => words(m[1]));
  const lines = [];
  for (const sheet of sheets(entries))
    for (const [, tag, body = ""] of text(entries, sheet.path).matchAll(
      cells,
    )) {
      const type = attribute(tag, "t");
      const value = unescape(/<v>([^<]*)<\/v>/.exec(body)?.[1] ?? "");
      const formula = /<f\b[^>]*>([^<]*)<\/f>/.exec(body)?.[1];
      const shown =
        type === "s"
          ? shared[value]
          : type === "inlineStr"
            ? words(body)
            : value;
      if (!shown && !formula) continue;
      lines.push(
        `${sheet.name}!${attribute(tag, "r")}: ${shown}` +
          (formula ? ` (=${unescape(formula)})` : ""),
      );
    }
  return lines.join("\n");
}

function cellXml(address, value, style) {
  const open = `<c r="${address}"${style ? ` s="${style}"` : ""}`;
  if (value === "") return open + "/>";
  if (value.startsWith("=")) {
    if (reaches.test(value))
      throw Error("TITAN doesn’t write formulas that reach outside the file.");
    return `${open}><f>${escape(value.slice(1))}</f></c>`;
  }
  if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(value))
    return `${open}><v>${value}</v></c>`;
  return `${open} t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`;
}

// Puts one value into a sheet, keeping the cell's look.
function setCell(xml, address, value) {
  const [, letter, number] = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(address) || [];
  if (!letter) throw Error("Not a cell: " + address);
  xml = xml.replace(/<sheetData\s*\/>/, "<sheetData></sheetData>");
  const rows = [...xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)];
  const row = rows.find((r) => attribute(r[1], "r") === number);
  if (!row) {
    const next = rows.find(
      (r) => Number(attribute(r[1], "r")) > Number(number),
    );
    const at = next ? next.index : xml.indexOf("</sheetData>");
    if (at < 0) throw Error("That isn’t a readable spreadsheet.");
    const made = `<row r="${number}">${cellXml(address, value)}</row>`;
    return xml.slice(0, at) + made + xml.slice(at);
  }
  const body = row[2] || "";
  const all = [...body.matchAll(cells)];
  const old = all.find((c) => attribute(c[1], "r") === address);
  // Other cells borrow a shared formula from the one that holds it.
  if (old && /<f\b[^>]*\bref=/.test(old[2] || ""))
    throw Error(
      address + " holds a formula other cells use. Change it in Excel.",
    );
  const next = all.find(
    (c) => column(attribute(c[1], "r").replace(/\d+/g, "")) > column(letter),
  );
  const at = old?.index ?? next?.index ?? body.length;
  const made = cellXml(address, value, old && attribute(old[1], "s"));
  const filled =
    body.slice(0, at) + made + body.slice(at + (old?.[0].length || 0));
  // “spans” is only a hint, and a new column would make it wrong.
  const tag = row[1].replace(/\s+spans="[^"]*"/, "");
  return (
    xml.slice(0, row.index) +
    `<row${tag}>${filled}</row>` +
    xml.slice(row.index + row[0].length)
  );
}

// “B2=500”, one to a line.
function parseChanges(changes) {
  const list = String(changes)
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const match = /^\s*\$?([A-Za-z]{1,3})\$?(\d+)\s*=(.*)$/.exec(line);
      if (!match) throw Error("Write each change as B2=value.");
      return [match[1].toUpperCase() + match[2], match[3].trim()];
    });
  if (!list.length) throw Error("Say which cells to change.");
  return list;
}

function editXlsx(data, sheetName, changes) {
  const entries = unzip(data);
  const all = sheets(entries);
  const sheet = sheetName
    ? all.find((s) => s.name.toLowerCase() === sheetName.toLowerCase())
    : all.length === 1 && all[0];
  if (!sheet)
    throw Error(
      "Name one of these sheets: " + all.map((s) => s.name).join(", "),
    );
  let xml = text(entries, sheet.path);
  for (const [address, value] of parseChanges(changes))
    xml = setCell(xml, address, value);
  entries.set(sheet.path, Buffer.from(xml));
  // Excel works the totals out again. A stale order of sums would look broken.
  const drop = (name, pattern) =>
    entries.has(name) &&
    entries.set(name, Buffer.from(text(entries, name).replace(pattern, "")));
  entries.delete("xl/calcChain.xml");
  drop("[Content_Types].xml", /<Override\b[^>]*calcChain[^>]*\/>/);
  drop("xl/_rels/workbook.xml.rels", /<Relationship\b[^>]*calcChain[^>]*\/>/);
  let book = text(entries, "xl/workbook.xml");
  book = /<calcPr\b/.test(book)
    ? book.replace(
        /<calcPr\b(?![^>]*fullCalcOnLoad)/,
        '<calcPr fullCalcOnLoad="1"',
      )
    : book.replace(
        /<\/definedNames>|<\/sheets>/,
        '$&<calcPr fullCalcOnLoad="1"/>',
      );
  // Only the last of those two places is right.
  if (book.split('<calcPr fullCalcOnLoad="1"/>').length > 2)
    book = book.replace('<calcPr fullCalcOnLoad="1"/>', "");
  entries.set("xl/workbook.xml", Buffer.from(book));
  return zip(entries);
}

// Comma separated rows, with quotes around any that hold a comma.
function parseCsv(csv) {
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i],
      row = rows.at(-1);
    if (quoted && c === '"' && csv[i + 1] === '"')
      row[row.length - 1] += csv[++i];
    else if (c === '"' && (quoted || !row.at(-1))) quoted = !quoted;
    else if (!quoted && c === ",") row.push("");
    else if (!quoted && c === "\n") rows.push([""]);
    else if (c !== "\r") row[row.length - 1] += c;
  }
  if (rows.at(-1).join("") === "") rows.pop();
  return rows;
}

function createXlsx(csv) {
  const rows = parseCsv(String(csv))
    .map(
      (row, r) =>
        `<row r="${r + 1}">` +
        row
          .map((value, c) => cellXml(letters(c + 1) + (r + 1), value))
          .join("") +
        "</row>",
    )
    .join("");
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const relations = (target, kind) =>
    `${header}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rels}/${kind}" Target="${target}"/></Relationships>`;
  return zip(
    new Map([
      [
        "[Content_Types].xml",
        `${header}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/></Types>`,
      ],
      ["_rels/.rels", relations("xl/workbook.xml", "officeDocument")],
      [
        "xl/_rels/workbook.xml.rels",
        relations("worksheets/sheet1.xml", "worksheet"),
      ],
      [
        "xl/workbook.xml",
        `${header}<workbook xmlns="${main}" xmlns:r="${rels}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ],
      [
        "xl/worksheets/sheet1.xml",
        `${header}<worksheet xmlns="${main}"><sheetData>${rows}</sheetData></worksheet>`,
      ],
    ]),
  );
}

const slides = (entries) =>
  [...entries.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => a.match(/\d+/)[0] - b.match(/\d+/)[0]);

function readPptx(data) {
  const entries = unzip(data);
  return slides(entries)
    .map(
      (name) =>
        `[Slide ${name.match(/\d+/)[0]}]\n` +
        readText(text(entries, name), "a"),
    )
    .join("\n");
}
function editPptx(data, find, replace) {
  // A new line needs a new paragraph, which this doesn't make.
  if (/[\r\n\t]/.test(replace))
    throw Error("On a slide, change one line at a time.");
  const entries = unzip(data);
  let count = 0;
  for (const name of slides(entries)) {
    const result = replaceText(text(entries, name), "a", find, replace);
    count += result.count;
    if (result.count) entries.set(name, Buffer.from(result.xml));
  }
  return { data: zip(entries), count };
}
// A new deck: each heading starts a slide, and the lines under it are points.
function outline(markdown) {
  const deck = [];
  for (const line of String(markdown).split(/\r?\n/)) {
    const heading = /^#{1,3}\s+(.*)$/.exec(line.trim());
    const point = line
      .trim()
      .replace(/^[-*•]\s+/, "")
      .replace(/\*\*/g, "");
    if (heading)
      deck.push({ title: heading[1].replace(/\*\*/g, ""), points: [] });
    else if (point && !/^-{3,}$/.test(point)) {
      if (!deck.length) deck.push({ title: "", points: [] });
      // A full slide carries on overleaf.
      if (deck.at(-1).points.length === 7)
        deck.push({ title: deck.at(-1).title, points: [] });
      deck.at(-1).points.push(point);
    }
  }
  if (!deck.length) throw Error("The presentation has no slides.");
  if (deck.length > 60)
    throw Error("That’s too many slides. Ask for 60 or fewer.");
  return deck;
}

const ns = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${rels}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const ml = "application/vnd.openxmlformats-officedocument.presentationml";
const related = (list) =>
  `${header}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  list
    .map(
      ([kind, target], i) =>
        `<Relationship Id="rId${i + 1}" Type="${rels}/${kind}" Target="${target}"/>`,
    )
    .join("") +
  "</Relationships>";
const tree = (shapes) =>
  `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld>`;
const line = (content) =>
  content ? `<a:p><a:r><a:t>${escape(content)}</a:t></a:r></a:p>` : "<a:p/>";
const shape = (id, holder, paragraphs, box) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr/><p:nvPr><p:ph ${holder}/></p:nvPr></p:nvSpPr><p:spPr>` +
  (box
    ? `<a:xfrm><a:off x="${box[0]}" y="${box[1]}"/><a:ext cx="${box[2]}" cy="${box[3]}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`
    : "") +
  `</p:spPr><p:txBody><a:bodyPr>${box ? "" : "<a:normAutofit/>"}</a:bodyPr><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
const holders =
  shape(2, 'type="title"', line(""), [838200, 365125, 10515600, 1325563]) +
  shape(
    3,
    'type="body" idx="1"',
    line(""),
    [838200, 1825625, 10515600, 4351338],
  );
const level = (size, extra = "") =>
  `<a:lvl1pPr${extra}><a:defRPr sz="${size}"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr>`;
const color = (name, value) =>
  `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`;
const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const theme =
  `${header}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Plain"><a:themeElements><a:clrScheme name="Plain">` +
  [
    ["dk1", "000000"],
    ["lt1", "FFFFFF"],
    ["dk2", "1F1F2E"],
    ["lt2", "EEEEEE"],
    ["accent1", "7C3AED"],
    ["accent2", "DB2777"],
    ["accent3", "2563EB"],
    ["accent4", "059669"],
    ["accent5", "D97706"],
    ["accent6", "DC2626"],
    ["hlink", "2563EB"],
    ["folHlink", "7C3AED"],
  ]
    .map(([name, value]) => color(name, value))
    .join("") +
  '</a:clrScheme><a:fontScheme name="Plain">' +
  ["majorFont", "minorFont"]
    .map(
      (f) =>
        `<a:${f}><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:${f}>`,
    )
    .join("") +
  '</a:fontScheme><a:fmtScheme name="Plain">' +
  `<a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst>` +
  `<a:lnStyleLst>${`<a:ln w="9525">${fill}</a:ln>`.repeat(3)}</a:lnStyleLst>` +
  `<a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst>` +
  `<a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst>` +
  "</a:fmtScheme></a:themeElements></a:theme>";

function createPptx(markdown) {
  const deck = outline(markdown);
  const numbers = deck.map((_, i) => i + 1);
  const part = (name, kind) =>
    `<Override PartName="/ppt/${name}.xml" ContentType="${kind}+xml"/>`;
  const files = new Map([
    [
      "[Content_Types].xml",
      `${header}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
        part("presentation", ml + ".presentation.main") +
        part("slideMasters/slideMaster1", ml + ".slideMaster") +
        part("slideLayouts/slideLayout1", ml + ".slideLayout") +
        part(
          "theme/theme1",
          "application/vnd.openxmlformats-officedocument.theme",
        ) +
        numbers.map((n) => part("slides/slide" + n, ml + ".slide")).join("") +
        "</Types>",
    ],
    ["_rels/.rels", related([["officeDocument", "ppt/presentation.xml"]])],
    [
      "ppt/presentation.xml",
      `${header}<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>` +
        numbers
          .map((n) => `<p:sldId id="${255 + n}" r:id="rId${n + 1}"/>`)
          .join("") +
        '</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>',
    ],
    [
      "ppt/_rels/presentation.xml.rels",
      related([
        ["slideMaster", "slideMasters/slideMaster1.xml"],
        ...numbers.map((n) => ["slide", `slides/slide${n}.xml`]),
      ]),
    ],
    [
      "ppt/slideMasters/slideMaster1.xml",
      `${header}<p:sldMaster ${ns}>${tree(holders)}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle>${level(4000)}</p:titleStyle><p:bodyStyle><a:lvl1pPr marL="228600" indent="-228600"><a:spcBef><a:spcPts val="1000"/></a:spcBef><a:buChar char="•"/><a:defRPr sz="2400"/></a:lvl1pPr></p:bodyStyle><p:otherStyle>${level(1800)}</p:otherStyle></p:txStyles></p:sldMaster>`,
    ],
    [
      "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      related([
        ["slideLayout", "../slideLayouts/slideLayout1.xml"],
        ["theme", "../theme/theme1.xml"],
      ]),
    ],
    [
      "ppt/slideLayouts/slideLayout1.xml",
      `${header}<p:sldLayout ${ns} type="obj">${tree(holders)}</p:sldLayout>`,
    ],
    [
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      related([["slideMaster", "../slideMasters/slideMaster1.xml"]]),
    ],
    ["ppt/theme/theme1.xml", theme],
  ]);
  deck.forEach(({ title, points }, i) => {
    files.set(
      `ppt/slides/slide${i + 1}.xml`,
      `${header}<p:sld ${ns}>` +
        tree(
          shape(2, 'type="title"', line(title)) +
            (points.length
              ? shape(3, 'type="body" idx="1"', points.map(line).join(""))
              : ""),
        ) +
        "</p:sld>",
    );
    files.set(
      `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      related([["slideLayout", "../slideLayouts/slideLayout1.xml"]]),
    );
  });
  return zip(files);
}
module.exports = {
  createPptx,
  readXlsx,
  editXlsx,
  createXlsx,
  parseChanges,
  readPptx,
  editPptx,
  reaches,
};
