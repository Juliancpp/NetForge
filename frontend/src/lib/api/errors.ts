export class ApiError extends Error {
  constructor(
    message: string,
    readonly url: string,
    readonly status: number | null = null,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class ApiContractError extends ApiError {
  constructor(url: string, cause: unknown) {
    super("El backend devolvió una respuesta con formato inesperado.", url, null, cause);
    this.name = "ApiContractError";
  }
}
