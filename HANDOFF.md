# codex-relay-guard 1/1 DONE

## 当前进度

基于 0.6.0（`03ac4b4`）完成 0.7.0 的 CLI 本轮核验、分级水位提醒、持久跟进和原窗口定位。已从本地发行包的干净解压目录安装到 Windows Orca 1.4.328。`local.codex-relay-guard` 运行正常，沿用 8 项权限和 10 项设置。接力阶段已清空。

## 已改文件

- `src/cli.ts`、`src/monitor.ts`、`src/protocol.ts`、`src/worker.ts` 增加本轮事件与定位后人工核验。检查完整线程 ID、本机终端实例、任务、日志身份、同目录冲突及当前工作区。旧任务事件不阻塞新一轮，列表不完整时暂停投递，暂时缺席的窗口保留待处理交接。跟进按会话保存，清除只影响本次记录，达标或达到硬上限后移出。
- `src/chat.ts`、`src/desktop.ts` 仅在用户点击定位时核对原 Chat。通过本地索引、当前工作区、原回合和唯一标签父项复核，拒绝歧义、禁用项、过期卡片与回合变化。宿主没有直接选择 Chat 的接口，使用本机 Orca 无截图后台操作，不能确认时只尝试打开工作区。
- `src/panel.tsx`、`src/mobile-view.ts` 统一水位判断与只读提示，桌面分开显示待跟进和近期状态。人工绑定要求两分钟内输入原终端的完整 UUID。启用守护且已到警戒线时，成功核验可能立即触发刹车。
- `src/worker.test.ts`、`src/panel.test.tsx`、`src/panel.check.ts` 增加匿名回归测试和面板场景。`README.md`、`package.json`、`orca-plugin.json` 更新版本及使用说明。`relay.config.json` 已恢复空 stages，和基线一致。

## 验证结果

- 源码与独立 ZIP 解压目录均通过本地 TypeScript 5.9.3 `tsc --noEmit` 和 `orca plugin validate / inspect / test / check`。独立目录先执行 `orca plugin types`。各 247/247 测试、16 个面板场景，0 问题、0 警告。源码目录检查哈希时曾遇到测试报告正在写入，待报告写完单独执行 inspect 通过。验证记录在 `.orca/guard070-source-*` 与 `.orca/guard070-verify-*`。
- `.orca/releases/codex-relay-guard-0.7.0.zip` 共 24 个白名单文件，187293 字节，SHA-256 为 `29CAB5CAD1F3C6C4DBFE4A9EC9C2E79B3425E5B73E97C67A6562854142AF40AB`。文件内容与源码和两份解压副本逐一核对。无开发缓存、交接文件、运行记录或生成类型。清单相对上版仅更改版本和描述。
- `orca plugin list` 显示 0.7.0 为 running，非开发加载，Worker 重启 0 次。安装来源内容哈希与干净目录 inspect 一致，为 `62cc5ca4f0b90408ad770c51e7580d5d6d548372a38b0b065d8c5d9a27d72fd6`。三份本机手机摘要均有自有文件标记、更新时间在一分钟内，无扫描不完整提示。
- 已通过 Git 空白检查。未操作实体手机、向真实代理发送测试消息或实点原 Chat。桌面可见时 Orca 拒绝场景截图，未改变用户窗口状态。模拟验证不代表真实界面选中结果。

## 下一步清单

本阶段无待开发项，无需开新窗口或重复启动接力。日常使用中，定位 Chat 后按标题和会话标识核对原标签。只有实际需要时才回到原会话。不要为验证接力而重复投递。
