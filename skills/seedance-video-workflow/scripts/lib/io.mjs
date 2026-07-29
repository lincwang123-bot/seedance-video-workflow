import fs from "node:fs/promises";
import path from "node:path";

export async function readJson(filename) {
  const source = await fs.readFile(filename, "utf8");
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new Error(`无法解析 JSON：${filename}（${error.message}）`);
  }
}

export async function writeJsonAtomic(filename, value) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  await fs.rename(temporary, filename);
}

export async function fileExists(filename) {
  try {
    const stats = await fs.stat(filename);
    return stats.isFile();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export async function ensureProjectDirectories(projectDir) {
  const directories = [
    "assets/references",
    "assets/source",
    "assets/final",
    "work/normalized",
    "work/lists",
    "exports",
  ];
  await Promise.all(
    directories.map((directory) =>
      fs.mkdir(path.join(projectDir, directory), { recursive: true }),
    ),
  );
}
