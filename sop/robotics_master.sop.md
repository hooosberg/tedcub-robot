---
sop_version: "0.3"
id: robotics-master
kind: master
title: "Tedcub 机器人版具身控制与闭环执行总控"
gate: auto
triggers:
  - "抓取"
  - "抓起来"
  - "方块"
  - "搬运"
  - "放到"
  - "投放"
  - "绕"
  - "箱子"
  - "绿色"
  - "地板"
  - "机器人"
  - "robot"
  - "具身"
  - "巡检"
  - "无人机"
  - "复位"
  - "夹爪"
  - "雷达"
  - "电量"
units:
  - "sop://embodied-reflex-core"
  - "sop://diff-rover-arm"
  - "sop://so101-arm"
  - "sop://scout-lift-arm"
  - "sop://bionic-quadruped"
trails_scope:
  - "embodied-*"
  - "diff_rover_arm"
  - "so101_arm"
  - "scout_lift_arm"
  - "bionic_quadruped"
  - "global"
---

# Tedcub 机器人版具身控制与闭环执行总控

本总控将「通用跨形态具身反射回路」与「各机型本体物理 SOP」稀疏激活到当前控制会话中，确保机器人在未知物理世界中依靠**感知胶囊 + 过程自检 + 闭环小脑 + 试错神经元反哺**实现高鲁棒任务完成。
