import { describe, test, expect, beforeEach, afterEach, mock, spyOn } from "bun:test";
import { mockExit, mockUI } from "./helpers";
import { buildResizeOptions, run, type Deps } from "../src/index";

function makeDeps(overrides: Partial<Deps> = {}): Deps {
  return {
    getApiKey: mock(async () => "fake-key") as any,
    setApiKey: mock(async () => {}) as any,
    resolveFiles: mock(async () => [{ filePath: "/abs/a.png", relativePath: "a.png" }]) as any,
    compressFiles: mock(async () => ({ results: [], failures: [] })) as any,
    register: mock(async () => {}) as any,
    createUI: mock(() => mockUI()) as any,
    mkdirSync: mock(() => undefined) as any,
    setTinifyKey: mock(() => {}) as any,
    registerEnabled: false,
    isTTY: mock(() => false) as any,
    ...overrides,
  };
}

function argv(...args: string[]): string[] {
  return ["bun", "tinify", ...args];
}

describe("buildResizeOptions", () => {
  test("800x600, no method → fit + both dims", () => {
    expect(buildResizeOptions("800x600", undefined)).toEqual({ method: "fit", width: 800, height: 600 });
  });

  test("800x, no method → scale + width only", () => {
    expect(buildResizeOptions("800x", undefined)).toEqual({ method: "scale", width: 800 });
  });

  test("x600, no method → scale + height only", () => {
    expect(buildResizeOptions("x600", undefined)).toEqual({ method: "scale", height: 600 });
  });

  test("800x600 with explicit method overrides default", () => {
    expect(buildResizeOptions("800x600", "cover")).toEqual({ method: "cover", width: 800, height: 600 });
  });

  test("800x with explicit method overrides default", () => {
    expect(buildResizeOptions("800x", "thumb")).toEqual({ method: "thumb", width: 800 });
  });
});

describe("run() — global flags", () => {
  let exitSpy: ReturnType<typeof mockExit>;
  let logSpy: ReturnType<typeof spyOn>;
  let errSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    exitSpy = mockExit();
    logSpy = spyOn(console, "log").mockImplementation(() => {});
    errSpy = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    exitSpy.mockRestore();
    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  test("--version → prints version, exits 0", async () => {
    await expect(run(argv("--version"), makeDeps())).rejects.toThrow("EXIT");
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0][0]).toMatch(/^\d+\.\d+\.\d+/);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  test("--help → prints help, exits 0", async () => {
    await expect(run(argv("--help"), makeDeps())).rejects.toThrow("EXIT");
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0][0]).toContain("Compress images");
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  test("no positional, no subcommand → usage error, exits 1", async () => {
    await expect(run(argv(), makeDeps())).rejects.toThrow("EXIT");
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("Usage:"));
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});

describe("run() — register subcommand", () => {
  let exitSpy: ReturnType<typeof mockExit>;
  let errSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    exitSpy = mockExit();
    errSpy = spyOn(console, "error").mockImplementation(() => {});
    spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    exitSpy.mockRestore();
    errSpy.mockRestore();
  });

  test("register with registerEnabled=false → error, exits 1", async () => {
    const deps = makeDeps({ registerEnabled: false });
    await expect(run(argv("register"), deps)).rejects.toThrow("EXIT");
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("not yet available"));
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(deps.register).not.toHaveBeenCalled();
  });

  test("register with registerEnabled=true → calls deps.register with email+name", async () => {
    const deps = makeDeps({ registerEnabled: true });
    await run(argv("register", "--email=a@b.com", "--name=Alice"), deps);
    expect(deps.register).toHaveBeenCalledWith({ email: "a@b.com", name: "Alice" });
  });
});

describe("run() — config subcommand", () => {
  let exitSpy: ReturnType<typeof mockExit>;
  let logSpy: ReturnType<typeof spyOn>;
  let errSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    exitSpy = mockExit();
    logSpy = spyOn(console, "log").mockImplementation(() => {});
    errSpy = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    exitSpy.mockRestore();
    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  test("config without --key → error, exits 1", async () => {
    const deps = makeDeps();
    await expect(run(argv("config"), deps)).rejects.toThrow("EXIT");
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("config --key="));
    expect(deps.setApiKey).not.toHaveBeenCalled();
  });

  test("config --key=X → saves key, prints confirmation", async () => {
    const deps = makeDeps();
    await run(argv("config", "--key=mykey"), deps);
    expect(deps.setApiKey).toHaveBeenCalledWith("mykey");
    expect(logSpy).toHaveBeenCalledWith("API key saved.");
  });
});

describe("run() — validation", () => {
  let exitSpy: ReturnType<typeof mockExit>;
  let errSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    exitSpy = mockExit();
    errSpy = spyOn(console, "error").mockImplementation(() => {});
    spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    exitSpy.mockRestore();
    errSpy.mockRestore();
  });

  test("invalid --convert format → error, exits 1", async () => {
    await expect(run(argv("a.png", "--convert=tiff"), makeDeps())).rejects.toThrow("EXIT");
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("invalid format: tiff"));
  });

  test("invalid --method → error, exits 1", async () => {
    await expect(run(argv("a.png", "--resize=800x", "--method=stretch"), makeDeps())).rejects.toThrow("EXIT");
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("invalid method: stretch"));
  });

  test("--method without --resize → error, exits 1", async () => {
    await expect(run(argv("a.png", "--method=cover"), makeDeps())).rejects.toThrow("EXIT");
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("--method requires --resize"));
  });
});

