#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { compileDirectorPlan } from "./lib/director.mjs";
import {
  buildNarrationMaster,
  estimateTts,
  extractJsonObjects,
  synthesizeTtsSegment,
} from "./lib/doubao-tts.mjs";
import {
  hasAudioStream,
  probeMedia,
  resolveMediaBinaries,
} from "./lib/media.mjs";
import { estimateCalls, validateProject } from "./lib/schema.mjs";
import { buildTaskPayload } from "./lib/seedance.mjs";

const execFileAsync = promisify(execFile);
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

const project = {
  schema_version: "1.0",
  project: {
    slug: "test-video",
    title: "测试视频",
    created_at: "2026-07-29T00:00:00.000Z",
  },
  brief: {
    source: "inline",
    content: "山谷｜晨光进入云海｜自然本身具有秩序",
    content_type: "documentary",
    goal: "remember",
    audience: "general",
  },
  style: {
    preset: "restrained-future",
    visual_rules: [],
    negative_rules: ["人物"],
  },
  delivery: {
    duration_sec: 8,
    ratio: "16:9",
    resolution: "720p",
    fps: 30,
    language: "zh-CN",
    audio_mode: "silent",
    voice_preset: null,
    subtitles: false,
  },
  generation: {
    provider: "seedance",
    model: "doubao-seedance-2-0-260128",
    candidates_per_shot: 2,
    max_retries: 1,
    concurrency: 1,
    watermark: false,
  },
  workflow: {
    review_mode: "auto",
    paid_submission_confirmed: false,
  },
  assets: {
    voiceover: null,
    music: null,
    subtitles: null,
  },
  shots: [
    {
      id: "shot_01",
      title: "晨光建立",
      story_role: "hook",
      duration_sec: 8,
      subject: "真实山谷和云海",
      action: "晨光逐步照亮山脊",
      camera: "35mm 广角稳定缓慢前推",
      lighting: "蓝调清晨和克制暖光",
      continuity: "地貌保持稳定",
      must_have: ["真实山体"],
      reject_if: ["霓虹HUD"],
      references: [],
      prompt: "",
      selected_candidate: null,
    },
  ],
};

