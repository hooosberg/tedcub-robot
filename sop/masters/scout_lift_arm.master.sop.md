---
sop_version: "0.3"
id: scout-lift-arm-master
kind: master
title: "四轮升降移动操作车卧室多高度作业 SOP"
gate: auto
triggers:
  - "卧室"
  - "杂乱"
  - "家庭卧室"
  - "home_bedroom"
  - "bedroom"
  - "书桌"
  - "床头柜"
  - "desk_zone"
  - "bedside_zone"
  - "红杯"
  - "红色杯子"
  - "red_cup"
  - "地毯"
  - "升降"
  - "scout"
  - "scout_lift_arm"
units:
  - "sop://embodied-reflex-core"
  - "sop://scout-lift-arm"
trails_scope:
  - "embodied-*"
  - "scout_lift_arm"
  - "global"
---

# 四轮升降移动操作车多高度作业总控

稀疏激活 `embodied-reflex-core` + `scout-lift-arm` 双单元，协同垂直升降脊柱与 240° LiDAR 完成未知杂乱空间搬运。
