import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveDoubaoTtsCredentials } from "./credentials.mjs";
import { fileExists, readJson, writeJsonAtomic } from "./io.mjs";
import { execMedia, resolveMediaBinaries } from "./media.mjs";

export const DOUBAO_TTS_ENDPOINT =
  "https://openspeech.bytedance.com/api/v3/tts/unidirectional";
export const DEFAULT_TTS_RESOURCE_ID = "seed-tts-2.0";
export const DEFAULT_TTS_VOICE_ID =
  "zh_male_ruyayichen_saturn_bigtts";

export function extractJsonObjects(buffer) {
  const objects = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let consumed = 0;

  for (let index = 0; index < buffer.length; index += 1) {
    const character = buffer[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }
    if (character === '"') {
      inString = true;
    } else if (character === "{") {
      if (depth === 0) start = index;
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        objects.push(buffer.slice(start, index + 1));
        consumed = index + 1;
        start = -1;
      }
    }
  }

  return {
    objects,
    remainder: consumed > 0 ? buffer.slice(consumed) : buffer,
  };
}

function buildHeaders(credentials, resourceId) {
  const headers = {
    "Content-Type": "application/json",
    "X-Api-Resource-Id": resourceId,
    "X-Api-Request-Id": randomUUID(),
  };
  if (credentials.kind === "app-token") {
    headers["X-Api-App-Key"] = credentials.appId;
    headers["X-Api-App-Id"] = credentials.appId;
    headers["X-Api-Access-Key"] = credentials.accessToken;
    headers.Authorization = `Bearer;${credentials.accessToken}`;
  } else {
    headers["X-Api-Key"] = credentials.value;
  }
  return headers;
}

export function buildTtsRequest(segment, configuration) {
  const contextTexts = [
    String(configuration.direction || "").trim(),
    String(configuration.full_context || "").trim(),
  ].filter(Boolean);
  return {
    user: {
      uid: String(configuration.uid || "seedance-video-workflow"),
    },
    req_params: {
      text: segment.text,
      speaker: configuration.voice_id || DEFAULT_TTS_VOICE_ID,
      audio_params: {
        format: "mp3",
        sample_rate: 24000,
        bit_rate: 128000,
        speech_rate: Number(configuration.speech_rate ?? -1),
      },
      additions: JSON.stringify({
        explicit_language: "zh",
        disable_markdown_filter: true,
        context_texts: contextTexts,
      }),
    },
  };
}

