---
sop_version: "0.3"
id: diff-rover-arm-master
kind: master
title: "差速轮移动操作车导航与搬运 SOP"
gate: auto
triggers:
  - "移动操作车"
  - "差速"
  - "移动车"
  - "小车"
  - "rover"
  - "diff_rover"
  - "diff_rover_arm"
  - "lab_room"
  - "绕障"
  - "窄缝"
  - "双箱"
  - "红色方块"
  - "绿色投放区"
  - "red_block"
  - "green_zone"
  - "搬运"
  - "投放"
  - "方块"
  - "绿色"
units:
  - "sop://embodied-reflex-core"
  - "sop://diff-rover-arm"
trails_scope:
  - "embodied-*"
  - "diff_rover_arm"
  - "global"
---

# 差速轮移动操作车导航与搬运总控

稀疏激活 `embodied-reflex-core` + `diff-rover-arm` 双单元，以闭环导航与小脑复合技能高效完成跨区抓放。
