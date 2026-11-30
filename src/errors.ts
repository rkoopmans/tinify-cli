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

/**
 * A result's folder doesn't let this process add files, so the result couldn't be
 * written. The run stops: the other results going into that folder couldn't be either.
 */
export class FolderNotWritableError extends Error {
  constructor(folder: string, code: string) {
    super(`the folder ${folder} is not writable (${code})`);
    this.name = "FolderNotWritableError";
  }
}

/**
 * A result would replace a file other than its own input: another input, or a file
 * that was already there. tinify never does that; the input is skipped instead.
 */
export class OutputExistsError extends Error {
  constructor(output: string) {
    super(`${output} already exists; refusing to overwrite it`);
    this.name = "OutputExistsError";
  }
}

/** Two inputs would write the same result. The second is skipped. */
export class OutputCollisionError extends Error {
  constructor(output: string, owner: string) {
    super(`output collision: ${output} is also the output of ${owner}; refusing to overwrite it`);
    this.name = "OutputCollisionError";
  }
}
