import fs from "node:fs/promises";
import path from "node:path";
import { fileExists, readJson } from "./io.mjs";
import {
  execMedia,
  hasAudioStream,
  probeMedia,
  resolveMediaBinaries,
} from "./media.mjs";

const DIMENSIONS = {
  "480p": {
    "16:9": [854, 480],
    "9:16": [480, 854],
    "1:1": [480, 480],
  },
  "720p": {
    "16:9": [1280, 720],
    "9:16": [720, 1280],
    "1:1": [720, 720],
  },
  "1080p": {
    "16:9": [1920, 1080],
    "9:16": [1080, 1920],
    "1:1": [1080, 1080],
  },
};

function escapeConcatPath(filename) {
  return filename.replaceAll("'", "'\\''");
}

function escapeFilterPath(filename) {
  return filename
    .replaceAll("\\", "\\\\")
    .replaceAll(":", "\\:")
    .replaceAll("'", "\\'");
}

function assetPath(projectDir, value) {
  if (!value) return null;
  return path.isAbsolute(value) ? value : path.resolve(projectDir, value);
}

async function resolveVoiceover(project, projectDir) {
  if (project.delivery.audio_mode !== "doubao-tts") {
    return assetPath(projectDir, project.assets?.voiceover);
  }
  const stateFile = path.join(projectDir, "audio-state.json");
  if (!(await fileExists(stateFile))) {
    throw new Error(
      "尚未生成豆包 TTS 旁白，请先运行 workflow.mjs tts <project.json> --confirm-submit",
    );
  }
  const state = await readJson(stateFile);
  if (state.status !== "ready" || !state.master_file) {
    throw new Error("豆包 TTS 旁白尚未完成，请重新运行 tts 命令续跑");
  }
  return assetPath(projectDir, state.master_file);
}

async function chooseCandidates(project, projectDir) {
  const state = await readJson(path.join(projectDir, "generation-state.json"));
  const selected = [];
  for (const shot of project.shots) {
    const candidates = state.shots?.[shot.id]?.candidates || [];
    const requested = Number(shot.selected_candidate || 0);
    const candidate =
      candidates.find(
        (item) =>
          requested > 0 &&
          item.index === requested &&
          item.status === "downloaded",
      ) || candidates.find((item) => item.status === "downloaded");
    if (!candidate) {
      throw new Error(`${shot.id} 没有可用于合成的已下载候选`);
    }
    const filename = path.resolve(projectDir, candidate.output_file);
    if (!(await fileExists(filename))) {
      throw new Error(`${shot.id} 候选文件不存在：${candidate.output_file}`);
    }
    selected.push({ shot, candidate, filename });
  }
  return selected;
}

async function normalizeClip({
  ffmpeg,
  ffprobe,
  source,
  destination,
  duration,
  width,
  height,
  fps,
  preserveAudio,
}) {
  const probe = await probeMedia(ffprobe, source);
  const hasAudio = hasAudioStream(probe);
  const baseArguments = [
    "-hide_banner",
    "-loglevel",
    "warning",
    "-y",
    "-i",
    source,
  ];
  if (preserveAudio && !hasAudio) {
    baseArguments.push(
      "-f",
      "lavfi",
      "-t",
      String(duration),
      "-i",
      "anullsrc=r=48000:cl=stereo",
    );
  }
  baseArguments.push(
    "-map",
    "0:v:0",
    "-vf",
    `fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},setsar=1,trim=duration=${duration},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${duration}`,
    "-t",
    String(duration),
    "-r",
    String(fps),
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
  );
  if (preserveAudio) {
    baseArguments.push(
      "-map",
      hasAudio ? "0:a:0" : "1:a:0",
      "-af",
      `aresample=48000,apad,atrim=0:${duration}`,
      "-c:a",
      "aac",
      "-b:a",
      "192k",
    );
  } else {
    baseArguments.push("-an");
  }
  baseArguments.push("-movflags", "+faststart", destination);
  await execMedia(ffmpeg, baseArguments, { timeout: 30 * 60_000 });
}

