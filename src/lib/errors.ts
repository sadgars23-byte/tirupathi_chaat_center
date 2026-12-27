const APP_ERROR_SYMBOL = Symbol.for("tcc.AppError");

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly [APP_ERROR_SYMBOL] = true;

  constructor(message: string, statusCode = 400, code = "BAD_REQUEST") {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function isAppError(error: unknown): error is AppError {
  if (error instanceof AppError) {
    return true;
  }
  if (typeof error === "object" && error !== null) {
    const record = error as Record<PropertyKey, unknown>;
    return (
      record[APP_ERROR_SYMBOL] === true &&
      typeof record.statusCode === "number" &&
      typeof record.code === "string"
    );
  }
  return false;
}