export async function synthesizeTtsSegment({
  segment,
  configuration,
  credentials,
  outputFile,
  fetchImpl = fetch,
}) {
  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  const temporaryFile = `${outputFile}.partial`;
  await fs.rm(temporaryFile, { force: true });

  const resourceId =
    configuration.resource_id || DEFAULT_TTS_RESOURCE_ID;
  const response = await fetchImpl(DOUBAO_TTS_ENDPOINT, {
    method: "POST",
    headers: buildHeaders(credentials, resourceId),
    body: JSON.stringify(buildTtsRequest(segment, configuration)),
    signal: AbortSignal.timeout(90_000),
  });
  const logId = response.headers?.get?.("x-tt-logid") || "未返回";
  if (!response.ok || !response.body) {
    throw new Error(
      `${segment.id} 豆包 TTS 请求失败：HTTP ${response.status}，logid=${logId}`,
    );
  }

  const decoder = new TextDecoder();
  const audioChunks = [];
  let jsonBuffer = "";
  let terminalSeen = false;

  for await (const chunk of response.body) {
    jsonBuffer += decoder.decode(chunk, { stream: true });
    const parsed = extractJsonObjects(jsonBuffer);
    jsonBuffer = parsed.remainder;
    for (const rawObject of parsed.objects) {
      const message = JSON.parse(rawObject);
      if (message.code === 0 && message.data) {
        audioChunks.push(Buffer.from(message.data, "base64"));
      } else if (message.code === 20000000) {
        terminalSeen = true;
      } else if (message.code !== 0 && message.code !== undefined) {
        throw new Error(
          `${segment.id} 豆包 TTS 合成失败：code=${message.code}，message=${message.message || "未知"}，logid=${logId}`,
        );
      }
    }
  }

  jsonBuffer += decoder.decode();
  const finalParsed = extractJsonObjects(jsonBuffer);
  for (const rawObject of finalParsed.objects) {
    const message = JSON.parse(rawObject);
    if (message.code === 0 && message.data) {
      audioChunks.push(Buffer.from(message.data, "base64"));
    } else if (message.code === 20000000) {
      terminalSeen = true;
    } else if (message.code !== 0 && message.code !== undefined) {
      throw new Error(
        `${segment.id} 豆包 TTS 合成失败：code=${message.code}，message=${message.message || "未知"}，logid=${logId}`,
      );
    }
  }
  if (finalParsed.remainder.trim()) {
    throw new Error(`${segment.id} 收到不完整的豆包 TTS JSON 流`);
  }

  const audio = Buffer.concat(audioChunks);
  if (!terminalSeen || audio.length === 0) {
    throw new Error(
      `${segment.id} 未收到完整豆包 TTS 音频：${audio.length} bytes，logid=${logId}`,
    );
  }
  await fs.writeFile(temporaryFile, audio, { flag: "wx" });
  await fs.rm(outputFile, { force: true });
  await fs.rename(temporaryFile, outputFile);
  return {
    output_file: outputFile,
    audio_bytes: audio.length,
    log_id: logId,
  };
}

function normalizedSegments(project) {
  const narration = project.narration || {};
  const configured = Array.isArray(narration.segments)
    ? narration.segments
    : [];
  if (configured.length > 0) {
    return configured.map((segment, index) => ({
      id: String(segment.id || `narration_${String(index + 1).padStart(2, "0")}`),
      start_sec: Number(segment.start_sec ?? 0),
      text: String(segment.text || "").trim(),
    }));
  }
  return [
    {
      id: "narration_master",
      start_sec: Number(narration.start_sec ?? 0),
      text: String(narration.text || "").trim(),
    },
  ];
}

function segmentFingerprint(segment, configuration) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        text: segment.text,
        start_sec: segment.start_sec,
        voice_id: configuration.voice_id,
        speech_rate: configuration.speech_rate,
        resource_id: configuration.resource_id,
        direction: configuration.direction,
      }),
    )
    .digest("hex");
}

export async function buildNarrationMaster({
  segments,
  projectDir,
  durationSec,
}) {
  const { ffmpeg } = await resolveMediaBinaries();
  const outputFile = path.join(
    projectDir,
    "assets",
    "audio",
    "doubao-tts",
    "narration-master.wav",
  );
  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  const arguments_ = [
    "-hide_banner",
    "-loglevel",
    "warning",
    "-y",
  ];
  for (const segment of segments) {
    arguments_.push("-i", path.resolve(projectDir, segment.output_file));
  }
  const delayed = segments.map((segment, index) => {
    const milliseconds = Math.round(segment.start_sec * 1000);
    return `[${index}:a]aresample=48000,adelay=${milliseconds}:all=1[a${index}]`;
  });
  const labels = segments.map((_, index) => `[a${index}]`).join("");
  const mixed =
    segments.length === 1
      ? `${labels}apad=whole_dur=${durationSec},atrim=0:${durationSec}[aout]`
      : `${labels}amix=inputs=${segments.length}:duration=longest:normalize=0,alimiter=limit=0.95,apad=whole_dur=${durationSec},atrim=0:${durationSec}[aout]`;
  arguments_.push(
    "-filter_complex",
    `${delayed.join(";")};${mixed}`,
    "-map",
    "[aout]",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-c:a",
    "pcm_s16le",
    outputFile,
  );
  await execMedia(ffmpeg, arguments_, { timeout: 10 * 60_000 });
  return outputFile;
}

