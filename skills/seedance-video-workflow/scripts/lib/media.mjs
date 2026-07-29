import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function isExecutable(filename) {
  try {
    await fs.access(filename, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function brewBinary(name) {
  try {
    const { stdout } = await execFileAsync("brew", ["--prefix", "ffmpeg-full"]);
    const filename = path.join(stdout.trim(), "bin", name);
    return (await isExecutable(filename)) ? filename : null;
  } catch {
    return null;
  }
}

async function commandWorks(command) {
  try {
    await execFileAsync(command, ["-version"], {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    });
    return true;
  } catch {
    return false;
  }
}

export async function resolveMediaBinaries({ required = true } = {}) {
  const ffmpegCandidates = [
    process.env.FFMPEG_BIN,
    await brewBinary("ffmpeg"),
    "ffmpeg",
  ].filter(Boolean);
  const ffprobeCandidates = [
    process.env.FFPROBE_BIN,
    await brewBinary("ffprobe"),
    "ffprobe",
  ].filter(Boolean);
  const ffmpeg = (
    await Promise.all(
      ffmpegCandidates.map(async (candidate) => [
        candidate,
        await commandWorks(candidate),
      ]),
    )
  ).find(([, works]) => works)?.[0];
  const ffprobe = (
    await Promise.all(
      ffprobeCandidates.map(async (candidate) => [
        candidate,
        await commandWorks(candidate),
      ]),
    )
  ).find(([, works]) => works)?.[0];
  if (required && (!ffmpeg || !ffprobe)) {
    throw new Error("未找到可用的 ffmpeg 和 ffprobe");
  }
  return { ffmpeg: ffmpeg || null, ffprobe: ffprobe || null };
}

export async function execMedia(command, arguments_, options = {}) {
  return execFileAsync(command, arguments_, {
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
}

export async function probeMedia(ffprobe, filename) {
  const { stdout } = await execMedia(ffprobe, [
    "-v",
    "error",
    "-show_entries",
    "format=duration,size:stream=index,codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels",
    "-of",
    "json",
    filename,
  ]);
  return JSON.parse(stdout);
}

export function hasAudioStream(probe) {
  return (probe.streams || []).some((stream) => stream.codec_type === "audio");
}
