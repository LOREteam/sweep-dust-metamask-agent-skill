import { describe, expect, it, vi } from "vitest";

import { assertBoundedJsonValue, assertPublicHttpsUrl, fetchBoundedJson, readBoundedJsonResponse } from "../src/security/boundedHttp.js";

describe("bounded HTTP reader", () => {
  it.each([
    "https://localhost/rpc",
    "https://service.local/rpc",
    "https://10.0.0.1/rpc",
    "https://127.0.0.1/rpc",
    "https://169.254.169.254/latest/meta-data",
    "https://192.168.1.1/rpc",
    "https://[::1]/rpc",
    "https://[fe80::1]/rpc",
    "https://[fd00::1]/rpc",
    "https://single-label/rpc",
  ])("rejects non-public outbound host %s", (url) => {
    expect(() => assertPublicHttpsUrl(url)).toThrow(/public host/u);
  });

  it("accepts reviewed public HTTPS host shapes", () => {
    expect(assertPublicHttpsUrl("https://api.geckoterminal.com/api/v2/").href)
      .toBe("https://api.geckoterminal.com/api/v2/");
    expect(assertPublicHttpsUrl("https://1.1.1.1/rpc").hostname).toBe("1.1.1.1");
  });
  it("rejects oversized response bodies", async () => {
    await expect(readBoundedJsonResponse({
      text: async () => JSON.stringify({ value: "x".repeat(256) }),
    }, { maxBytes: 64 })).rejects.toMatchObject({ code: "INVARIANT_FAILED" });
  });

  it("rejects excessive records", () => {
    expect(() => assertBoundedJsonValue([{ id: 1 }, { id: 2 }, { id: 3 }], {
      maxRecords: 3,
    })).toThrow("record limit");
  });

  it("rejects unbounded numeric strings", () => {
    expect(() => assertBoundedJsonValue({ amount: "1".repeat(129) }, {
      maxNumericLength: 128,
    })).toThrow("numeric field");
  });

  it("accepts a bounded JSON response", async () => {
    await expect(readBoundedJsonResponse({
      text: async () => JSON.stringify({ balances: [{ amount: "1.25" }] }),
    })).resolves.toEqual({ balances: [{ amount: "1.25" }] });
  });

  it("rejects invalid UTF-8 in streamed provider responses", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([0x7b, 0x22, 0xff, 0x22, 0x7d]));
        controller.close();
      },
    });

    await expect(readBoundedJsonResponse({ body })).rejects.toThrow();
  });

  it("disables redirects and propagates an already-aborted caller signal", async () => {
    const caller = new AbortController();
    caller.abort(new Error("cancelled"));
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      expect(init?.signal?.aborted).toBe(true);
      throw init?.signal?.reason;
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(fetchBoundedJson("https://example.com/data", { signal: caller.signal }))
        .rejects.toThrow("cancelled");
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
