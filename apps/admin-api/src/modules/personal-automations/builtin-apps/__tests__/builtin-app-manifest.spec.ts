import {
  BUILTIN_APP_MANIFEST,
  BUILTIN_APP_MANIFEST_VERSION,
  BUILTIN_APP_ORIGIN,
  buildBuiltinAppManifestView,
  getBuiltinAppDefinition,
  isBuiltinAppCapability,
  reconcileBuiltinAppInstall,
} from "../builtin-app-manifest";

/**
 * Wave 60（R16 净室借鉴）：内置 App 清单纯函数单测（无可变全局、无 IO）。
 */
describe("builtin app manifest", () => {
  it("清单条目的 id / 能力 id 唯一、origin=builtin、不可卸载、版本非空", () => {
    expect(BUILTIN_APP_MANIFEST.length).toBeGreaterThan(0);
    const ids = BUILTIN_APP_MANIFEST.map((app) => app.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const app of BUILTIN_APP_MANIFEST) {
      expect(app.origin).toBe(BUILTIN_APP_ORIGIN);
      expect(app.origin).toBe("builtin");
      expect(app.uninstallable).toBe(false);
      expect(app.version.trim().length).toBeGreaterThan(0);
      const capabilityIds = app.capabilities.map((cap) => cap.id);
      expect(new Set(capabilityIds).size).toBe(capabilityIds.length);
      for (const cap of app.capabilities) {
        expect(cap.requiresSessionBinding).toBe(true);
      }
    }
  });

  it("包含「员工会话定时」内置工具及其三项公开能力", () => {
    const app = getBuiltinAppDefinition("employee-session-scheduler");
    expect(app).not.toBeNull();
    expect(app?.name).toBe("员工会话定时");
    const capabilityIds = app?.capabilities.map((cap) => cap.id) ?? [];
    expect(capabilityIds).toEqual([
      "employee_session_schedule.create",
      "employee_session_schedule.list",
      "employee_session_schedule.cancel",
    ]);
    for (const id of capabilityIds) {
      expect(isBuiltinAppCapability("employee-session-scheduler", id)).toBe(
        true,
      );
    }
    expect(
      isBuiltinAppCapability(
        "employee-session-scheduler",
        "employee_session_schedule.drop",
      ),
    ).toBe(false);
  });

  it("未知 App / 空 id 返回 null 与 false（不抛错）", () => {
    expect(getBuiltinAppDefinition("no-such-app")).toBeNull();
    expect(getBuiltinAppDefinition("")).toBeNull();
    expect(isBuiltinAppCapability("no-such-app", "x")).toBe(false);
  });

  it("版本升级后移除的旧内置项释放为可卸载态（released），清单内仍为 builtin", () => {
    const states = reconcileBuiltinAppInstall([
      "employee-session-scheduler",
      "legacy-scheduler-v0",
      "legacy-scheduler-v0",
    ]);
    expect(states).toEqual([
      {
        appId: "employee-session-scheduler",
        state: "builtin",
        uninstallable: false,
        version: "1.0.0",
      },
      {
        appId: "legacy-scheduler-v0",
        state: "released",
        uninstallable: true,
        version: null,
      },
    ]);
  });

  it("reconcile 对未安装任何旧项的输入仍返回完整清单（随版本安装语义）", () => {
    const states = reconcileBuiltinAppInstall([]);
    expect(states).toHaveLength(BUILTIN_APP_MANIFEST.length);
    expect(states.every((s) => s.state === "builtin")).toBe(true);
  });

  it("manifest 视图是值拷贝：修改返回值不影响清单本体", () => {
    const view = buildBuiltinAppManifestView();
    expect(view.manifestVersion).toBe(BUILTIN_APP_MANIFEST_VERSION);
    (view.apps[0] as { name: string }).name = "tampered";
    (view.apps[0].capabilities[0] as { title: string }).title = "tampered";
    const fresh = buildBuiltinAppManifestView();
    expect(fresh.apps[0].name).toBe("员工会话定时");
    expect(fresh.apps[0].capabilities[0].title).toBe("创建会话定时");
  });

  it("清单数组与条目已冻结（防止运行时意外改写内置清单）", () => {
    expect(Object.isFrozen(BUILTIN_APP_MANIFEST)).toBe(true);
    expect(Object.isFrozen(BUILTIN_APP_MANIFEST[0])).toBe(true);
    expect(Object.isFrozen(BUILTIN_APP_MANIFEST[0].capabilities)).toBe(true);
  });
});
