import fs from "node:fs/promises";
import path from "node:path";
import { resolveApiKey } from "./credentials.mjs";
import { fileExists, readJson, writeJsonAtomic } from "./io.mjs";

const API_BASE = "https://ark.cn-beijing.volces.com/api/v3";
const POLL_INTERVAL_MS = 15_000;
const TASK_TIMEOUT_MS = 90 * 60 * 1_000;
const TERMINAL_FAILURES = new Set([
  "failed",
  "cancelled",
  "canceled",
  "expired",
]);

const IMAGE_MIME = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function fetchJson(url, options, label) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      signal: options?.signal || AbortSignal.timeout(60_000),
    });
  } catch (error) {
    throw new Error(`${label}网络失败：${error.message}`);
  }
  const responseText = await response.text();
  let data;
  try {
    data = responseText ? JSON.parse(responseText) : {};
  } catch {
    data = { raw: responseText.slice(0, 800) };
  }
  if (!response.ok) {
    const requestId =
      response.headers.get("x-request-id") ||
      response.headers.get("x-tt-logid") ||
      data?.error?.request_id ||
      "未知";
    const message =
      data?.error?.message ||
      data?.message ||
      data?.raw ||
      `HTTP ${response.status}`;
    const error = new Error(
      `${label}失败：HTTP ${response.status}，${message}，request_id=${requestId}`,
    );
    error.httpStatus = response.status;
    throw error;
  }
  return data;
}

async function imageUrl(reference, projectDir) {
  if (/^https?:\/\//iu.test(reference.path)) return reference.path;
  const filename = path.resolve(projectDir, reference.path);
  const extension = path.extname(filename).toLowerCase();
  const mime = IMAGE_MIME[extension];
  if (!mime) throw new Error(`不支持的参考图格式：${reference.path}`);
  const bytes = await fs.readFile(filename);
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

export async function buildTaskPayload(project, shot, projectDir) {
  const content = [{ type: "text", text: shot.prompt }];
  for (const reference of shot.references || []) {
    if (reference.type === "image") {
      content.push({
        type: "image_url",
        image_url: { url: await imageUrl(reference, projectDir) },
        role: reference.role,
      });
      continue;
    }
    if (!/^https?:\/\//iu.test(reference.path)) {
      throw new Error(
        `本地参考视频不能直接嵌入请求，请先提供可访问 URL：${reference.path}`,
      );
    }
    content.push({
      type: "video_url",
      video_url: { url: reference.path },
      role: reference.role,
    });
  }

  const payload = {
    model: project.generation.model,
    content,
    ratio: project.delivery.ratio,
    resolution: project.delivery.resolution,
    duration: shot.duration_sec,
    generate_audio: project.delivery.audio_mode === "native-audio",
    watermark: Boolean(project.generation.watermark),
  };
  if (project.generation.callback_url) {
    payload.callback_url = project.generation.callback_url;
  }
  if (project.generation.return_last_frame) {
    payload.return_last_frame = true;
  }
  return payload;
}

async function submitTask(payload, apiKey, label) {
  let lastError;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      return await fetchJson(
        `${API_BASE}/contents/generations/tasks`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
        label,
      );
    } catch (error) {
      lastError = error;
      if (error.httpStatus !== 429 && error.httpStatus < 500) throw error;
      if (attempt === 6) break;
      const delay = Math.min(15_000 * 2 ** (attempt - 1), 60_000);
      console.log(`[${label}] 暂时不可用，${delay / 1000} 秒后重试。`);
      await wait(delay);
    }
  }
  throw lastError;
}

export async function queryTask(taskId, apiKey) {
  return fetchJson(
    `${API_BASE}/contents/generations/tasks/${encodeURIComponent(taskId)}`,
    {
      headers: { Authorization: `Bearer ${apiKey}` },
    },
    `查询任务 ${taskId}`,
  );
}

function taskVideoUrl(task) {
  return task?.content?.video_url || task?.video_url || null;
}

