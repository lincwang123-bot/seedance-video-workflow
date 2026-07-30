import path from "node:path";
import { fileExists } from "./io.mjs";

const ALLOWED_RATIOS = new Set(["9:16", "16:9", "1:1"]);
const ALLOWED_RESOLUTIONS = new Set(["480p", "720p", "1080p"]);
const ALLOWED_AUDIO_MODES = new Set([
  "doubao-tts",
  "native-audio",
  "external-audio",
  "post-audio",
  "silent",
]);
const ALLOWED_REVIEW_MODES = new Set([
  "auto",
  "plan-review",
  "shot-review",
]);
const SECRET_FIELD = /(api.?key|access.?key|secret|password|token)/iu;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function findSecretFields(value, prefix = "") {
  const matches = [];
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      matches.push(...findSecretFields(item, `${prefix}[${index}]`));
    });
    return matches;
  }
  if (!isObject(value)) return matches;
  for (const [key, child] of Object.entries(value)) {
    const childPath = prefix ? `${prefix}.${key}` : key;
    if (SECRET_FIELD.test(key)) matches.push(childPath);
    matches.push(...findSecretFields(child, childPath));
  }
  return matches;
}

export async function validateProject(project, projectDir) {
  const errors = [];
  const warnings = [];

  if (!isObject(project)) {
    return { errors: ["项目根节点必须是 JSON 对象"], warnings };
  }
  if (project.schema_version !== "1.0") {
    errors.push('schema_version 必须为 "1.0"');
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(project.project?.slug || "")) {
    errors.push("project.slug 只允许小写字母、数字和短横线");
  }
  if (!String(project.brief?.content || "").trim()) {
    errors.push("brief.content 不能为空");
  }
  if (!ALLOWED_RATIOS.has(project.delivery?.ratio)) {
    errors.push("delivery.ratio 必须是 9:16、16:9 或 1:1");
  }
  if (!ALLOWED_RESOLUTIONS.has(project.delivery?.resolution)) {
    errors.push("delivery.resolution 必须是 480p、720p 或 1080p");
  }
  if (!ALLOWED_AUDIO_MODES.has(project.delivery?.audio_mode)) {
    errors.push(
      "delivery.audio_mode 必须是 doubao-tts、native-audio、external-audio 或 silent",
    );
  }
  if (!ALLOWED_REVIEW_MODES.has(project.workflow?.review_mode)) {
    errors.push(
      "workflow.review_mode 必须是 auto、plan-review 或 shot-review",
    );
  }

  const targetDuration = Number(project.delivery?.duration_sec);
  if (!Number.isFinite(targetDuration) || targetDuration < 4) {
    errors.push("delivery.duration_sec 必须是至少 4 秒的数字");
  }

  if (project.delivery?.audio_mode === "doubao-tts") {
    if (!isObject(project.narration)) {
      errors.push("doubao-tts 模式必须提供 narration 配置");
    } else {
      if (
        project.narration.provider !== undefined &&
        project.narration.provider !== "doubao-tts"
      ) {
        errors.push('narration.provider 必须是 "doubao-tts"');
      }
      const narrationSegments = Array.isArray(project.narration.segments)
        ? project.narration.segments
        : [];
      const narrationText = String(project.narration.text || "").trim();
      if (narrationSegments.length === 0 && !narrationText) {
        errors.push("narration.text 或 narration.segments 至少提供一个");
      }
      if (narrationSegments.length > 20) {
        errors.push("narration.segments 最多允许 20 段");
      }
      if (narrationSegments.length === 0 && narrationText) {
        const start = Number(project.narration.start_sec ?? 0);
        if (
          !Number.isFinite(start) ||
          start < 0 ||
          (Number.isFinite(targetDuration) && start >= targetDuration)
        ) {
          errors.push("narration.start_sec 必须位于成片时长内");
        }
      }
      const narrationIds = new Set();
      for (const [index, segment] of narrationSegments.entries()) {
        const label = `narration.segments[${index}]`;
        if (
          segment.id &&
          !/^[a-zA-Z0-9_-]+$/u.test(String(segment.id))
        ) {
          errors.push(`${label}.id 只允许字母、数字、短横线和下划线`);
        }
        const segmentId =
          String(segment.id || `narration_${index + 1}`);
        if (narrationIds.has(segmentId)) {
          errors.push(`${label}.id 重复：${segmentId}`);
        }
        narrationIds.add(segmentId);
        const start = Number(segment.start_sec ?? 0);
        if (
          !Number.isFinite(start) ||
          start < 0 ||
          (Number.isFinite(targetDuration) && start >= targetDuration)
        ) {
          errors.push(`${label}.start_sec 必须位于成片时长内`);
        }
        if (!String(segment.text || "").trim()) {
          errors.push(`${label}.text 不能为空`);
        }
      }
      if (
        project.narration.voice_id !== undefined &&
        !String(project.narration.voice_id).trim()
      ) {
        errors.push("narration.voice_id 不能为空");
      }
      const speechRate = Number(project.narration.speech_rate ?? -1);
      if (
        !Number.isFinite(speechRate) ||
        speechRate < -50 ||
        speechRate > 100
      ) {
        errors.push("narration.speech_rate 必须在 -50 到 100 之间");
      }
    }
  }

  const candidates = Number(project.generation?.candidates_per_shot);
  if (!Number.isInteger(candidates) || candidates < 1 || candidates > 3) {
    errors.push("generation.candidates_per_shot 必须是 1 到 3 的整数");
  }
  const retries = Number(project.generation?.max_retries);
  if (!Number.isInteger(retries) || retries < 0 || retries > 2) {
    errors.push("generation.max_retries 必须是 0 到 2 的整数");
  }
  const concurrency = Number(project.generation?.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 3) {
    errors.push("generation.concurrency 必须是 1 到 3 的整数");
  }

  if (!Array.isArray(project.shots) || project.shots.length === 0) {
    errors.push("shots 必须包含至少一个镜头");
  } else {
    const ids = new Set();
    let sum = 0;
    for (const [index, shot] of project.shots.entries()) {
      const label = `shots[${index}]`;
      if (!/^shot_\d{2,3}$/u.test(shot.id || "")) {
        errors.push(`${label}.id 必须类似 shot_01`);
      } else if (ids.has(shot.id)) {
        errors.push(`${label}.id 重复：${shot.id}`);
      } else {
        ids.add(shot.id);
      }
      const duration = Number(shot.duration_sec);
      if (!Number.isFinite(duration) || duration < 4 || duration > 15) {
        errors.push(`${label}.duration_sec 必须在 4 到 15 秒之间`);
      } else {
        sum += duration;
      }
      if (!String(shot.subject || "").trim()) {
        errors.push(`${label}.subject 不能为空`);
      }
      if (!String(shot.action || "").trim()) {
        errors.push(`${label}.action 不能为空`);
      }
      if (!String(shot.camera || "").trim()) {
        errors.push(`${label}.camera 不能为空`);
      }
      if (shot.references && !Array.isArray(shot.references)) {
        errors.push(`${label}.references 必须是数组`);
      }
      for (const reference of shot.references || []) {
        if (!["image", "video"].includes(reference.type)) {
          errors.push(`${label}.references.type 必须是 image 或 video`);
        }
        if (
          !["first_frame", "last_frame", "reference_image", "reference_video"].includes(
            reference.role,
          )
        ) {
          errors.push(`${label}.references.role 不受支持：${reference.role}`);
        }
        const source = String(reference.path || "");
        if (!source) {
          errors.push(`${label}.references.path 不能为空`);
        } else if (!/^https?:\/\//iu.test(source)) {
          const absolutePath = path.resolve(projectDir, source);
          if (!(await fileExists(absolutePath))) {
            errors.push(`${label} 缺少参考素材：${source}`);
          }
        }
      }
    }
    if (Number.isFinite(targetDuration) && Math.abs(sum - targetDuration) > 0.001) {
      errors.push(
        `镜头总时长 ${sum} 秒与 delivery.duration_sec ${targetDuration} 秒不一致`,
      );
    }
  }

  const secretFields = findSecretFields(project);
  if (secretFields.length > 0) {
    errors.push(`项目文件禁止保存密钥字段：${secretFields.join(", ")}`);
  }

  if (project.delivery?.resolution === "1080p") {
    warnings.push("1080p 会显著提高生成成本，请在提交前确认调用预算");
  }
  if (project.brief?.content_type === "documentary") {
    warnings.push("纪录片内容涉及真实事实时，需要单独核验参考来源");
  }
  if (project.delivery?.audio_mode === "post-audio") {
    warnings.push(
      "post-audio 是旧版兼容值；新项目请使用 doubao-tts 或 external-audio",
    );
  }

  return { errors, warnings };
}

export function estimateCalls(project) {
  const shotCount = project.shots.length;
  const minimum =
    shotCount * Number(project.generation.candidates_per_shot || 1);
  const maximum =
    minimum + shotCount * Number(project.generation.max_retries || 0);
  return {
    shot_count: shotCount,
    candidates_per_shot: project.generation.candidates_per_shot,
    max_retries_per_shot: project.generation.max_retries,
    minimum_generation_calls: minimum,
    theoretical_maximum_generation_calls: maximum,
  };
}
