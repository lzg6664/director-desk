"""生成无外部依赖的测试工程，只在独立验收环境运行。"""

from pathlib import Path
import sys

import bpy


def make_sample(folder):
    """建立静态按钮、关键帧动作和有约束的参照对象。禁止覆盖现有样本。"""
    major, minor = bpy.app.version[:2]
    target = folder / f"sample-{major}.{minor}.blend"
    if target.exists():
        raise FileExistsError(target)
    folder.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_cube_add(size=0.05)
    button = bpy.context.object
    button.name = "按钮"
    button["note"] = "保持原样"

    # 参照对象只跟随按钮，不能直接写位置。
    bpy.ops.object.empty_add()
    follower = bpy.context.object
    follower.name = "跟随点"
    follower.constraints.new("COPY_LOCATION").target = button

    bpy.ops.object.camera_add()
    camera = bpy.context.object
    camera.name = "摄影机"
    bpy.context.scene.camera = camera
    for frame, value in [(1, 0), (10, 1), (20, 0)]:
        camera.location.y = value
        camera.keyframe_insert(data_path="location", index=1, frame=frame)
    action = camera.animation_data.action
    action.name = "推进"
    action.pose_markers.new("抵达").frame = 10
    # 只写场景和它引用的数据，避免带入本机窗口布局与文件浏览记录。
    bpy.data.libraries.write(str(target), {bpy.context.scene}, fake_user=True, compress=True)


make_sample(Path(sys.argv[sys.argv.index("--") + 1]).resolve())
