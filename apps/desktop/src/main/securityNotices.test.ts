import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SecurityNotificationDeps } from "./notifications.js";

const system = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock("electron", () => ({
  Notification: class {
    static isSupported(): boolean {
      return true;
    }
    on = vi.fn();
    show = system.show;
  },
  powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
}));

const { deliverSecurityNotices } = await import("./notifications.js");

/**
 * A notice tells of something that has already happened. Its caller still has to answer: with a new recovery code, for
 * instance, which nobody sees again when the answer is an error.
 */
const NOTICE = { kind: "recovery-kit-reissued", at: "2026-12-24T01:00:00.000Z" } as const;

const recordDelivered = vi.fn();
const send = vi.fn();
const deps = {
  listProfiles: () => [{ id: "profile" }],
  notificationStore: () => ({ recordDelivered }),
  getMainWindow: () => ({ webContents: { send } }),
} as unknown as SecurityNotificationDeps;

const refuse = (): never => {
  throw new Error("refused");
};

describe("a security notice that cannot be delivered", () => {
  beforeEach(() => {
    for (const call of [system.show, recordDelivered, send]) call.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("is still recorded, and the window told, when the system refuses to show it", () => {
    system.show.mockImplementation(refuse);
    expect(() => deliverSecurityNotices(deps, [NOTICE])).not.toThrow();
    expect(recordDelivered).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(console.error).toHaveBeenCalledWith("Security notification could not be shown: refused");
  });

  it("is still shown when the window is gone", () => {
    send.mockImplementation(refuse);
    expect(() => deliverSecurityNotices(deps, [NOTICE])).not.toThrow();
    expect(system.show).toHaveBeenCalledOnce();
  });

  it("is still shown when it cannot be recorded", () => {
    recordDelivered.mockImplementation(refuse);
    expect(() => deliverSecurityNotices(deps, [NOTICE])).not.toThrow();
    expect(system.show).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
});
