#!/usr/bin/env node

import process from "node:process";
import {
  credentialStatus,
  deleteKeychain,
  KEYCHAIN_SERVICE,
  saveKeychainInteractively,
} from "./lib/credentials.mjs";

function usage() {
  console.log(`用法：
  node scripts/configure-api-key.mjs status
  node scripts/configure-api-key.mjs set
  node scripts/configure-api-key.mjs delete

说明：
  status  只报告凭据是否存在，不显示凭据内容
  set     在本地隐藏输入并保存到 macOS 钥匙串
  delete  删除本 Skill 保存的钥匙串项目`);
}

async function main() {
  const command = process.argv[2] || "status";
  if (command === "-h" || command === "--help" || command === "help") {
    usage();
    return;
  }
  if (command === "status") {
    const status = await credentialStatus();
    console.log(
      JSON.stringify(
        {
          available: status.available,
          source: status.source,
          platform: status.platform,
          keychain_service: KEYCHAIN_SERVICE,
        },
        null,
        2,
      ),
    );
    return;
  }
  if (command === "set") {
    console.log("接下来由 macOS 钥匙串安全提示直接读取 API Key，输入不会显示。");
    await saveKeychainInteractively();
    console.log("已保存到 macOS 钥匙串；未输出或写入项目文件。");
    return;
  }
  if (command === "delete") {
    const deleted = await deleteKeychain();
    console.log(deleted ? "已删除本地钥匙串凭据。" : "未发现可删除的钥匙串凭据。");
    return;
  }
  throw new Error(`未知命令：${command}`);
}

main().catch((error) => {
  console.error(`配置失败：${error.message}`);
  process.exitCode = 1;
});
