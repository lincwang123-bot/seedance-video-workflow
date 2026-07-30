import os from "node:os";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const SEEDANCE_KEYCHAIN_SERVICE = "seedance-video-workflow";
export const DOUBAO_TTS_KEYCHAIN_SERVICE =
  "seedance-video-workflow.doubao-tts";
export const KEYCHAIN_SERVICE = SEEDANCE_KEYCHAIN_SERVICE;

async function readKeychain(service) {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync("security", [
      "find-generic-password",
      "-s",
      service,
      "-a",
      os.userInfo().username,
      "-w",
    ]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function resolveApiKey() {
  const environmentKey = (
    process.env.SEEDANCE_API_KEY ||
    process.env.ARK_API_KEY ||
    ""
  ).trim();
  if (environmentKey) {
    return { source: "environment", value: environmentKey };
  }
  const keychainKey = await readKeychain(SEEDANCE_KEYCHAIN_SERVICE);
  if (keychainKey) {
    return { source: "macos-keychain", value: keychainKey };
  }
  return null;
}

export async function resolveDoubaoTtsCredentials() {
  const appId = (
    process.env.DOUBAO_TTS_APP_ID ||
    process.env.VOLCENGINE_TTS_APP_ID ||
    ""
  ).trim();
  const accessToken = (
    process.env.DOUBAO_TTS_ACCESS_TOKEN ||
    process.env.VOLCENGINE_TTS_ACCESS_TOKEN ||
    ""
  ).trim();
  if (appId && accessToken) {
    return {
      kind: "app-token",
      source: "environment",
      appId,
      accessToken,
    };
  }
  const environmentKey = (
    process.env.DOUBAO_TTS_API_KEY ||
    process.env.VOLCENGINE_TTS_API_KEY ||
    ""
  ).trim();
  if (environmentKey) {
    return {
      kind: "api-key",
      source: "environment",
      value: environmentKey,
    };
  }
  const keychainKey = await readKeychain(DOUBAO_TTS_KEYCHAIN_SERVICE);
  if (keychainKey) {
    return {
      kind: "api-key",
      source: "macos-keychain",
      value: keychainKey,
    };
  }
  return null;
}

export async function credentialStatus(target = "seedance") {
  const credential =
    target === "tts"
      ? await resolveDoubaoTtsCredentials()
      : await resolveApiKey();
  return {
    available: Boolean(credential),
    source: credential?.source || null,
    kind: credential?.kind || (credential ? "api-key" : null),
    platform: process.platform,
  };
}

export async function saveKeychainInteractively(
  service = SEEDANCE_KEYCHAIN_SERVICE,
) {
  if (process.platform !== "darwin") {
    throw new Error("当前系统不是 macOS，请改用对应的环境变量");
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("需要在本地交互式终端中运行");
  }
  await new Promise((resolve, reject) => {
    const child = spawn(
      "security",
      [
      "add-generic-password",
      "-U",
      "-s",
      service,
      "-a",
      os.userInfo().username,
      "-w",
      ],
      { stdio: "inherit" },
    );
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            signal
              ? `钥匙串命令被信号 ${signal} 终止`
              : `钥匙串命令退出码 ${code}`,
          ),
        );
      }
    });
  });
}

export async function deleteKeychain(
  service = SEEDANCE_KEYCHAIN_SERVICE,
) {
  if (process.platform !== "darwin") return false;
  try {
    await execFileAsync("security", [
      "delete-generic-password",
      "-s",
      service,
      "-a",
      os.userInfo().username,
    ]);
    return true;
  } catch {
    return false;
  }
}