export async function assembleProject(project, projectDir) {
  const { ffmpeg, ffprobe } = await resolveMediaBinaries();
  const selected = await chooseCandidates(project, projectDir);
  const [width, height] =
    DIMENSIONS[project.delivery.resolution][project.delivery.ratio];
  const fps = Number(project.delivery.fps || 30);
  const normalizedDir = path.join(projectDir, "work", "normalized");
  const listDir = path.join(projectDir, "work", "lists");
  const exportsDir = path.join(projectDir, "exports");
  await fs.mkdir(normalizedDir, { recursive: true });
  await fs.mkdir(listDir, { recursive: true });
  await fs.mkdir(exportsDir, { recursive: true });

  const normalizedFiles = [];
  const preserveNativeAudio = project.delivery.audio_mode === "native-audio";
  for (const item of selected) {
    const destination = path.join(normalizedDir, `${item.shot.id}.mp4`);
    await normalizeClip({
      ffmpeg,
      ffprobe,
      source: item.filename,
      destination,
      duration: item.shot.duration_sec,
      width,
      height,
      fps,
      preserveAudio: preserveNativeAudio,
    });
    normalizedFiles.push(destination);
  }

  const concatList = path.join(listDir, "concat.txt");
  await fs.writeFile(
    concatList,
    `${normalizedFiles
      .map((filename) => `file '${escapeConcatPath(filename)}'`)
      .join("\n")}\n`,
  );
  const baseMaster = path.join(projectDir, "work", "base-master.mp4");
  await execMedia(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatList,
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      baseMaster,
    ],
    { timeout: 30 * 60_000 },
  );

  const voiceover = await resolveVoiceover(project, projectDir);
  const music = assetPath(projectDir, project.assets?.music);
  const subtitles = assetPath(projectDir, project.assets?.subtitles);
  for (const [label, filename] of [
    ["旁白", voiceover],
    ["音乐", music],
    ["字幕", subtitles],
  ]) {
    if (filename && !(await fileExists(filename))) {
      throw new Error(`${label}文件不存在：${filename}`);
    }
  }

  const output = path.join(exportsDir, `${project.project.slug}.mp4`);
  const arguments_ = [
    "-hide_banner",
    "-loglevel",
    "warning",
    "-y",
    "-i",
    baseMaster,
  ];
  if (voiceover) arguments_.push("-i", voiceover);
  if (music) arguments_.push("-stream_loop", "-1", "-i", music);

  const subtitleFilter = subtitles
    ? `subtitles=filename='${escapeFilterPath(subtitles)}'`
    : null;
  const hasExternalAudio =
    ["doubao-tts", "external-audio", "post-audio"].includes(
      project.delivery.audio_mode,
    ) && (voiceover || music);
  if (hasExternalAudio && voiceover && music) {
    arguments_.push(
      "-filter_complex",
      `[1:a]aresample=48000,apad,volume=1.0[voice];[2:a]aresample=48000,volume=0.22[bgm];[bgm][voice]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[aout]`,
      "-map",
      "0:v:0",
      "-map",
      "[aout]",
    );
  } else if (hasExternalAudio && voiceover) {
    arguments_.push("-map", "0:v:0", "-map", "1:a:0");
  } else if (hasExternalAudio && music) {
    arguments_.push("-map", "0:v:0", "-map", "1:a:0");
  } else if (preserveNativeAudio) {
    arguments_.push("-map", "0:v:0", "-map", "0:a:0?");
  } else {
    arguments_.push("-map", "0:v:0");
  }

  if (subtitleFilter) {
    arguments_.push(
      "-vf",
      subtitleFilter,
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "18",
    );
  } else {
    arguments_.push("-c:v", "copy");
  }
  if (hasExternalAudio) {
    arguments_.push(
      "-t",
      String(project.delivery.duration_sec),
      "-c:a",
      "aac",
      "-b:a",
      "256k",
    );
  } else if (preserveNativeAudio) {
    arguments_.push("-c:a", "copy");
  } else {
    arguments_.push("-an");
  }
  arguments_.push("-movflags", "+faststart", output);
  await execMedia(ffmpeg, arguments_, { timeout: 30 * 60_000 });

  return {
    output,
    width,
    height,
    fps,
    selected: selected.map((item) => ({
      shot_id: item.shot.id,
      candidate: item.candidate.index,
      source: item.candidate.output_file,
    })),
    warnings: [
      ...(["external-audio", "post-audio"].includes(
        project.delivery.audio_mode,
      ) &&
      !voiceover &&
      !music
        ? ["未提供后期旁白或音乐，成片为无声版本"]
        : []),
      ...(project.delivery.subtitles && !subtitles
        ? ["项目要求字幕但未提供字幕文件，成片未烧录字幕"]
        : []),
    ],
  };
}
