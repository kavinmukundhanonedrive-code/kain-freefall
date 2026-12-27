// The agent's reach on disk. Every path a model names goes through `resolve`.
const fs = require("node:fs/promises");
const path = require("node:path");
const { createDocx, readDocx, editDocx } = require("./documents");

// Files that run when opened. The agent never writes one.
const runs =
  /\.(exe|bat|cmd|ps1|psm1|vbs|vbe|jse|wsf|wsh|msi|msp|scr|com|pif|lnk|url|reg|hta|cpl|inf|jar|appref-ms|application)$/i;
// Scripts may be edited as text, but are never opened, which would run them.
const scripts = /\.(js|py|pyw|sh|rb|pl)$/i;
// Keys, settings and the system stay out of reach.
const private_ =
  /^(\..+|appdata|library|windows|program files.*|programdata|\$recycle\.bin|system volume information)$/i;
const skipped = /^(node_modules|\$.*)$/i;
const textLimit = 200_000;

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
    const parts = name
      .trim()
      .replace(/^~[\\/]?/, "")
      .split(/[\\/]+/);
    const known = this.folders[parts[0]?.toLowerCase()];
    const full = path.isAbsolute(name.trim())
      ? path.resolve(name.trim())
      : known
        ? path.resolve(known, ...parts.slice(1))
        : path.resolve(this.home, ...parts);
    const file = await real(full);
    let root;
    for (const candidate of [
      this.home,
      ...Object.values(this.folders),
      ...this.drives,
    ]) {
      const base = await real(candidate);
      if (inside(base, file) && (!root || base.length > root.length))
        root = base;
    }
    if (!root) throw Error("That place is outside your folders: " + name);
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
    const text = /\.docx$/i.test(full) ? readDocx(data) : data.toString("utf8");
    if (text.includes("\0")) throw Error("That isn’t a text file.");
    return text.length > textLimit
      ? text.slice(0, textLimit) + "\n[The rest was left out.]"
      : text;
  }
  async writable(file) {
    const full = await this.resolve(file);
    if (runs.test(full.replace(/[. ]+$/, "")) || full.includes(":", 3))
      throw Error("TITAN doesn’t write files that can run.");
    return full;
  }
  async backUp(full) {
    if (!(await this.exists(full))) return;
    await fs.mkdir(this.backups, { recursive: true });
    await fs.copyFile(
      full,
      path.join(this.backups, Date.now() + "-" + path.basename(full)),
    );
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
      if (!(await this.exists(full))) return this.writable(full);
    }
  }
  async document({ title, content, folder }) {
    const full = await this.freeName(folder, title, ".docx");
    await this.write(full, createDocx(content));
    return full;
  }
  // Replaces exact words. Nothing changes unless they're found.
  async edit({ file, find, replace }) {
    const full = await this.writable(file);
    if (!find) throw Error("Say which words to change.");
    const data = await fs.readFile(full);
    let next, count;
    if (/\.docx$/i.test(full))
      ({ data: next, count } = editDocx(data, find, replace));
    else {
      const text = data.toString("utf8");
      if (text.includes("\0")) throw Error("That isn’t a text file.");
      count = text.split(find).length - 1;
      next = text.split(find).join(replace);
    }
    if (!count) throw Error("Those words weren’t found. Read the file first.");
    await this.write(full, next);
    return count;
  }
  async move({ from, to, copy }) {
    const source = copy ? await this.resolve(from) : await this.writable(from);
    const target = await this.writable(to);
    if (await this.exists(target))
      throw Error("Something is already there: " + target);
    await fs.mkdir(path.dirname(target), { recursive: true });
    if (copy)
      await fs.cp(source, target, {
        recursive: true,
        errorOnExist: true,
        force: false,
      });
    else await fs.rename(source, target);
    return target;
  }
  async openable(file) {
    const full = await this.resolve(file);
    const name = full.replace(/[. ]+$/, "");
    if (runs.test(name) || scripts.test(name))
      throw Error("TITAN doesn’t open files that run.");
    if (!(await this.exists(full))) throw Error("That doesn’t exist: " + file);
    return full;
  }
}
module.exports = { Files, runs };
