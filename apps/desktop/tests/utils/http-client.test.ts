import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  getApplicationLocale,
  setApplicationLocale,
} from "../../src/i18n/application-locale";
import {
  getAmicalClientHeaders,
  getAmicalClientInfo,
} from "../../src/utils/http-client";

describe("Amical client locale", () => {
  beforeEach(() => {
    setApplicationLocale("en");
  });

  it("uses one application locale for HTTP and gRPC client metadata", () => {
    setApplicationLocale("ja");

    expect(getApplicationLocale()).toBe("ja");
    expect(getAmicalClientHeaders()).toMatchObject({
      "Accept-Language": "ja",
    });
    expect(getAmicalClientInfo()).toMatchObject({
      locale: "ja",
    });
  });

  it("normalizes supported regional locale values", () => {
    expect(setApplicationLocale("ja-JP")).toBe("ja");
    expect(getAmicalClientHeaders()).toMatchObject({
      "Accept-Language": "ja",
    });
  });

  it.each(["ko", "ko-KR", "ko_KR"])(
    "uses Korean for the %s locale",
    (locale) => {
      expect(setApplicationLocale(locale)).toBe("ko");
      expect(getAmicalClientHeaders()).toMatchObject({
        "Accept-Language": "ko",
      });
      expect(getAmicalClientInfo()).toMatchObject({ locale: "ko" });
    },
  );

  it("falls back safely instead of forwarding an unsupported locale", () => {
    expect(setApplicationLocale("not-a-supported-locale")).toBe("en");
    expect(getAmicalClientInfo()).toMatchObject({ locale: "en" });
    expect(getAmicalClientHeaders()).toMatchObject({
      "Accept-Language": "en",
    });
  });
});

describe("Amical client platform", () => {
  const originalPlatform = process.platform;

  afterEach(() => {
    Object.defineProperty(process, "platform", {
      value: originalPlatform,
      configurable: true,
    });
  });

  it.each([
    ["darwin", "macos"],
    ["win32", "windows"],
    ["linux", "linux"],
  ])("sends %s as %s", async (nodePlatform, expected) => {
    Object.defineProperty(process, "platform", {
      value: nodePlatform,
      configurable: true,
    });
    vi.resetModules();
    const client = await import("../../src/utils/http-client");

    expect(client.getAmicalClientInfo().platform).toBe(expected);
    expect(client.getAmicalClientHeaders()["amical-platform"]).toBe(expected);
  });
});
