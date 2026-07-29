#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { compileDirectorPlan } from "./lib/director.mjs";
import { resolveMediaBinaries } from "./lib/media.mjs";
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
  }

  console.log("seedance-video-workflow self-test: PASS");
} finally {
  await fs.rm(temporaryDir, { recursive: true, force: true });
}
