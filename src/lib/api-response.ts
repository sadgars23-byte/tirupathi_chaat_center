import { NextResponse } from "next/server";
import { isAppError } from "@/lib/errors";

export function jsonOk<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
    },
  });
}

export function handleApiError(error: unknown): NextResponse {
  if (isAppError(error)) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      {
        status: error.statusCode,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  console.error("[API Error]", error);
  return NextResponse.json(
    {
      error: "An unexpected server error occurred. Please try again.",
      code: "INTERNAL_ERROR",
    },
    {
      status: 500,
      headers: { "Cache-Control": "no-store" },
    }
  );
}
