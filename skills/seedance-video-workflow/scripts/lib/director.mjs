const STYLE_RULES = {
  "restrained-documentary": [
    "真实纪录片质感",
    "自然光和克制曝光",
    "稳定、缓慢、可感知的摄影机运动",
  ],
  "warm-humanist": [
    "温暖自然光",
    "有人文距离感的真实摄影",
    "避免过度煽情和广告腔",
  ],
  "natural-epic": [
    "真实自然史诗尺度",
    "宏大但不夸张",
    "保持地貌和物理关系稳定",
  ],
  "premium-commercial": [
    "高级商业广告质感",
    "干净构图和精确产品光",
    "材质真实，运动克制",
  ],
  "emotional-cinema": [
    "电影化情绪光线",
    "明确的视觉动机",
    "避免廉价滤镜和夸张慢动作",
  ],
  "bright-social": [
    "明快清晰",
    "前两秒快速建立主体",
    "节奏紧凑但不使用故障转场",
  ],
  "restrained-future": [
    "真实世界为主体的克制未来观察",
    "低饱和冷白或浅青灰",
    "禁止完整HUD、坐标、代码、网格和霓虹赛博朋克",
  ],
  "minimal-tech": [
    "极简科技设计",
    "有限色彩和清晰层级",
    "界面元素稀少且不遮挡主体",
  ],
  "abstract-concept": [
    "抽象但可读的概念视觉",
    "保持单一视觉母题",
    "避免无意义粒子堆叠和随机变形",
  ],
};

function sentenceList(values) {
  return (values || [])
    .map((value) => String(value).trim())
    .filter(Boolean)
    .join("；");
}

export function compileShotPrompt(project, shot) {
  const referenceRule =
    (shot.references || []).length > 0
      ? "严格遵循所提供参考素材的主体、空间、比例与身份特征。"
      : "";
  const styleRules = [
    ...(STYLE_RULES[project.style?.preset] || []),
    ...(project.style?.visual_rules || []),
  ];
  const negativeRules = [
    ...(project.style?.negative_rules || []),
    ...(shot.reject_if || []),
  ];
  const audioRule =
    project.delivery.audio_mode === "native-audio"
      ? "生成与场景匹配、不过度抢占画面的自然声音。"
      : "不生成额外声音。";

  return [
    referenceRule,
    `${shot.duration_sec}秒，${project.delivery.ratio}，单镜头。`,
    `主体：${shot.subject}。`,
    `动作与可见变化：${shot.action}。`,
    `摄影机：${shot.camera}。`,
    shot.lighting ? `光线与色彩：${shot.lighting}。` : "",
    shot.continuity ? `连续性：${shot.continuity}。` : "",
    styleRules.length ? `整体调性：${sentenceList(styleRules)}。` : "",
    shot.must_have?.length
      ? `必须保持：${sentenceList(shot.must_have)}。`
      : "",
    negativeRules.length
      ? `禁止出现：${sentenceList(negativeRules)}。`
      : "",
    audioRule,
    "禁止乱码、意外文字、水印和模型签名。",
  ]
    .filter(Boolean)
    .join("");
}

export function compileDirectorPlan(project) {
  const compiled = structuredClone(project);
  compiled.compiled_at = new Date().toISOString();
  compiled.director_version = "1.0";
  compiled.shots = compiled.shots.map((shot) => ({
    ...shot,
    prompt: String(shot.prompt || "").trim() || compileShotPrompt(compiled, shot),
  }));
  return compiled;
}
