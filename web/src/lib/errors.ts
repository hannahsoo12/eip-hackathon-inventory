/** The request reached the server and was refused. Retrying will not help. */
export class RejectedError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** The request never got an answer (no signal, server down). Safe to retry later. */
export class NetworkError extends Error {}
