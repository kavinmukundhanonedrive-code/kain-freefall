// The agent's reach on disk. Every path a model names goes through `resolve`.
const fs = require("node:fs/promises");
const path = require("node:path");
const { createDocx, readDocx, editDocx } = require("./documents");
const office = require("./office");

// What TITAN may create, edit or open is listed, so an unknown kind is refused.
const plain = /\.(txt|md|markdown|csv|tsv|json|log|srt|yaml|yml|ini|toml)$/i;
// Code is text, but a double click can run some of it, so writing it always asks.
const code =
  /\.(js|mjs|cjs|ts|jsx|tsx|py|java|c|h|cpp|hpp|cs|go|rs|rb|php|sql|sh|html|css|xml)$/i;
const viewable =
  /\.(docx?|rtf|odt|xlsx?|ods|pptx?|odp|pdf|png|jpe?g|gif|bmp|webp|heic|mp3|wav|m4a|flac|mp4|mkv|mov|avi|webm)$/i;
// Files that run when opened. Nothing is renamed or copied into one.
const runs =
  /\.(exe|bat|cmd|ps1|ps1xml|psm1|vbs|vbe|js|jse|ws|wsf|wsh|msi|msp|msc|scr|com|pif|lnk|url|reg|hta|chm|cpl|inf|jar|py|pyw|xll|docm|dotm|xlsm|xltm|pptm|settingcontent-ms|appref-ms|application)$/i;
// Office files are zips. They're only changed through their own tools.
const packed = /\.(docx|xlsx|pptx)$/i;
const readers = {
  ".docx": readDocx,
  ".xlsx": office.readXlsx,
  ".pptx": office.readPptx,
};
const backupLimit = 50;
// Keys, settings and the system stay out of reach.
const private_ =
  /^(\..+|appdata|library|windows|program files.*|programdata|\$recycle\.bin|system volume information)$/i;
const skipped = /^(node_modules|\$.*)$/i;
const textLimit = 200_000;
const kindOf = (file) => path.extname(file).toLowerCase();

