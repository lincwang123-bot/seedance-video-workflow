import path from "node:path";
import { fileExists, readJson, writeJsonAtomic } from "./io.mjs";
import {
  execMedia,
  hasAudioStream,
  probeMedia,
  resolveMediaBinaries,
} from "./media.mjs";

function parseFaults(stderr) {
  const blackSegments = [];
  const freezeSegments = [];
  for (const line of String(stderr || "").split(/\r?\n/u)) {
    const black = line.match(
      /black_start:([0-9.]+)\s+black_end:([0-9.]+)\s+black_duration:([0-9.]+)/u,
    );
    if (black) {
      blackSegments.push({
        start: Number(black[1]),
        end: Number(black[2]),
        duration: Number(black[3]),
      });
    }
    const freeze = line.match(/freeze_start:\s*([0-9.]+)/u);
    if (freeze) freezeSegments.push({ start: Number(freeze[1]) });
  }
  return { black_segments: blackSegments, freeze_segments: freezeSegments };
}

async function visualFaultScan(ffmpeg, filename) {
  try {
    const { stderr } = await execMedia(
      ffmpeg,
      [
        "-hide_banner",
        "-nostats",
        "-i",
        filename,
        "-vf",
        "blackdetect=d=0.5:pix_th=0.10,freezedetect=n=0.003:d=1",
        "-an",
        "-f",
        "null",
        "-",
      ],
      { timeout: 10 * 60_000 },
    );
    return parseFaults(stderr);
  } catch (error) {
    return {
      ...parseFaults(error.stderr),
      scan_warning: error.killed
        ? "视觉故障扫描超时"
        : "视觉故障扫描返回非零状态",
    };
  }
}

async function auditFile({
  filename,
  expectedDuration,
  expectedAudio,
  ffmpeg,
  ffprobe,
}) {
  const result = {
    file: filename,
    exists: await fileExists(filename),
    status: "hard_reject",
    errors: [],
    warnings: [],
  };
  if (!result.exists) {
    result.errors.push("文件不存在");
    return result;
  }
  try {
    const probe = await probeMedia(ffprobe, filename);
    const video = (probe.streams || []).find(
      (stream) => stream.codec_type === "video",
    );
    if (!video) result.errors.push("没有视频流");
    const duration = Number(probe.format?.duration);
    result.duration_sec = duration;
    result.width = video?.width || null;
    result.height = video?.height || null;
    result.video_codec = video?.codec_name || null;
    result.has_audio = hasAudioStream(probe);
    if (!Number.isFinite(duration)) {
      result.errors.push("无法读取时长");
    } else if (Math.abs(duration - expectedDuration) > 1) {
      result.errors.push(
        `时长 ${duration.toFixed(3)} 秒与预期 ${expectedDuration} 秒偏差超过 1 秒`,
      );
    }
    if (expectedAudio && !result.has_audio) {
      result.warnings.push("配置要求原生声音，但文件没有音频流");
    }
    const faults = await visualFaultScan(ffmpeg, filename);
    Object.assign(result, faults);
    if (faults.black_segments.length > 0) {
      result.errors.push("检测到持续黑帧");
    }
    if (faults.freeze_segments.length > 0) {
      result.warnings.push("检测到可能的长冻结，需要视觉复核");
    }
  } catch (error) {
    result.errors.push(`无法读取媒体：${error.message}`);
  }
  result.status = result.errors.length > 0 ? "hard_reject" : "review";
  return result;
}

export async function auditProject(project, projectDir, { final = false } = {}) {
  const { ffmpeg, ffprobe } = await resolveMediaBinaries();
  const reportFile = path.join(projectDir, "audit-report.json");
  let existing = {};
  if (await fileExists(reportFile)) existing = await readJson(reportFile);
  const report = {
    ...existing,
    schema_version: "1.0",
    updated_at: new Date().toISOString(),
    mode: final ? "final" : "candidates",
    technical: [],
    semantic_status: "pending",
    unresolved_risks: existing.unresolved_risks || [],
  };

  if (final) {
    const filename = path.join(
      projectDir,
      "exports",
      `${project.project.slug}.mp4`,
    );
    report.technical.push(
      await auditFile({
        filename,
        expectedDuration: project.delivery.duration_sec,
        expectedAudio:
          project.delivery.audio_mode !== "silent" &&
          (project.delivery.audio_mode === "native-audio" ||
            project.delivery.audio_mode === "doubao-tts" ||
            Boolean(project.assets?.voiceover || project.assets?.music)),
        ffmpeg,
        ffprobe,
      }),
    );
  } else {
    const stateFile = path.join(projectDir, "generation-state.json");
    if (!(await fileExists(stateFile))) {
      throw new Error("缺少 generation-state.json，尚无候选可审计");
    }
    const state = await readJson(stateFile);
    for (const shot of project.shots) {
      const candidates = state.shots?.[shot.id]?.candidates || [];
      for (const candidate of candidates) {
        const filename = path.resolve(projectDir, candidate.output_file || "");
        const technical = await auditFile({
          filename,
          expectedDuration: shot.duration_sec,
          expectedAudio: project.delivery.audio_mode === "native-audio",
          ffmpeg,
          ffprobe,
        });
        report.technical.push({
          shot_id: shot.id,
          candidate: candidate.index,
          task_id: candidate.task_id || null,
          ...technical,
        });
      }
    }
    report.actual_submit_calls = state.actual_submit_calls || 0;
  }

  report.summary = {
    checked: report.technical.length,
    hard_reject: report.technical.filter(
      (item) => item.status === "hard_reject",
    ).length,
    needs_semantic_review: report.technical.filter(
      (item) => item.status === "review",
    ).length,
  };
  await writeJsonAtomic(reportFile, report);
  return report;
}
