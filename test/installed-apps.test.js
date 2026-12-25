const test = require("node:test");
const assert = require("node:assert");
const apps = require("../app/windows-apps");
const { validate } = require("../app/commands");

test("finds every Start menu app", () => {
  apps.remember([
    { Name: "LibreOffice Writer", AppID: "writer" },
    { Name: "Windows PowerShell", AppID: "shell" },
    { Name: "Command Prompt", AppID: "cmd" },
  ]);
  assert.equal(apps.findInstalledApp("writer"), "libreoffice writer");
  assert.equal(
    apps.findInstalledApp("windows powershell"),
    "windows powershell",
  );
  assert.equal(apps.findInstalledApp("command prompt"), "command prompt");
  const steps = [{ action: "open", text: "LibreOffice Writer" }];
  validate(steps);
  apps.remember([]);
});
