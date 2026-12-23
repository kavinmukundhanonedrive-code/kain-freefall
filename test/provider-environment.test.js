const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const {
  takeProviderEnvironment,
  availableKey,
  modelSettings,
  readKey,
  credentials,
  saveConfig,
} = require("../app/providers");

test("provider settings survive isolation without exposing values to the UI", () => {
  const env = {
    OPENAI_API_KEY: "synthetic-openai",
    GEMINI_API_KEY: "synthetic-gemini",
    AI_GATEWAY_API_KEY: "synthetic-vercel",
    OPENROUTER_API_KEY: "synthetic-openrouter",
    TRUSTEDROUTER_API_KEY: "synthetic-trustedrouter",
    DEEPSEEK_API_KEY: "synthetic-deepseek",
    FREEFALL_CUSTOM_API_KEY: "synthetic-custom",
    FREEFALL_CUSTOM_BASE_URL: "https://gateway.example.com/team/v1/",
    FREEFALL_MODEL: "custom-model",
    CODEX_API_KEY: "synthetic-codex",
    PATH: "path",
  };
  const settings = takeProviderEnvironment(env);
  const config = { customBaseUrl: "https://gateway.example.com/team/v1" };
  assert.equal(availableKey(config, settings), "gemini");
  assert.equal(modelSettings(config, settings).api, "custom-model");
  for (const id of [
    "api",
    "vercel",
    "openrouter",
    "trustedrouter",
    "routerlive",
    "gemini",
    "deepseek",
    "custom",
  ]) {
    const key = readKey(id, config, null, settings);
    assert.equal(key, settings[credentials(config, settings)[id].env]);
    assert(key.startsWith("synthetic-"));
  }
  assert.equal(
    readKey(
      "custom",
      { customBaseUrl: config.customBaseUrl + "/other" },
      null,
      settings,
    ),
    "",
  );
  assert(!JSON.stringify(credentials(config, settings)).includes("synthetic-"));
  assert.equal(settings.PATH, undefined);
  assert.equal(settings.CODEX_API_KEY, undefined);
  assert.equal(env.PATH, "path");
  assert(!Object.keys(env).some((name) => /_api_key$/i.test(name)));
});

test("a key you paste is used instead of the environment's", () => {
  const env = {
    OPENAI_API_KEY: "synthetic-env",
    GEMINI_API_KEY: "synthetic-env-gemini",
  };
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from("locked:" + text),
    decryptString: (data) => data.toString().slice("locked:".length),
  };
  for (const id of ["api", "google"]) {
    const model = id === "api" ? "sample-model" : "gemini-4-neon";
    const choice = { provider: id, model, preferences: "" };
    const next = saveConfig(
      {},
      { ...choice, key: "synthetic-pasted" },
      storage,
      env,
    );
    assert.equal(readKey(id, next, storage, env), "synthetic-pasted");
    assert.equal(credentials(next, env)[id].env, null);
    // Removing the pasted key goes back to the environment's.
    const removed = saveConfig(next, { ...choice, remove: true }, storage, env);
    assert.match(readKey(id, removed, storage, env), /^synthetic-env/);
    assert(credentials(removed, env)[id].env);
  }
});

test("a program launched after startup does not inherit API keys", () => {
  // Run both generations with synthetic inputs only. Exercise Node's real
  // environment inheritance, including Windows case-insensitive names.
  const env = {
    OPENAI_API_KEY: "sample",
    FreeFall_Custom_Api_Key: "sample",
    OTHER_API_KEY: "sample",
    FREEFALL_WHISPER_PORT: "9178",
  };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  const probe = `
    const { takeProviderEnvironment } = require(process.argv[1]);
    const { execFileSync } = require("node:child_process");
    const settings = takeProviderEnvironment(process.env);
    if (settings.OPENAI_API_KEY !== "sample") process.exit(1);
    const child = 'if (Object.keys(process.env).some(n => /_api_key$/i.test(n)) || process.env.FREEFALL_WHISPER_PORT !== "9178") process.exit(1)';
    execFileSync(process.execPath, ["-e", child]);
  `;
  execFileSync(
    process.execPath,
    ["-e", probe, require.resolve("../app/providers")],
    { env },
  );
});