describe("run() — orchestration", () => {
  beforeEach(() => {
    spyOn(console, "log").mockImplementation(() => {});
    spyOn(console, "error").mockImplementation(() => {});
  });

  test("non-dry-run path → fetches API key and sets it on tinify", async () => {
    const deps = makeDeps();
    await run(argv("a.png"), deps);
    expect(deps.getApiKey).toHaveBeenCalledTimes(1);
    expect(deps.setTinifyKey).toHaveBeenCalledWith("fake-key");
  });

  test("dry-run → skips API key fetch", async () => {
    const deps = makeDeps();
    await run(argv("a.png", "--dry-run"), deps);
    expect(deps.getApiKey).not.toHaveBeenCalled();
    expect(deps.setTinifyKey).not.toHaveBeenCalled();
    const callOpts = (deps.compressFiles as any).mock.calls[0][1];
    expect(callOpts.dryRun).toBe(true);
  });

  test("--output=local-dir → calls mkdirSync recursively", async () => {
    const deps = makeDeps();
    await run(argv("a.png", "--output=out/sub"), deps);
    expect(deps.mkdirSync).toHaveBeenCalledWith("out/sub", { recursive: true });
    const callOpts = (deps.compressFiles as any).mock.calls[0][1];
    expect(callOpts.output).toBe("out/sub");
  });

  test("--output=s3://... → does NOT call mkdirSync", async () => {
    const deps = makeDeps();
    await run(argv("a.png", "--output=s3://bucket/path/"), deps);
    expect(deps.mkdirSync).not.toHaveBeenCalled();
    const callOpts = (deps.compressFiles as any).mock.calls[0][1];
    expect(callOpts.output).toBe("s3://bucket/path/");
  });

  test("--resize=800x600 (no method) → resize.method = 'fit'", async () => {
    const deps = makeDeps();
    await run(argv("a.png", "--resize=800x600"), deps);
    const callOpts = (deps.compressFiles as any).mock.calls[0][1];
    expect(callOpts.resize).toEqual({ method: "fit", width: 800, height: 600 });
  });

  test("--resize=800x (no method) → resize.method = 'scale'", async () => {
    const deps = makeDeps();
    await run(argv("a.png", "--resize=800x"), deps);
    const callOpts = (deps.compressFiles as any).mock.calls[0][1];
    expect(callOpts.resize).toEqual({ method: "scale", width: 800 });
  });

  test("--resize + --method passes user-specified method through", async () => {
    const deps = makeDeps();
    await run(argv("a.png", "--resize=800x600", "--method=cover"), deps);
    const callOpts = (deps.compressFiles as any).mock.calls[0][1];
    expect(callOpts.resize).toEqual({ method: "cover", width: 800, height: 600 });
  });

  test("--convert passes through to options", async () => {
    const deps = makeDeps();
    await run(argv("a.png", "--convert=webp"), deps);
    const callOpts = (deps.compressFiles as any).mock.calls[0][1];
    expect(callOpts.convert).toBe("webp");
  });

  test("--json → createUI invoked with mode='json'", async () => {
    const deps = makeDeps({ isTTY: (() => true) as any });
    await run(argv("a.png", "--json"), deps);
    expect(deps.createUI).toHaveBeenCalledWith("json", expect.any(Object));
  });

  test("TTY without --json → createUI invoked with mode='tui'", async () => {
    const deps = makeDeps({ isTTY: (() => true) as any });
    await run(argv("a.png"), deps);
    expect(deps.createUI).toHaveBeenCalledWith("tui", expect.objectContaining({ progress: true }));
  });

  test("non-TTY without --json → createUI invoked with mode='json'", async () => {
    const deps = makeDeps({ isTTY: (() => false) as any });
    await run(argv("a.png"), deps);
    expect(deps.createUI).toHaveBeenCalledWith("json", expect.any(Object));
  });

  test("--no-progress propagates to UI options", async () => {
    const deps = makeDeps({ isTTY: (() => true) as any });
    await run(argv("a.png", "--no-progress"), deps);
    expect(deps.createUI).toHaveBeenCalledWith("tui", expect.objectContaining({ progress: false }));
  });

  test("--verbose propagates to UI options", async () => {
    const deps = makeDeps();
    await run(argv("a.png", "--verbose"), deps);
    expect(deps.createUI).toHaveBeenCalledWith("json", expect.objectContaining({ verbose: true }));
  });

  test("dispatches resolved files to compressFiles", async () => {
    const files = [
      { filePath: "/abs/a.png", relativePath: "a.png" },
      { filePath: "/abs/b.png", relativePath: "b.png" },
    ];
    const deps = makeDeps({ resolveFiles: (async () => files) as any });
    await run(argv("a.png", "b.png"), deps);
    const [arg0] = (deps.compressFiles as any).mock.calls[0];
    expect(arg0).toEqual(files);
  });

  test("run with ≥1 file failure → process.exitCode = 1", async () => {
    const prev = process.exitCode;
    process.exitCode = 0;
    const deps = makeDeps({
      compressFiles: (async () => ({
        results: [],
        failures: [{ path: "a.png", message: "boom" }],
      })) as any,
    });
    await run(argv("a.png"), deps);
    expect(process.exitCode).toBe(1);
    process.exitCode = prev;
  });

  test("clean run → does not force exitCode to 1", async () => {
    const prev = process.exitCode;
    process.exitCode = 0;
    await run(argv("a.png"), makeDeps());
    expect(process.exitCode).not.toBe(1);
    process.exitCode = prev;
  });
});
