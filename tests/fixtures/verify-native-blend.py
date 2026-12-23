"""在独立的 Blender 验收环境只读核对原始工程和导演台工作副本。"""

import json
import math
from pathlib import Path
import sys

import bpy


def require(condition, message):
    """报告不一致的数据。即使解释器关闭断言也要中止验收。"""
    if not condition:
        raise ValueError(message)


def load(path):
    """只读打开文件并记录各类资产的名称。始终禁用工程内脚本。"""
    bpy.ops.wm.open_mainfile(filepath=str(Path(path).resolve()), load_ui=False, use_scripts=False)
    assets = ("objects", "actions", "armatures", "meshes", "materials", "cameras", "collections")
    return {key: sorted(item.name for item in getattr(bpy.data, key)) for key in assets}


def action_data(name):
    """按动作槽遍历真实动画曲线，保留关键点及两侧控制柄。"""
    action = bpy.data.actions[name]
    curves = []
    for layer in action.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                curves.extend(bag.fcurves)
    return {
        "slots": [slot.identifier for slot in action.slots],
        "markers": [(m.name, m.frame) for m in action.pose_markers],
        "curves": [(c.data_path, c.array_index, [
            (tuple(k.co), tuple(k.handle_left), tuple(k.handle_right)) for k in c.keyframe_points
        ]) for c in curves],
    }


def check_key(before, after, edit):
    """确保只修改指定的关键点，原有的事件与其他曲线不变。"""
    path, index = edit["path"], edit["index"]
    old = next(keys for p, i, keys in before["curves"] if (p, i) == (path, index))
    new = next(keys for p, i, keys in after["curves"] if (p, i) == (path, index))
    pos = next(i for i, key in enumerate(old) if key[0][0] == edit["frame"])
    require(math.isclose(old[pos][0][1], edit["previous"], abs_tol=1e-6), "原始关键帧不符")
    require(math.isclose(new[pos][0][1], edit["current"], abs_tol=1e-6), "目标关键帧不符")
    old[pos] = new[pos]
    require(before == after, "其他关键点、曲线、动作槽或事件发生变化")


def verify(report):
    """验证增量编辑并核对新动作的独立性。过程不写入任何工程。"""
    edits = {edit["op"]: edit for edit in report["changes"]}
    expected = load(report["src"])
    version = tuple(bpy.app.version[:2])
    require(version == tuple(bpy.data.version[:2]), "验收程序与原件的主次版本不同")
    key = edits.get("key")
    original = action_data(key["action"]) if key else None
    actual = load(report["destination"])
    require(version == tuple(bpy.data.version[:2]), "保存后格式版本不符")
    if "move" in edits:
        move = edits["move"]
        location = bpy.data.objects[move["object"]].location
        require(math.dist(location, move["location"]) < 1e-6, "物体位置不符")
    if key:
        check_key(original, action_data(key["action"]), key)
    if "duplicate" in edits:
        name, source = edits["duplicate"]["name"], edits["duplicate"]["action"]
        expected["actions"] = sorted(expected["actions"] + [name])
        require(bpy.data.actions[name] != bpy.data.actions[source], "动作未独立")
        require(action_data(name) == action_data(source), "新动作丢失曲线、分组或事件")
    require(expected == actual, "工程资产清单有非预期改动")
    print("NATIVE_OK", bpy.app.version_string, Path(report["destination"]).name,
          len(actual["objects"]), len(actual["actions"]))


for filename in sys.argv[sys.argv.index("--") + 1:]:
    verify(json.loads(Path(filename).read_text(encoding="utf-8-sig")))
