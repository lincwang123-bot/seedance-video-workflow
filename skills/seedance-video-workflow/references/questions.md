# 选择题流程

一次只问一题。每题优先给三个互斥选项；括号内是写入 `project.json` 的值。

## 1. Seedance API 凭据

发现现有凭据时：

1. 使用现有凭据（`existing`，推荐）
2. 重新本地配置（`reconfigure`）
3. 取消（`cancel`）

未发现凭据时：

1. 保存到 macOS 钥匙串（`keychain`，推荐）
2. 使用环境变量（`environment`）
3. 取消（`cancel`）

## 2. 内容来源

1. 一行结构化简述（`inline`，推荐）
2. 本地文本文件（`file`）
3. URL（`url`）

`inline` 唯一允许的内容输入格式：

```text
主体｜发生什么或要讲什么｜希望观众最终记住什么
```

## 3. 内容类型

第一层：

1. 纪录与知识（进入 A）
2. 品牌与产品（进入 B）
3. 故事与氛围（进入 C）

A：

1. 纪录片（`documentary`，推荐）
2. 知识解说（`explainer`）
3. 文旅介绍（`destination`）

B：

1. 品牌短片（`brand-film`，推荐）
2. 产品宣传（`product-promo`）
3. 活动预告（`event-promo`）

C：

1. 微故事（`micro-story`，推荐）
2. 氛围短片（`mood-film`）
3. 概念视觉（`concept-film`）

## 4. 传播目标

1. 让人理解（`inform`，推荐）
2. 让人记住（`remember`）
3. 让人行动（`act`）

## 5. 目标受众

1. 普通公众（`general`，推荐）
2. 兴趣人群（`enthusiast`）
3. 专业或商业客户（`professional`）

## 6. 时长

第一层：

1. 30 秒（`30`）
2. 45 秒（`45`，推荐）
3. 其他时长（进入第二层）

第二层：

1. 60 秒（`60`，推荐）
2. 90 秒（`90`）
3. 120–180 秒（再让用户选择具体秒数）

## 7. 画幅

1. 竖屏 9:16（`9:16`，短视频推荐）
2. 横屏 16:9（`16:9`）
3. 方形 1:1（`1:1`）

## 8. 调性

第一层：

1. 真实纪录（进入 A，推荐）
2. 电影商业（进入 B）
3. 未来设计（进入 C）

A：

1. 克制纪录片（`restrained-documentary`，推荐）
2. 温暖人文（`warm-humanist`）
3. 自然史诗（`natural-epic`）

B：

1. 高级品牌广告（`premium-commercial`，推荐）
2. 情绪电影（`emotional-cinema`）
3. 明快社交短片（`bright-social`）

C：

1. 克制未来观察（`restrained-future`，推荐）
2. 极简科技（`minimal-tech`）
3. 抽象概念（`abstract-concept`）

## 9. 声音

1. 豆包 TTS 旁白（`doubao-tts`，推荐）
2. Seedance 原生场景声音（`native-audio`）
3. 无声画面（`silent`）

`doubao-tts` 时先检查豆包 TTS 凭据。未发现时：

1. 保存到 macOS 钥匙串（`keychain`，推荐）
2. 使用环境变量（`environment`）
3. 改用 Seedance 原生声音（`native-audio`）

凭据就绪后选择音色：

1. 儒雅逸辰，沉静自然男声（`zh_male_ruyayichen_saturn_bigtts`，推荐）
2. Vivi，自然清晰女声（`zh_female_vv_uranus_bigtts`）
3. 温暖叙事女声（`zh_female_jitangnv_saturn_bigtts`）

再选择语速：

1. 稍慢、留有呼吸（`-5`）
2. 自然流畅（`-1`，推荐）
3. 稍快、信息紧凑（`3`）

旁白文本、情绪指令和各段起始时间由后台导演系统根据内容和调性自动生成，不再向用户提出开放式问题。

## 10. 质量

1. 预览：480p、每镜头 1 个候选、最多重试 1 次（`preview`）
2. 标准：720p、每镜头 2 个候选、最多重试 1 次（`standard`，推荐）
3. 精选：1080p、每镜头 3 个候选、最多重试 2 次（`quality`）

## 11. 审阅模式

1. 后台自动执行，只看成片（`auto`，推荐）
2. 生成前看分镜（`plan-review`）
3. 逐镜头选择候选（`shot-review`）

无论选择哪种模式，付费提交前仍必须做一次调用量确认。
