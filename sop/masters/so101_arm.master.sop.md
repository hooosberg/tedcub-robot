---
sop_version: "0.3"
id: so101-arm-master
kind: master
title: "SO-101 工作台固定机械臂作业 SOP"
gate: auto
triggers:
  - "工作台"
  - "工作台机械臂"
  - "机械臂"
  - "so101"
  - "so101_arm"
  - "workbench"
  - "固定臂"
  - "中央障碍"
  - "红色方块"
  - "绿色投放区"
  - "red_block"
  - "green_zone"
  - "搬运"
  - "放置"
  - "投放"
  - "方块"
  - "绿色"
units:
  - "sop://embodied-reflex-core"
  - "sop://so101-arm"
trails_scope:
  - "embodied-*"
  - "so101_arm"
  - "global"
---

# SO-101 工作台固定机械臂作业总控

稀疏激活 `embodied-reflex-core` + `so101-arm` 双单元，以最少步数完成桌面越障搬运与严格裁判验收。
