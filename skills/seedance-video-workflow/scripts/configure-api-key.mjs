#!/usr/bin/env node

import process from "node:process";
import {
  credentialStatus,
  deleteKeychain,
  DOUBAO_TTS_KEYCHAIN_SERVICE,
  SEEDANCE_KEYCHAIN_SERVICE,
  saveKeychainInteractively,
} from "./lib/credentials.mjs";

const TARGETS = {
  seedance: {
    label: "Seedance",
    service: SEEDANCE_KEYCHAIN_SERVICE,
    environment: "SEEDANCE_API_KEY / ARK_API_KEY",
  },
  tts: {
    label: "豆包 TTS",
    service: DOUBAO_TTS_KEYCHAIN_SERVICE,
    environment:
      "DOUBAO_TTS_API_KEY / VOLCENGINE_TTS_API_KEY",
  },
};

function usage() {
  console.log(`用法：
  node scripts/configure-api-key.mjs status [all|seedance|tts]
  node scripts/configure-api-key.mjs set [seedance|tts]
  node scripts/configure-api-key.mjs delete [seedance|tts]

说明：
  status  只报告两类凭据是否存在，不显示凭据内容
  set     在本地隐藏输入并保存指定凭据；默认 seedance
  delete  删除指定的本地钥匙串项目；默认 seedance`);
}

async function main() {
  const command = process.argv[2] || "status";
  const targetName = process.argv[3] || (command === "status" ? "all" : "seedance");
  if (command === "-h" || command === "--help" || command === "help") {
    usage();
    return;
  }
  if (command === "status") {
    const names =
      targetName === "all" ? Object.keys(TARGETS) : [targetName];
    for (const name of names) {
      if (!TARGETS[name]) throw new Error(`未知凭据类型：${name}`);
    }
    const statuses = Object.fromEntries(
      await Promise.all(
        names.map(async (name) => {
          const status = await credentialStatus(name);
          return [
            name,
            {
              available: status.available,
              source: status.source,
              kind: status.kind,
              keychain_service: TARGETS[name].service,
              environment: TARGETS[name].environment,
            },
          ];
        }),
      ),
    );
    console.log(
      JSON.stringify(
        {
          platform: process.platform,
          credentials: statuses,
        },
        null,
        2,
      ),
    );
    return;
  }
  if (!TARGETS[targetName]) {
    throw new Error(`未知凭据类型：${targetName}`);
  }
  const target = TARGETS[targetName];
  if (command === "set") {
    console.log(
      `接下来由 macOS 钥匙串安全提示直接读取 ${target.label} API Key，输入不会显示。`,
    );
    await saveKeychainInteractively(target.service);
    console.log(
      `已保存 ${target.label} 凭据到 macOS 钥匙串；未输出或写入项目文件。`,
    );
    return;
  }
  if (command === "delete") {
    const deleted = await deleteKeychain(target.service);
    console.log(deleted ? "已删除本地钥匙串凭据。" : "未发现可删除的钥匙串凭据。");
    return;
  }
  throw new Error(`未知命令：${command}`);
}

main().catch((error) => {
  console.error(`配置失败：${error.message}`);
  process.exitCode = 1;
});