export function estimateTts(project) {
  if (project.delivery?.audio_mode !== "doubao-tts") {
    return {
      enabled: false,
      provider: null,
      segment_count: 0,
      character_count: 0,
    };
  }
  const segments = normalizedSegments(project);
  return {
    enabled: true,
    provider: "doubao-tts",
    segment_count: segments.length,
    character_count: segments.reduce(
      (total, segment) => total + segment.text.length,
      0,
    ),
    voice_id:
      project.narration?.voice_id || DEFAULT_TTS_VOICE_ID,
    resource_id:
      project.narration?.resource_id || DEFAULT_TTS_RESOURCE_ID,
  };
}

export async function generateDoubaoNarration(project, projectDir) {
  if (project.delivery?.audio_mode !== "doubao-tts") {
    throw new Error("当前项目没有选择 doubao-tts 声音模式");
  }
  const credentials = await resolveDoubaoTtsCredentials();
  if (!credentials) {
    throw new Error(
      "未找到豆包 TTS 凭据。请运行 configure-api-key.mjs set tts，或设置 VOLCENGINE_TTS_API_KEY",
    );
  }

  const narration = project.narration || {};
  const segments = normalizedSegments(project);
  const configuration = {
    voice_id: narration.voice_id || DEFAULT_TTS_VOICE_ID,
    speech_rate: Number(narration.speech_rate ?? -1),
    resource_id:
      narration.resource_id ||
      process.env.DOUBAO_TTS_RESOURCE_ID ||
      process.env.VOLCENGINE_TTS_RESOURCE_ID ||
      DEFAULT_TTS_RESOURCE_ID,
    direction: String(narration.direction || "").trim(),
    full_context: segments.map((segment) => segment.text).join("\n"),
  };
  const stateFile = path.join(projectDir, "audio-state.json");
  let previous = {};
  if (await fileExists(stateFile)) previous = await readJson(stateFile);
  const previousById = new Map(
    (previous.segments || []).map((segment) => [segment.id, segment]),
  );
  const generated = [];

  for (const segment of segments) {
    const safeId = segment.id.replaceAll(/[^a-zA-Z0-9_-]/gu, "-");
    const outputFile = path.join(
      projectDir,
      "assets",
      "audio",
      "doubao-tts",
      `${safeId}.mp3`,
    );
    const fingerprint = segmentFingerprint(segment, configuration);
    const existing = previousById.get(segment.id);
    if (
      existing?.fingerprint === fingerprint &&
      existing.output_file &&
      (await fileExists(path.resolve(projectDir, existing.output_file)))
    ) {
      generated.push(existing);
      continue;
    }
    const result = await synthesizeTtsSegment({
      segment,
      configuration,
      credentials,
      outputFile,
    });
    generated.push({
      ...segment,
      fingerprint,
      output_file: path.relative(projectDir, result.output_file),
      audio_bytes: result.audio_bytes,
      generated_at: new Date().toISOString(),
    });
    await writeJsonAtomic(stateFile, {
      schema_version: "1.0",
      provider: "doubao-tts",
      voice_id: configuration.voice_id,
      speech_rate: configuration.speech_rate,
      resource_id: configuration.resource_id,
      status: "generating",
      segments: generated,
    });
  }

  const masterFile = await buildNarrationMaster({
    segments: generated,
    projectDir,
    durationSec: Number(project.delivery.duration_sec),
  });
  const state = {
    schema_version: "1.0",
    provider: "doubao-tts",
    voice_id: configuration.voice_id,
    speech_rate: configuration.speech_rate,
    resource_id: configuration.resource_id,
    status: "ready",
    master_file: path.relative(projectDir, masterFile),
    generated_at: new Date().toISOString(),
    segments: generated,
  };
  await writeJsonAtomic(stateFile, state);
  return state;
}
