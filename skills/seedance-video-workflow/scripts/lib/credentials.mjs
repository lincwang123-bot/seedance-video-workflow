import os from "node:os";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const KEYCHAIN_SERVICE = "seedance-video-workflow";

async function readKeychain() {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync("security", [
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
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
  const keychainKey = await readKeychain();
  if (keychainKey) {
    return { source: "macos-keychain", value: keychainKey };
  }
  return null;
}

export async function credentialStatus() {
  const credential = await resolveApiKey();
  return {
    available: Boolean(credential),
    source: credential?.source || null,
    platform: process.platform,
  };
}

export async function saveKeychainInteractively() {
  if (process.platform !== "darwin") {
    throw new Error("当前系统不是 macOS，请改用 SEEDANCE_API_KEY 环境变量");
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
      KEYCHAIN_SERVICE,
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

export async function deleteKeychain() {
  if (process.platform !== "darwin") return false;
  try {
    await execFileAsync("security", [
      "delete-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      os.userInfo().username,
    ]);
    return true;
  } catch {
    return false;
  }
}
