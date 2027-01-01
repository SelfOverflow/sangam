export interface HealthResponse {
  status: "ok";
}

export interface ErrorResponse {
  error: string;
}

export function isHealthResponse(value: unknown): value is HealthResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    (value as { status: unknown }).status === "ok"
  );
}
