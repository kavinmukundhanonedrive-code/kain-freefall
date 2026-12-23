const { spawn, execFile } = require("node:child_process");
const { once } = require("node:events");
const { statSync, realpathSync } = require("node:fs");
const { win32: path } = require("node:path");

const office = (exe) => [
  "Microsoft Office/root/Office16/" + exe,
  "Microsoft Office/Office16/" + exe,
];
const chrome = "Google/Chrome/Application/chrome.exe";
const apps = {
  chrome: { label: "Google Chrome", paths: [chrome], user: chrome },
  edge: {
    label: "Microsoft Edge",
    paths: ["Microsoft/Edge/Application/msedge.exe"],
  },
  word: { label: "Word", paths: office("WINWORD.EXE") },
  excel: { label: "Excel", paths: office("EXCEL.EXE") },
  vscode: {
    label: "VS Code",
    paths: ["Microsoft VS Code/Code.exe"],
    user: "Programs/Microsoft VS Code/Code.exe",
  },
  whatsapp: {
    label: "WhatsApp",
    id: "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App",
  },
  teams: { label: "Teams", id: "MSTeams_8wekyb3d8bbwe!MSTeams" },
};
const windowsApps = Object.freeze(Object.keys(apps));

function isFile(file) {
  try {
    // Do not follow an install directory or executable redirected elsewhere.
    return (
      statSync(file).isFile() &&
      realpathSync.native(file).toLowerCase() === file.toLowerCase()
    );
  } catch {
    return false;
  }
}

let getPackages;
function registered(family) {
  // A size query checks registration for this user without listing their apps.
  getPackages ??= require("koffi")
    .load("kernel32.dll")
    .func(
      "int GetPackagesByPackageFamily(const char16_t *, void *, void *, void *, void *)",
    );
  const count = Buffer.alloc(4);
  const result = getPackages(family, count, null, Buffer.alloc(4), null);
  return result === 122 && count.readUInt32LE() > 0; // ERROR_INSUFFICIENT_BUFFER
}

// No PATH search. Only fixed locations or an exact packaged app ID can launch.
async function openWindowsApp(
  name,
  {
    env = process.env,
    exists = isFile,
    installed = registered,
    run = spawn,
  } = {},
) {
  if (!windowsApps.includes(name)) throw Error("Unsupported app");
  const app = apps[name];
  const candidates = [];
  const add = (root, relative) => {
    if (/^[a-z]:[\\/]/i.test(root) && !root.split(/[\\/]/).includes(".."))
      candidates.push(path.join(root, relative));
  };
  const args = [];
  if (app.id) {
    try {
      if (installed(app.id.split("!")[0])) add(env.SystemRoot, "explorer.exe");
    } catch {
      throw Error("Could not check whether " + app.label + " is installed.");
    }
    args.push("shell:AppsFolder\\" + app.id);
  } else {
    for (const root of new Set([
      env.ProgramFiles,
      env.ProgramW6432,
      env["ProgramFiles(x86)"],
    ]))
      for (const relative of app.paths) add(root, relative);
    if (app.user) add(env.LOCALAPPDATA, app.user);
  }
  const file = candidates.find(exists);
  if (!file)
    throw Error(
      app.label + " was not found in a standard Windows installation.",
    );
  try {
    const child = run(file, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    await once(child, "spawn");
    child.unref();
    // Store apps use Explorer to launch. It isn't the app that should get input.
    if (!app.id) return path.basename(file);
  } catch {
    // A spawn error can contain the user's full installation path.
    throw Error("Could not open " + app.label + ".");
  }
}

// Everything in the Start menu, apart from tools that would run typed commands.
const risky =
  /powershell|command prompt|terminal|^cmd|^run$|registry|wsl|ubuntu|debian|bash|python|node\.js|uninstall|windows tools|task scheduler/i;
const installed = new Map();
function remember(list) {
  installed.clear();
  for (const item of [list].flat()) {
    const name = String(item?.Name || "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
    const id = String(item?.AppID || "");
    if (name && id && !risky.test(name) && !risky.test(id))
      installed.set(name, id);
  }
}
function loadInstalledApps() {
  if (process.platform !== "win32") return;
  execFile(
    path.join(
      process.env.SystemRoot || "C:\\Windows",
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    ),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | ConvertTo-Json -Compress",
    ],
    { windowsHide: true, timeout: 20000 },
    (error, output) => {
      if (error) return;
      try {
        remember(JSON.parse(output));
      } catch {
        // Keep the built-in list if Windows returns something unexpected.
      }
    },
  );
}
// "writer" finds "libreoffice writer", as long as only one app ends that way.
function findInstalledApp(name) {
  if (installed.has(name)) return name;
  const close = [...installed.keys()].filter((key) => key.endsWith(" " + name));
  return close.length === 1 ? close[0] : undefined;
}
async function openInstalledApp(name, { run = spawn } = {}) {
  const id = installed.get(name);
  if (!id) throw Error("Unsupported app");
  const explorer = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "explorer.exe",
  );
  const child = run(explorer, ["shell:AppsFolder\\" + id], {
    detached: true,
    stdio: "ignore",
    shell: false,
  });
  await once(child, "spawn");
  child.unref();
}

module.exports = {
  windowsApps,
  openWindowsApp,
  loadInstalledApps,
  remember,
  findInstalledApp,
  openInstalledApp,
};
