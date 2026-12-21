import { z } from "zod";
import {
  AppVersionSchema,
  DAY_MS,
  DaySchema,
  ReleaseChannelSchema,
  UsagePlatformSchema,
} from "./model.js";

export const INSTALLATION_NOTICE = "installation-v1";
export const INSTALLATION_RETENTION_DAYS = 90;
export { MAX_DAILY_RELEASES } from "./model.js";
export const HarmonyUsageDeviceFormSchema = z.enum(["tablet", "desktop"]);
export type HarmonyUsageDeviceForm = z.infer<typeof HarmonyUsageDeviceFormSchema>;
export const UsageEvent = z.enum([
  "docx",
  "pdf",
  "design",
  "print",
  "cad",
  "preview",
  "exportFailure",
  "updateAvailable",
  "updateClick",
  "verified",
  "updateFailed",
  "rendererCrash",
  "startup",
]);
export const LiveCounters = z
  .object({
    revision: z.number().int().positive().safe(),
    starts: z.number().int().min(0).max(100000),
    interaction_ms: z.number().int().min(0).max(DAY_MS).optional(),
    features: z.partialRecord(UsageEvent, z.number().int().min(0).max(100000)).optional(),
    startup_ms: z.number().int().min(0).max(3600000).optional(),
    target: AppVersionSchema.nullable().optional(),
  })
  .strict();
export const InstallationUsageSchema = z
  .object({
    schema_version: z.literal(6),
    live: LiveCounters.optional(),
    notice_version: z.literal(INSTALLATION_NOTICE),
    install_id: z.uuid(),
    report_id: z.uuid(),
    day: DaySchema,
    platform: UsagePlatformSchema,
    device_form: HarmonyUsageDeviceFormSchema.optional(),
    app_version: AppVersionSchema,
    release_channel: ReleaseChannelSchema,
    foreground_ms: z.number().int().min(0).max(DAY_MS),
    opened_ms: z.number().int().min(1).max(DAY_MS),
  })
  .strict()
  .refine((v) => (v.live?.interaction_ms ?? 0) <= v.foreground_ms)
  .refine((value) => value.foreground_ms <= value.opened_ms, "Foreground exceeds opened time")
  .refine(
    (value) => !value.device_form || value.platform === "harmonyos",
    "Unexpected device form",
  );
export const INSTALLATION_TERMS = [
  "支持安装明细统计的 Windows 和 macOS 版默认开启该选项。您可在首次使用或统计范围变更的告知页面关闭统计后继续。鸿蒙版默认关闭，须主动勾选。已有关闭选择会保留。您可在帮助 → 软件使用协议 → 使用统计中查看、开启或关闭。",
  "前台活跃时长是本软件窗口可见并聚焦的时间，阅读及前台静置可能计入，锁屏或休眠不计入。软件开启时长包含后台、最小化和锁屏运行时间，扣除休眠。异常退出可能丢失最近一次保存后的时间。",
  "参与后，本机生成随机安装编号。按照北京时间自然日及软件版本累计两类时长，发送安装编号、业务日期、时长、平台、鸿蒙设备类别（平板或电脑）、软件版本、发行渠道及用于重试去重的随机凭据。不发送文档、客户信息、输入内容、文件名、操作时间线、硬件编号或账号信息。",
  "授权管理员可按安装查看数据和导出。明细保存 90 天；连接涉及网络日志，处理方式见下方说明。新版会同步当天累计时长和启动次数，通常每五分钟一次。另行勾选后，还会提交近期交互时长、功能次数、更新目标版本与结果、启动耗时和渲染进程异常次数。旧版报告次日可见，断网时在 7 天内补报。换设备、清除数据或关闭后重新开启可能产生新编号，安装数不能代表实际人数。",
  "关闭后立即停止采集和后续上报，清除本机编号和待发日报；服务器已有记录按 90 天期限处理。您可通过公布的联系方式询问查阅或删除。选择不参与不影响软件的本地功能。",
] as const;
export type InstallationUsage = z.infer<typeof InstallationUsageSchema>;