const inside = (root, file) => {
  const rest = path.relative(root, file);
  return !rest.startsWith("..") && !path.isAbsolute(rest);
};
// Follow links as far as the path exists, so a link can't lead outside.
async function real(file) {
  try {
    return await fs.realpath(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    // A link to nowhere could be written through to anywhere.
    if ((await fs.lstat(file).catch(() => null))?.isSymbolicLink())
      throw Error("That link leads nowhere.");
    const parent = path.dirname(file);
    if (parent === file) throw error;
    return path.join(await real(parent), path.basename(file));
  }
}

class Files {
  // `folders` maps a spoken name such as “desktop” to where it really is.
  constructor({ home, folders = {}, drives = [], backups }) {
    Object.assign(this, { home, folders, drives, backups });
  }
  async resolve(name) {
    if (typeof name !== "string" || !name.trim() || name.includes("\0"))
      throw Error("A file path is needed.");
    const said = name.trim();
    const parts = said.replace(/^~(?=[\\/]|$)[\\/]?/, "").split(/[\\/]+/);
    const known = this.folders[parts[0]?.toLowerCase()];
    const full = path.isAbsolute(said)
      ? path.resolve(said)
      : known
        ? path.resolve(known, ...parts.slice(1))
        : path.resolve(this.home, ...parts);
    const roots = [this.home, ...Object.values(this.folders), ...this.drives];
    const bases = await Promise.all(roots.map(real));
    const outside = Error("That place is outside your folders: " + name);
    // Refused before touching the disk: merely looking at a network path can
    // send Windows sign-in details to that server.
    if (![...roots, ...bases].some((base) => inside(base, full))) throw outside;
    const file = await real(full);
    let root;
    for (const base of bases)
      if (inside(base, file) && (!root || base.length > root.length))
        root = base;
    if (!root) throw outside;
    if (
      path
        .relative(root, file)
        .split(path.sep)
        .some((part) => private_.test(part))
    )
      throw Error("That folder is private: " + name);
    return file;
  }
  async exists(file) {
    return fs.lstat(file).then(
      () => true,
      () => false,
    );
  }
  async find({ query, kind = "any", folder }) {
    const words = String(query || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const starts = folder
      ? [await this.resolve(folder)]
      : [...new Set([...Object.values(this.folders), this.home])];
    const found = [],
      seen = new Set();
    let queue = starts.map((dir) => [dir, 0]),
      looked = 0;
    while (queue.length && found.length < 25 && looked < 40_000) {
      const [dir, depth] = queue.shift();
      if (seen.has(dir)) continue;
      seen.add(dir);
      const entries = await fs
        .readdir(dir, { withFileTypes: true })
        .catch(() => []);
      for (const entry of entries) {
        looked++;
        if (private_.test(entry.name) || skipped.test(entry.name)) continue;
        const full = path.join(dir, entry.name);
        const type = entry.isDirectory() ? "folder" : "file";
        const lower = entry.name.toLowerCase();
        if (
          (kind === "any" || kind === type) &&
          words.every((word) => lower.includes(word)) &&
          found.length < 25
        )
          found.push({ path: full, type });
        if (type === "folder" && depth < 6) queue.push([full, depth + 1]);
      }
    }
    return found;
  }
  async list({ folder }) {
    const dir = await this.resolve(folder);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => !private_.test(e.name))
      .slice(0, 200)
      .map((e) => (e.isDirectory() ? e.name + "/" : e.name));
  }
  async read({ file }) {
    const full = await this.resolve(file);
    const { size } = await fs.stat(full);
    if (size > 20e6) throw Error("That file is too large to read.");
    const data = await fs.readFile(full);
    const reader = readers[kindOf(full)];
    const text = reader ? reader(data) : data.toString("utf8");
    if (text.includes("\0")) throw Error("That isn’t a text file.");
    return text.length > textLimit
      ? text.slice(0, textLimit) + "\n[The rest was left out.]"
      : text;
  }
  async writable(file) {
    const full = await this.resolve(file);
    if (
      !(plain.test(full) || code.test(full) || packed.test(full)) ||
      /[. ]$/.test(String(file).trim()) ||
      full.includes(":", 3)
    )
      throw Error("TITAN only writes text, code and Office documents.");
    return full;
  }
  // Your folders themselves, and whatever holds them, stay where they are.
  async removable(file) {
    const full = await this.resolve(file);
    for (const root of [
      this.home,
      ...Object.values(this.folders),
      ...this.drives,
    ])
      if (inside(full, await real(root)))
        throw Error("That folder can’t be moved or deleted: " + file);
    return full;
  }
  async makeFolder({ folder }) {
    const full = await this.resolve(folder);
    await fs.mkdir(full, { recursive: true });
    return full;
  }
  async backUp(full) {
    if (!(await this.exists(full))) return;
    await fs.mkdir(this.backups, { recursive: true });
    await fs.copyFile(
      full,
      path.join(this.backups, Date.now() + "-" + path.basename(full)),
    );
    const kept = (await fs.readdir(this.backups)).sort();
    for (const old of kept.slice(0, -backupLimit))
      await fs.rm(path.join(this.backups, old), { force: true });
  }
  async write(full, data) {
    await this.backUp(full);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data);
  }
  // A new document never replaces one that's already there.
  async freeName(folder, title, extension) {
    const dir = await this.resolve(folder || "documents");
    const base =
      String(title)
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
        .replace(/\s+/g, " ")
        .replace(/^[. ]+|[. ]+$/g, "")
        .slice(0, 80) || "Document";
    for (let i = 1; ; i++) {
      const name = base + (i > 1 ? " " + i : "") + extension;
      const full = path.join(dir, name);
      if (!(await this.exists(full))) return full;
    }
  }
  async document({ title, content, folder }) {
    const full = await this.freeName(folder, title, ".docx");
    await this.write(full, createDocx(content));
    return full;
  }
  async spreadsheet({ title, rows, folder }) {
    const data = office.createXlsx(rows);
    const full = await this.freeName(folder, title, ".xlsx");
    await this.write(full, data);
    return full;
  }
  async presentation({ title, slides, folder }) {
    const data = office.createPptx(slides);
    const full = await this.freeName(folder, title, ".pptx");
    await this.write(full, data);
    return full;
  }
  async setCells({ file, sheet, changes }) {
    const full = await this.writable(file);
    if (!/\.xlsx$/i.test(full))
      throw Error("Cells can only be set in .xlsx spreadsheets.");
    const next = office.editXlsx(await fs.readFile(full), sheet, changes);
    await this.write(full, next);
    return full;
  }
  // Replaces exact words. Nothing changes unless they're found.
  async edit({ file, find, replace }) {
    const full = await this.writable(file);
    if (!find) throw Error("Say which words to change.");
    const data = await fs.readFile(full);
    let next, count;
    if (/\.xlsx$/i.test(full)) throw Error("Use set_cells for spreadsheets.");
    if (/\.docx$/i.test(full))
      ({ data: next, count } = editDocx(data, find, replace));
    else if (/\.pptx$/i.test(full))
      ({ data: next, count } = office.editPptx(data, find, replace));
    else {
      let text;
      try {
        text = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(data);
      } catch {
        throw Error("That file isn’t UTF-8 text, so it was left alone.");
      }
      if (text.includes("\0")) throw Error("That isn’t a text file.");
      const end = text.includes("\r\n") ? "\r\n" : "\n";
      const same = (words) => words.replace(/\r?\n/g, end);
      count = text.split(same(find)).length - 1;
      next = text.split(same(find)).join(same(replace));
    }
    if (!count) throw Error("Those words weren’t found. Read the file first.");
    await this.write(full, next);
    return count;
  }
  // Where a move or copy would go, checked before anyone is asked.
  async route({ from, to, copy }) {
    const source = await (copy ? this.resolve(from) : this.removable(from));
    let target = await this.resolve(to);
    const info = await fs.stat(source);
    const renamed =
      source !== target && source.toLowerCase() === target.toLowerCase();
    const caseOnly =
      source === target && path.basename(to) !== path.basename(source);
    if (renamed || caseOnly)
      target = path.join(path.dirname(source), path.basename(to));
    else {
      if ((await fs.stat(target).catch(() => null))?.isDirectory())
        target = path.join(target, path.basename(source));
      if (await this.exists(target))
        throw Error("Something is already there: " + target);
    }
    if (
      !info.isDirectory() &&
      runs.test(target.replace(/[. ]+$/, "")) &&
      kindOf(target) !== kindOf(source)
    )
      throw Error("TITAN doesn’t turn files into ones that run.");
    if (/[. ]$/.test(String(to).trim()) || target.includes(":", 3))
      throw Error("That isn’t a usable name: " + to);
    return { source, target };
  }
  async move(request) {
    const { source, target } = await this.route(request);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const copy = () =>
      fs.cp(source, target, {
        recursive: true,
        errorOnExist: true,
        force: false,
      });
    if (request.copy) await copy();
    else
      try {
        await fs.rename(source, target);
      } catch (error) {
        // Another drive: copy it all, then remove the original.
        if (error.code !== "EXDEV") throw error;
        await copy();
        await fs.rm(source, { recursive: true });
      }
    return target;
  }
  async openable(file) {
    const full = await this.resolve(file);
    const info = await fs.stat(full).catch(() => null);
    if (!info) throw Error("That doesn’t exist: " + file);
    if (
      !(info.isDirectory() && !runs.test(full)) &&
      !(info.isFile() && (plain.test(full) || viewable.test(full)))
    )
      throw Error("TITAN only opens folders, documents and media.");
    return full;
  }
}
module.exports = { Files, code, packed };
