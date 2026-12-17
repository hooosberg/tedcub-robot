---
sop_version: "0.3"
id: bionic-quadruped-master
kind: master
title: "12-DOF 仿生四足机器狗越障巡检 SOP"
gate: auto
triggers:
  - "四足"
  - "机器狗"
  - "仿生"
  - "越障"
  - "起伏地形"
  - "室外"
  - "坡道"
  - "信标区"
  - "rough_terrain"
  - "terrain"
  - "quadruped"
  - "bionic_quadruped"
  - "碎石"
  - "湿滑"
units:
  - "sop://embodied-reflex-core"
  - "sop://bionic-quadruped"
trails_scope:
  - "embodied-*"
  - "bionic_quadruped"
  - "global"
---

# 12-DOF 仿生四足机器狗越障巡检总控

稀疏激活 `embodied-reflex-core` + `bionic-quadruped` 双单元，以真足底摩擦步态完成非结构化地形导航验收。
