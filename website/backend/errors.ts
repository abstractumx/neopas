/** An error that is safe to show to API clients: `{error:{code,message}}` with `status`. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const badRequest = (message: string, code = "invalid_request") => new AppError(400, code, message);
/** A feature whose setting is missing: the owner reads which one in the server log; customers read a plain sentence. */
export const notConfigured = (envVar: string, what: string) => {
  console.error(`[config] ${envVar} is not set, so ${what.toLowerCase()} is switched off.`);
  return new AppError(503, "not_configured", `${what} is not available yet. Please try again later.`);
};
