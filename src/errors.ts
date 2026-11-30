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
 * A new result's folder doesn't let this process add files, so the result couldn't be
 * written. Only the images going into that folder fail; the others carry on.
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

/**
 * Writing into an existing image failed after it was opened, so it may be damaged.
 * Carries the cause's errno code, so a full disk (ENOSPC, EDQUOT) still stops the run.
 */
export class PartialWriteError extends Error {
  readonly code: string | undefined;

  constructor(cause: Error) {
    super(`the write failed partway, so the image may be damaged (${cause.message})`);
    this.name = "PartialWriteError";
    this.code = (cause as NodeJS.ErrnoException).code;
  }
}

/**
 * The path of an input leads to another file than the one that was uploaded (a symlink
 * was repointed, or the file replaced) by the time its result was ready. Nothing is
 * written; only that image fails.
 */
export class InputReplacedError extends Error {
  constructor(path: string) {
    super(`${path} is no longer the file that was uploaded; left as it is`);
    this.name = "InputReplacedError";
  }
}
