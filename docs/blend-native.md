# 原生 .blend 读写验证

第一阶段提供 Node.js 命令行和可供桌面端调用的模块。打开、列出动作、修改和保存副本都不启动 Blender，也不使用 bpy。当前桌面菜单仍沿用[原有导入流程](blender-import.md)。只有独立验收脚本需要对应版本的 Blender。

## 快速试用

在项目根目录使用 Node.js 22.19 或兼容版本，先按锁文件安装依赖。以下命令用项目自带的测试场景，无需下载人物或其他测试资源。

```powershell
npm run blend -- inspect tests/fixtures/sample-5.3.blend
npm run blend -- inspect tests/fixtures/sample-5.3.blend 推进
node --experimental-test-isolation=none --test tests/blend-native.test.cjs
```

第一次查看物体、局部位置、动作、摄影机和骨架目录。第二次读出推进动作的事件和各条曲线的路径、分量、帧号与数值。5.2 的样本为 `tests/fixtures/sample-5.2.blend`。

以下是完整的 PowerShell 示例。每次运行都会新建独立的输出目录。

```powershell
$dir = Join-Path 'tmp' ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $dir -Force | Out-Null
@'
[
  { "op": "move", "object": "按钮", "location": [0.02, 0, 0] },
  { "op": "key", "action": "推进", "path": "location", "index": 1, "frame": 10, "value": 2 },
  { "op": "duplicate", "action": "推进", "name": "推进副本" }
]
'@ | Set-Content -LiteralPath "$dir/edit.json" -Encoding UTF8
node desktop/blend-native/cli.mjs copy tests/fixtures/sample-5.3.blend "$dir/work.blend" "$dir/edit.json" |
    Set-Content -LiteralPath "$dir/report.json" -Encoding UTF8
node desktop/blend-native/cli.mjs inspect "$dir/work.blend" 推进副本
```

该操作会把按钮移到指定位置，在摄影机 Y 轴曲线第 10 帧将值从 1 改成 2，再将动作连同关键点、控制柄和事件复制为独立资产。新动作可以单独修改，不会自动替换人物正在播放的动作。

## 编辑与保护规则

| 操作 | 支持范围 | 限制 |
| --- | --- | --- |
| `copy` 不传清单 | 读取后按原始文件逐字节复制 | 不生成新的压缩数据 |
| `move` | 物体的三个局部坐标，按 Blender 文件单位填写 | 不代算父级变换。带自身动画、约束、外部链接或库覆盖的对象拒绝直接移动 |
| `key` | 定位一条普通曲线的已有关键帧，平移数值与两侧控制柄 | 使用动作素材内部帧号。路径不唯一、没有对应帧、存在曲线修改器、驱动器或采样点时拒绝修改 |
| `duplicate` | 复制支持的动作块、动作槽、分组、关键帧、事件与简单元数据。重新分配引用，保留未被使用的副本 | 放在清单末尾。含未知结构、外部依赖或复杂自定义属性时拒绝复制 |
| `removeCopy` | 单独使用上次报告中的 `undo` 对象组成单项数组，移除刚新增的动作 | 只撤销新增动作。前面的位移、关键帧编辑保留。工程内容变更后旧记录失效 |

始终写入不存在的新路径。需要已有输出目录和支持硬链接的本地文件系统。先在同目录写临时文件，重新解析并比较，再以硬链接发布，避免并发创建同名文件导致覆盖。失败时删除本次临时文件，保留输入和原有目标。为保留相对路径，实际使用建议将副本放在原件同目录，换目录不会自动搬运外部资源。

入口仅处理 5.2 和 5.3 的 64 位小端新格式。文件及解压后数据各限 512 MiB。修改后保存为未压缩原生文件，大小可能明显增加。未知数据按原有字节保留。当前检查针对允许编辑的字段及其直接依赖，尚未覆盖所有跨对象引用和自定义节点。不能把文件能读回当作所有动画都能在导演台实时播放的证明。

## 验收记录

本轮在 Windows 使用 Node.js 22.19 实施独立编辑。用 Blender 5.2.6 LTS 和 5.3.1 作为外部检查工具，关闭工程脚本执行，不在验收过程中回存原件。9 份输入共得到 11 份检查通过的工作副本。

| 原生格式 | 输入 | 验收结果 |
| --- | --- | --- |
| 5.2 | Handcraft 手势库、Interactions 互动工程 | 分别从 256、130 条增加到 257、131 条。检查右手模型局部位置、食指关键帧、动作槽和事件 |
| 5.3 | 工位模板、已生成的工位镜头 | 均保留 833 个物体。动作从 162、163 条分别增加到 163、164 条 |
| 5.3 | 工程师手指动作库 | 从 128 增至 129 条。原件和副本都只有动作资产，无人物场景 |
| 5.2、5.3 | 两份 Blender 随附模板 | 调整摄影机局部位置后，按文件头对应版本打开，核对场景资产 |
| 5.2、5.3 | 两份自制约束和摄影机样本 | 各检查新增动作和撤销新增动作两个结果。另测独立修改、截断、同名、非法参数和取消 |

对已生成的 5.3 工位镜头另做全程 120 帧的外部测量。键帽中心从 −213 移至 −208 毫米。按水平误差不超过 1 毫米、垂直误差不超过 0.1 毫米判断，原件和副本的接触区间均为第 85 至 101 帧。按钮行程保持 11 毫米。接触时手腕跟随约 5 毫米，前 55 帧手腕位置和全程摄影机矩阵不变。这证明该样本的原生跟随关系在写回后仍然生效。测量由 Blender 完成。

## 复核方法与依赖

测试输入由 [make-native-blend.py](../tests/fixtures/make-native-blend.py) 从空场景生成，包含按钮、跟随点和摄影机。两份独立样本已随测试提供。需要重建时，使用对应版本的可执行程序，输出到新目录。验收脚本接收上方命令生成的报告，也可以依次传入多份同版本报告。

```powershell
& $blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python tests/fixtures/make-native-blend.py -- "$dir/samples"
& $blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python tests/fixtures/verify-native-blend.py -- "$dir/report.json"
```

读写模块在 [desktop/blend-native](../desktop/blend-native) 下。解析依赖锁定在 `@arcue/blend@0.1.0`，因为公开场景接口未保留原始块，只有 [reader.mjs](../desktop/blend-native/reader.mjs) 使用包的内部接口。升级前要检查模块路径、解压、数据块归属和字段偏移，重新运行两种格式的验收。完整工程兼容、导演台内实时求值、原生文件菜单和对外部资源路径的处理仍待后续阶段验证。