const temporaryDir = await fs.mkdtemp(
  path.join(os.tmpdir(), "seedance-workflow-test-"),
);
try {
  const validation = await validateProject(project, temporaryDir);
  assert.deepEqual(validation.errors, []);
  const estimate = estimateCalls(project);
  assert.equal(estimate.minimum_generation_calls, 2);
  assert.equal(estimate.theoretical_maximum_generation_calls, 3);

  const plan = compileDirectorPlan(project);
  assert.match(plan.shots[0].prompt, /真实山谷和云海/u);
  assert.match(plan.shots[0].prompt, /禁止出现/u);
  const payload = await buildTaskPayload(plan, plan.shots[0], temporaryDir);
  assert.equal(payload.model, "doubao-seedance-2-0-260128");
  assert.equal(payload.duration, 8);
  assert.equal(payload.generate_audio, false);
  assert.deepEqual(
    payload.content.map((item) => item.type),
    ["text"],
  );

  const invalid = structuredClone(project);
  invalid.shots[0].duration_sec = 3;
  const invalidResult = await validateProject(invalid, temporaryDir);
  assert.ok(
    invalidResult.errors.some((message) =>
      message.includes("4 到 15 秒"),
    ),
  );

  const leaked = structuredClone(project);
  leaked.generation.api_key = "must-not-be-here";
  const leakedResult = await validateProject(leaked, temporaryDir);
  assert.ok(
    leakedResult.errors.some((message) => message.includes("禁止保存密钥字段")),
  );

  const ttsProject = structuredClone(project);
  ttsProject.project.slug = "test-video-tts";
  ttsProject.delivery.audio_mode = "doubao-tts";
  ttsProject.narration = {
    provider: "doubao-tts",
    voice_id: "zh_male_ruyayichen_saturn_bigtts",
    speech_rate: -1,
    resource_id: "seed-tts-2.0",
    direction: "沉静自然，不要播音腔。",
    segments: [
      {
        id: "narration_01",
        start_sec: 0.5,
        text: "晨光进入山谷。",
      },
    ],
  };
  const ttsValidation = await validateProject(ttsProject, temporaryDir);
  assert.deepEqual(ttsValidation.errors, []);
  assert.equal(estimateTts(ttsProject).segment_count, 1);
  assert.equal(estimateTts(ttsProject).character_count, 7);
  const parsedObjects = extractJsonObjects(
    '{"code":0,"message":"包含 { 花括号 }"}{"code":20000000}',
  );
  assert.equal(parsedObjects.objects.length, 2);
  assert.equal(parsedObjects.remainder, "");

  const mockAudio = Buffer.from("ID3-mocked-doubao-audio");
  const streamPayload =
    `{"code":0,"data":"${mockAudio.toString("base64")}"}` +
    '{"code":20000000}';
  const mockOutput = path.join(temporaryDir, "mock-doubao.mp3");
  let requestInspected = false;
  const fetchImpl = async (_url, options) => {
    requestInspected = true;
    assert.equal(options.headers["X-Api-Key"], "test-only-key");
    const request = JSON.parse(options.body);
    assert.equal(
      request.req_params.speaker,
      "zh_male_ruyayichen_saturn_bigtts",
    );
    async function* chunks() {
      const encoded = new TextEncoder().encode(streamPayload);
      yield encoded.slice(0, 17);
      yield encoded.slice(17);
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => "mock-log-id" },
      body: chunks(),
    };
  };
  await synthesizeTtsSegment({
    segment: ttsProject.narration.segments[0],
    configuration: ttsProject.narration,
    credentials: {
      kind: "api-key",
      source: "test",
      value: "test-only-key",
    },
    outputFile: mockOutput,
    fetchImpl,
  });
  assert.equal(requestInspected, true);
  assert.deepEqual(await fs.readFile(mockOutput), mockAudio);

  const projectFile = path.join(temporaryDir, "project.json");
  await fs.writeFile(projectFile, `${JSON.stringify(project, null, 2)}\n`);
  const { stdout } = await execFileAsync(
    process.execPath,
    [path.join(SCRIPT_DIR, "workflow.mjs"), "dry-run", projectFile],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const dryRun = JSON.parse(stdout);
  assert.equal(dryRun.dry_run, true);
  assert.equal(dryRun.paid_request_submitted, false);
  assert.equal(dryRun.shots.length, 1);
  assert.equal(
    JSON.parse(
      await fs.readFile(path.join(temporaryDir, "director-plan.json"), "utf8"),
    ).shots[0].prompt.length > 20,
    true,
  );
  const ttsProjectFile = path.join(temporaryDir, "project-tts.json");
  await fs.writeFile(
    ttsProjectFile,
    `${JSON.stringify(ttsProject, null, 2)}\n`,
  );
  await assert.rejects(
    execFileAsync(
      process.execPath,
      [path.join(SCRIPT_DIR, "workflow.mjs"), "tts", ttsProjectFile],
      { maxBuffer: 4 * 1024 * 1024 },
    ),
    (error) =>
      String(error.stderr).includes(
        "已阻止付费豆包 TTS 请求",
      ),
  );

  const media = await resolveMediaBinaries({ required: false });
  if (media.ffmpeg && media.ffprobe) {
    const sourceDir = path.join(
      temporaryDir,
      "assets",
      "source",
      "shot_01",
    );
    await fs.mkdir(sourceDir, { recursive: true });
    const candidateFile = path.join(sourceDir, "candidate_01.mp4");
    await execFileAsync(
      media.ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=blue:s=854x480:d=8:r=30",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        candidateFile,
      ],
      { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
    );
    await fs.writeFile(
      path.join(temporaryDir, "generation-state.json"),
      `${JSON.stringify(
        {
          schema_version: "1.0",
          model: project.generation.model,
          actual_submit_calls: 1,
          shots: {
            shot_01: {
              candidates: [
                {
                  index: 1,
                  status: "downloaded",
                  task_id: "local-smoke-test",
                  output_file:
                    "assets/source/shot_01/candidate_01.mp4",
                },
              ],
            },
          },
        },
        null,
        2,
      )}\n`,
    );
    const { stdout: assembleStdout } = await execFileAsync(
      process.execPath,
      [path.join(SCRIPT_DIR, "workflow.mjs"), "assemble", projectFile],
      { timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const assembled = JSON.parse(assembleStdout);
    assert.equal(await fs.stat(assembled.output).then((stats) => stats.isFile()), true);
    await execFileAsync(
      process.execPath,
      [
        path.join(SCRIPT_DIR, "workflow.mjs"),
        "audit",
        projectFile,
        "--final",
      ],
      { timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const finalAudit = JSON.parse(
      await fs.readFile(path.join(temporaryDir, "audit-report.json"), "utf8"),
    );
    assert.equal(finalAudit.summary.checked, 1);
    assert.equal(finalAudit.summary.hard_reject, 0);

    const ttsSource = path.join(temporaryDir, "mock-narration-source.wav");
    await execFileAsync(
      media.ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=8",
        "-ar",
        "48000",
        "-ac",
        "2",
        ttsSource,
      ],
      { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const ttsMaster = await buildNarrationMaster({
      segments: [
        {
          start_sec: 0.5,
          output_file: path.relative(temporaryDir, ttsSource),
        },
        {
          start_sec: 2,
          output_file: path.relative(temporaryDir, ttsSource),
        },
      ],
      projectDir: temporaryDir,
      durationSec: 8,
    });
    assert.equal(await fs.stat(ttsMaster).then((stats) => stats.isFile()), true);
    await fs.writeFile(
      path.join(temporaryDir, "audio-state.json"),
      `${JSON.stringify(
        {
          schema_version: "1.0",
          provider: "doubao-tts",
          status: "ready",
          master_file:
            "assets/audio/doubao-tts/narration-master.wav",
          segments: [],
        },
        null,
        2,
      )}\n`,
    );
    await fs.writeFile(
      projectFile,
      `${JSON.stringify(ttsProject, null, 2)}\n`,
    );
    const { stdout: ttsAssembleStdout } = await execFileAsync(
      process.execPath,
      [path.join(SCRIPT_DIR, "workflow.mjs"), "assemble", projectFile],
      { timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const ttsAssembled = JSON.parse(ttsAssembleStdout);
    const ttsProbe = await probeMedia(media.ffprobe, ttsAssembled.output);
    assert.equal(hasAudioStream(ttsProbe), true);
  }

  console.log("seedance-video-workflow self-test: PASS");
} finally {
  await fs.rm(temporaryDir, { recursive: true, force: true });
}
