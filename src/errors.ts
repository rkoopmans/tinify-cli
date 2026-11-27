/**
 * An error whose message is written for the user. Library code throws it
 * instead of calling `process.exit`; only `main()` decides how the process ends.
 */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
    this.name = "CliError";
  }
}
