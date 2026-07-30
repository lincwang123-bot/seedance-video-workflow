# 项目规范

`project.json` 是工作流唯一事实源。不要在脚本里写死镜头或调性。

## 最小结构

```json
{
  "schema_version": "1.0",
  "project": {
    "slug": "example-video",
    "title": "示例视频",
    "created_at": "2026-07-29T00:00:00.000Z"
  },
  "brief": {
    "source": "inline",
    "content": "主体｜发生什么或要讲什么｜希望观众最终记住什么",
    "content_type": "documentary",
    "goal": "remember",
    "audience": "general"
  },
  "style": {
    "preset": "restrained-future",
    "visual_rules": [],
    "negative_rules": []
  },
  "delivery": {
    "duration_sec": 45,
    "ratio": "9:16",
    "resolution": "720p",
    "fps": 30,
    "language": "zh-CN",
    "audio_mode": "doubao-tts",
    "subtitles": true
  },
  "narration": {
    "provider": "doubao-tts",
    "voice_id": "zh_male_ruyayichen_saturn_bigtts",
    "speech_rate": -1,
    "resource_id": "seed-tts-2.0",
    "direction": "沉静、自然、克制，不要播音腔。",
    "segments": [
      {
        "id": "narration_01",
        "start_sec": 0.8,
        "text": "这里是第一段旁白。"
      }
    ]
  },
  "generation": {
    "provider": "seedance",
    "model": "doubao-seedance-2-0-260128",
    "candidates_per_shot": 2,
    "max_retries": 1,
    "concurrency": 1,
    "watermark": false
  },
  "workflow": {
    "review_mode": "auto",
    "paid_submission_confirmed": false
  },
  "assets": {
    "voiceover": null,
    "music": null,
    "subtitles": null
  },
  "shots": []
}
```

## 镜头结构

```json
{
  "id": "shot_01",
  "title": "建立世界",
  "story_role": "hook",
  "duration_sec": 6,
  "subject": "主体和空间",
  "action": "可见变化",
  "camera": "机位、焦段、方向和速度",
  "lighting": "光线和色彩",
  "continuity": "与前后镜头必须保持的内容",
  "must_have": ["硬性必须出现的内容"],
  "reject_if": ["出现即淘汰的内容"],
  "references": [
    {
      "type": "image",
      "path": "assets/references/shot_01.png",
      "role": "first_frame"
    }
  ],
  "prompt": "",
  "selected_candidate": null
}
```

## 约束

- `project.slug` 只允许小写字母、数字和短横线。
- 总镜头时长必须等于 `delivery.duration_sec`。
- 单镜头时长必须为 4–15 秒。
- `resolution` 只允许 `480p`、`720p`、`1080p`。
- `ratio` 只允许 `9:16`、`16:9`、`1:1`。
- `audio_mode` 新项目使用 `doubao-tts`、`native-audio`、`external-audio` 或 `silent`。
- `doubao-tts` 必须提供 `narration.text` 或 `narration.segments`；分段起始时间必须位于成片时长内。
- 豆包 TTS 的 API Key、AppID、Access Token 只保存在本地安全存储或环境变量，不得写入 `narration`。
- `candidates_per_shot` 为 1–3。
- `max_retries` 为 0–2。
- `concurrency` 为 1–3。
- 引用路径必须相对于 `project.json` 所在目录，或使用 HTTP(S) URL。
- API Key、访问令牌和密钥不得出现在此文件。
