#!/usr/bin/env node

import path from "node:path";
import process from "node:process";
import { assembleProject } from "./lib/assemble.mjs";
import { auditProject } from "./lib/audit.mjs";
import { compileDirectorPlan } from "./lib/director.mjs";
import {
  estimateTts,
  generateDoubaoNarration,
} from "./lib/doubao-tts.mjs";
import {
  ensureProjectDirectories,
  readJson,
  writeJsonAtomic,
} from "./lib/io.mjs";
import { estimateCalls, validateProject } from "./lib/schema.mjs";
import {
  buildTaskPayload,
  refreshProjectStatus,
  renderProject,
} from "./lib/seedance.mjs";

function usage() {
  console.log(`用法：
  node scripts/workflow.mjs validate <project.json>
  node scripts/workflow.mjs estimate <project.json>
  node scripts/workflow.mjs dry-run <project.json>
  node scripts/workflow.mjs render <project.json> --confirm-submit
  node scripts/workflow.mjs tts <project.json> --confirm-submit
  node scripts/workflow.mjs status <project.json>
  node scripts/workflow.mjs audit <project.json> [--final]
  node scripts/workflow.mjs assemble <project.json>`);
}

async function loadAndValidate(projectFile) {
  const absoluteFile = path.resolve(projectFile);
  const projectDir = path.dirname(absoluteFile);
  const project = await readJson(absoluteFile);
  const validation = await validateProject(project, projectDir);
  if (validation.errors.length > 0) {
    const error = new Error(
      `项目验证失败：\n${validation.errors.map((item) => `- ${item}`).join("\n")}`,
    );
    error.validation = validation;
    throw error;
  }
  return { project, projectDir, absoluteFile, validation };
}

function printWarnings(warnings) {
  if (!warnings.length) return;
  console.log("警告：");
  warnings.forEach((warning) => console.log(`- ${warning}`));
}

async function writeDirectorPlan(project, projectDir) {
  const directorPlan = compileDirectorPlan(project);
  const filename = path.join(projectDir, "director-plan.json");
  await writeJsonAtomic(filename, directorPlan);
  return { directorPlan, filename };
}

function estimateProject(project) {
  return {
    ...estimateCalls(project),
    tts: estimateTts(project),
  };
}

async function main() {
  const [command, projectArgument, ...flags] = process.argv.slice(2);
  if (!command || ["help", "-h", "--help"].includes(command)) {
    usage();
    return;
  }
  if (!projectArgument) {
    usage();
    throw new Error("缺少 project.json 路径");
  }

  const { project, projectDir, validation } =
    await loadAndValidate(projectArgument);

  if (command === "validate") {
    console.log("项目规范验证通过。");
    printWarnings(validation.warnings);
    return;
  }

  if (command === "estimate") {
    console.log(JSON.stringify(estimateProject(project), null, 2));
    printWarnings(validation.warnings);
    return;
  }

  if (command === "dry-run") {
    const { directorPlan, filename } = await writeDirectorPlan(
      project,
      projectDir,
    );
    const shots = [];
    for (const shot of directorPlan.shots) {
      const payload = await buildTaskPayload(directorPlan, shot, projectDir);
      shots.push({
        id: shot.id,
        title: shot.title,
        duration_sec: shot.duration_sec,
        references: (shot.references || []).map((reference) => ({
          type: reference.type,
          role: reference.role,
          path: reference.path,
        })),
        payload: {
          model: payload.model,
          ratio: payload.ratio,
          resolution: payload.resolution,
          duration: payload.duration,
          generate_audio: payload.generate_audio,
          watermark: payload.watermark,
          content_types: payload.content.map((item) => item.type),
        },
        prompt: shot.prompt,
      });
    }
    console.log(
      JSON.stringify(
        {
          dry_run: true,
          paid_request_submitted: false,
          director_plan: filename,
          estimate: estimateProject(directorPlan),
          shots,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "render") {
    if (!flags.includes("--confirm-submit")) {
      throw new Error(
        "缺少 --confirm-submit，已阻止付费 Seedance 任务提交",
      );
    }
    await ensureProjectDirectories(projectDir);
    const { directorPlan, filename } = await writeDirectorPlan(
      project,
      projectDir,
    );
    console.log(`导演方案：${filename}`);
    const result = await renderProject(directorPlan, projectDir);
    console.log(
      JSON.stringify(
        {
          actual_submit_calls: result.state.actual_submit_calls,
          failures: result.failures,
        },
        null,
        2,
      ),
    );
    if (result.failures.length > 0) process.exitCode = 2;
    return;
  }

  if (command === "tts") {
    if (!flags.includes("--confirm-submit")) {
      throw new Error(
        "缺少 --confirm-submit，已阻止付费豆包 TTS 请求",
      );
    }
    await ensureProjectDirectories(projectDir);
    const state = await generateDoubaoNarration(project, projectDir);
    console.log(
      JSON.stringify(
        {
          provider: state.provider,
          status: state.status,
          voice_id: state.voice_id,
          segment_count: state.segments.length,
          master_file: state.master_file,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "status") {
    const state = await refreshProjectStatus(projectDir);
    const summary = {};
    for (const [shotId, shotState] of Object.entries(state.shots || {})) {
      summary[shotId] = (shotState.candidates || []).map((candidate) => ({
        candidate: candidate.index,
        status: candidate.status,
        task_id: candidate.task_id,
        output_file: candidate.output_file,
      }));
    }
    console.log(
      JSON.stringify(
        {
          actual_submit_calls: state.actual_submit_calls,
          shots: summary,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "audit") {
    const report = await auditProject(project, projectDir, {
      final: flags.includes("--final"),
    });
    console.log(JSON.stringify(report.summary, null, 2));
    console.log(`审计报告：${path.join(projectDir, "audit-report.json")}`);
    return;
  }

  if (command === "assemble") {
    const result = await assembleProject(project, projectDir);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  usage();
  throw new Error(`未知命令：${command}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