async function downloadVideo(videoUrl, outputFile) {
  const response = await fetch(videoUrl, {
    signal: AbortSignal.timeout(5 * 60_000),
  });
  if (!response.ok) {
    throw new Error(`视频下载失败：HTTP ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 10_000) {
    throw new Error(`视频下载内容异常，仅 ${bytes.length} 字节`);
  }
  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  const temporary = `${outputFile}.part`;
  await fs.writeFile(temporary, bytes);
  await fs.rename(temporary, outputFile);
  return bytes.length;
}

async function loadState(stateFile, project) {
  if (await fileExists(stateFile)) return readJson(stateFile);
  return {
    schema_version: "1.0",
    model: project.generation.model,
    created_at: new Date().toISOString(),
    actual_submit_calls: 0,
    shots: {},
  };
}

let stateWriteQueue = Promise.resolve();

function saveState(stateFile, state) {
  const snapshot = structuredClone(state);
  snapshot.updated_at = new Date().toISOString();
  stateWriteQueue = stateWriteQueue.then(() =>
    writeJsonAtomic(stateFile, snapshot),
  );
  return stateWriteQueue;
}

async function renderCandidate({
  project,
  shot,
  candidateIndex,
  projectDir,
  apiKey,
  state,
  stateFile,
}) {
  const shotState = (state.shots[shot.id] ??= { candidates: [] });
  const candidate =
    shotState.candidates.find((item) => item.index === candidateIndex) ||
    (() => {
      const item = { index: candidateIndex, attempts: [] };
      shotState.candidates.push(item);
      return item;
    })();
  const outputFile = path.join(
    projectDir,
    "assets",
    "source",
    shot.id,
    `candidate_${String(candidateIndex).padStart(2, "0")}.mp4`,
  );
  candidate.output_file = path.relative(projectDir, outputFile);

  if (await fileExists(outputFile)) {
    const stats = await fs.stat(outputFile);
    if (stats.size >= 10_000) {
      candidate.status = "downloaded";
      await saveState(stateFile, state);
      console.log(`[${shot.id} 候选 ${candidateIndex}] 文件已存在，跳过。`);
      return;
    }
  }

  if (candidate.task_id && TERMINAL_FAILURES.has(candidate.status)) {
    candidate.attempts.push({
      task_id: candidate.task_id,
      status: candidate.status,
      error: candidate.error,
    });
    delete candidate.task_id;
    delete candidate.status;
    delete candidate.error;
  }

  if (!candidate.task_id) {
    const payload = await buildTaskPayload(project, shot, projectDir);
    const response = await submitTask(
      payload,
      apiKey,
      `${shot.id} 候选 ${candidateIndex} 提交`,
    );
    const taskId = response.id || response.task_id;
    if (!taskId) throw new Error("提交响应没有任务 ID");
    candidate.task_id = taskId;
    candidate.status = response.status || "queued";
    candidate.submitted_at = new Date().toISOString();
    state.actual_submit_calls += 1;
    await saveState(stateFile, state);
    console.log(`[${shot.id} 候选 ${candidateIndex}] 已提交。`);
  } else {
    console.log(`[${shot.id} 候选 ${candidateIndex}] 续跑已有任务。`);
  }

  const startedAt = Date.now();
  let lastStatus = null;
  while (Date.now() - startedAt <= TASK_TIMEOUT_MS) {
    const task = await queryTask(candidate.task_id, apiKey);
    const status = String(task.status || "unknown").toLowerCase();
    candidate.status = status;
    candidate.last_checked_at = new Date().toISOString();
    if (status !== lastStatus) {
      console.log(`[${shot.id} 候选 ${candidateIndex}] 状态：${status}`);
      lastStatus = status;
    }
    if (status === "succeeded") {
      const videoUrl = taskVideoUrl(task);
      if (!videoUrl) throw new Error("任务成功但没有 video_url");
      candidate.bytes = await downloadVideo(videoUrl, outputFile);
      candidate.status = "downloaded";
      candidate.downloaded_at = new Date().toISOString();
      if (task?.content?.last_frame_url) {
        candidate.last_frame_url = task.content.last_frame_url;
      }
      await saveState(stateFile, state);
      return;
    }
    if (TERMINAL_FAILURES.has(status)) {
      candidate.error =
        task?.error?.message || task?.message || `任务状态为 ${status}`;
      await saveState(stateFile, state);
      throw new Error(candidate.error);
    }
    await saveState(stateFile, state);
    await wait(POLL_INTERVAL_MS);
  }
  throw new Error("等待超过 90 分钟，任务已保留，可稍后续跑");
}

export async function renderProject(project, projectDir) {
  const credential = await resolveApiKey();
  if (!credential) {
    throw new Error(
      "未找到本地 Seedance 凭据。请先运行 configure-api-key.mjs set seedance 或设置 SEEDANCE_API_KEY",
    );
  }
  const stateFile = path.join(projectDir, "generation-state.json");
  const state = await loadState(stateFile, project);
  const work = [];
  for (const shot of project.shots) {
    for (
      let candidateIndex = 1;
      candidateIndex <= project.generation.candidates_per_shot;
      candidateIndex += 1
    ) {
      work.push({ shot, candidateIndex });
    }
  }
  const failures = [];
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < work.length) {
      const index = nextIndex;
      nextIndex += 1;
      const item = work[index];
      try {
        await renderCandidate({
          project,
          projectDir,
          apiKey: credential.value,
          state,
          stateFile,
          ...item,
        });
      } catch (error) {
        failures.push({
          shot_id: item.shot.id,
          candidate: item.candidateIndex,
          error: error.message,
        });
        console.error(
          `[${item.shot.id} 候选 ${item.candidateIndex}] ${error.message}`,
        );
      }
    }
  }
  await Promise.all(
    Array.from(
      {
        length: Math.min(project.generation.concurrency, work.length),
      },
      () => worker(),
    ),
  );
  await stateWriteQueue;
  return { state, failures };
}

export async function refreshProjectStatus(projectDir) {
  const credential = await resolveApiKey();
  if (!credential) throw new Error("未找到本地 Seedance 凭据");
  const stateFile = path.join(projectDir, "generation-state.json");
  const state = await readJson(stateFile);
  for (const shotState of Object.values(state.shots || {})) {
    for (const candidate of shotState.candidates || []) {
      if (!candidate.task_id || candidate.status === "downloaded") continue;
      const task = await queryTask(candidate.task_id, credential.value);
      candidate.status = String(task.status || "unknown").toLowerCase();
      candidate.last_checked_at = new Date().toISOString();
    }
  }
  await saveState(stateFile, state);
  await stateWriteQueue;
  return state;
}
