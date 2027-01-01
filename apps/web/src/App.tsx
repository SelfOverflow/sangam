import { isHealthResponse } from "@sangam/shared";
import { useEffect, useState } from "react";

type ApiStatus = "loading" | "connected" | "unreachable";

const DEFAULT_API_URL = "http://localhost:3001";
const HEALTH_TIMEOUT_MS = 5_000;

const STATUS_LABELS: Record<ApiStatus, string> = {
  loading: "Checking API status...",
  connected: "API connected",
  unreachable: "API unreachable",
};

function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_URL;
  const raw =
    typeof configured === "string" && configured.length > 0
      ? configured
      : DEFAULT_API_URL;
  return raw.replace(/\/+$/, "");
}

export function App() {
  const [status, setStatus] = useState<ApiStatus>("loading");

  useEffect(() => {
    let unmounted = false;
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => controller.abort(),
      HEALTH_TIMEOUT_MS,
    );

    const checkHealth = async (): Promise<void> => {
      try {
        const res = await fetch(`${getApiBaseUrl()}/health`, {
          signal: controller.signal,
        });
        if (!res.ok) {
          if (!unmounted) setStatus("unreachable");
          return;
        }
        const body: unknown = await res.json();
        if (!unmounted) {
          setStatus(isHealthResponse(body) ? "connected" : "unreachable");
        }
      } catch {
        if (!unmounted) setStatus("unreachable");
      } finally {
        window.clearTimeout(timer);
      }
    };

    void checkHealth();

    return () => {
      unmounted = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  return (
    <main>
      <h1>Sangam</h1>
      <p role="status">{STATUS_LABELS[status]}</p>
    </main>
  );
}
