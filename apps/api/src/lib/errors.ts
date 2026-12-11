export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new AppError(400, "BAD_REQUEST", message, details);
export const unauthorized = (message = "Please sign in.") =>
  new AppError(401, "UNAUTHORIZED", message);
export const forbidden = (message = "Not allowed.") => new AppError(403, "FORBIDDEN", message);
/** Also used for other users' resources: never reveal that something exists. */
export const notFound = (what = "That") => new AppError(404, "NOT_FOUND", `${what} was not found.`);
export const conflict = (code: string, message: string, details?: unknown) =>
  new AppError(409, code, message, details);
export const unavailable = (message: string) => new AppError(503, "UNAVAILABLE", message);
