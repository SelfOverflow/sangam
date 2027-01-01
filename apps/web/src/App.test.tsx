import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("App", () => {
  it("renders loading state while the health check is pending", () => {
    vi.spyOn(globalThis, "fetch").mockReturnValue(new Promise(() => {}));

    render(<App />);
    expect(screen.getByRole("status").textContent).toMatch(/checking|loading/i);
  });

  it("renders connected state when GET /health returns valid ok JSON", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    render(<App />);
    const status = await screen.findByText(/connected/i);
    expect(status.getAttribute("role")).toBe("status");
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:3001/health",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("renders unreachable state on network rejection", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));

    render(<App />);
    const status = await screen.findByText(/unreachable/i);
    expect(status.getAttribute("role")).toBe("status");
  });

  it("renders unreachable state on non-2xx response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Internal Server Error" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );

    render(<App />);
    const status = await screen.findByText(/unreachable/i);
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).not.toContain("Internal Server Error");
  });

  it("renders unreachable state on invalid JSON", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("not-json", { status: 200 }),
    );

    render(<App />);
    const status = await screen.findByText(/unreachable/i);
    expect(status.getAttribute("role")).toBe("status");
  });

  it("renders unreachable state when payload fails isHealthResponse", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: "degraded" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    render(<App />);
    const status = await screen.findByText(/unreachable/i);
    expect(status.getAttribute("role")).toBe("status");
  });
});
