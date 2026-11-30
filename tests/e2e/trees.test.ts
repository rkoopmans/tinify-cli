/**
 * Folder trees that differ per OS: nesting, odd names, case, Unicode spellings and
 * symlinks. Each tree is built only where it can exist.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { BUILDS, parseReport } from "./harness";
import { readMarker, writeImage } from "./images";
import { checkedRun, knownBug, setupOnce } from "./known-bug";
import { OS } from "./os";
import { useE2E } from "./setup";
import { buildTree, image, snapshot } from "./trees";

const NFC = "café.png";
const NFD = "café.png";

const markerAt = (path: string) => readMarker(readFileSync(path));
/** The file holds generation 1 of input `id`: compressed once. */
const isResult = (path: string, id: string) => {
  const marker = markerAt(path);
  return marker?.gen === 1 && marker.id === id;
};

/**
 * Reaching one file twice uploads it twice (the bug), and both results are written to it at
 * the same moment, which Windows may refuse for one of them.
 */
const SAME_FILE_TWICE = { codes: [0, 1], known: /EPERM|EACCES|EBUSY/ };

describe.each(BUILDS)("%s", (build) => {
  const e = useE2E(build);
  const uploads = () => e().api.uploads().length;

  test("nested folders, empty folders and non-images: --output mirrors the images only", async () => {
    const s = e().sandbox();
    const root = s.path("root");
    buildTree(root, {
      "a.png": image(),
      "l1/b.jpg": image(),
      "l1/l2/c.webp": image(),
      "l1/l2/l3/d.avif": image(),
      empty: { kind: "dir" },
      "l1/empty2": { kind: "dir" },
      "notes.txt": { kind: "file", text: "notes" },
      "l1/readme.md": { kind: "file", text: "readme" },
    });
    const before = snapshot(root);
    const out = s.path("out");
    const planned = [
      join(out, "a.png"),
      join(out, "l1", "b.jpg"),
      join(out, "l1", "l2", "c.webp"),
      join(out, "l1", "l2", "l3", "d.avif"),
    ];

    const dry = await s.tinify([root, `--output=${out}`, "--dry-run"]);
    expect(
      parseReport(dry.stdout)
        .results.map((r) => r.outputPath)
        .toSorted(),
    ).toEqual(planned.toSorted());
    expect(e().api.requests).toHaveLength(0);

    expect((await s.tinify([root, `--output=${out}`])).code).toBe(0);
    const ids = ["a.png", "l1/b.jpg", "l1/l2/c.webp", "l1/l2/l3/d.avif"];
    for (const [i, path] of planned.entries()) expect(isResult(path, ids[i]!)).toBe(true);
    expect(snapshot(root)).toEqual(before);
    expect(existsSync(join(out, "empty"))).toBe(false);
  });

  test("special characters in names, passed after --", async () => {
    const s = e().sandbox();
    const names = [
      "with space.png",
      "hash#1.png",
      "it's.png",
      "a&b.png",
      "-dash.png",
      "emoji 🎉.png",
    ];
    for (const name of names) writeImage(s.path(name));

    const dry = await s.tinify(["--dry-run", "--", ...names]);
    expect(parseReport(dry.stdout).results).toHaveLength(names.length);
    expect(e().api.requests).toHaveLength(0);

    const { code } = await s.tinify(["--", ...names]);
    expect(code).toBe(0);
    for (const name of names) expect(isResult(s.path(name), name)).toBe(true);
    expect(
      readdirSync(s.work)
        .filter((n) => n !== "home")
        .toSorted(),
    ).toEqual(names.toSorted());
  });

  test.skipIf(OS === "darwin")("NFC and NFD names side by side are separate files", async () => {
    const s = e().sandbox();
    const root = s.path("root");
    buildTree(root, { [NFC]: image(), [NFD]: image() });
    expect((await s.tinify([root])).code).toBe(0);
    expect(uploads()).toBe(2);
    expect(isResult(join(root, NFC), NFC)).toBe(true);
    expect(isResult(join(root, NFD), NFD)).toBe(true);
    expect(readdirSync(root).toSorted()).toEqual([NFC, NFD].toSorted());
  });

  test("hidden files and folders are walked", async () => {
    const s = e().sandbox();
    const root = s.path("root");
    buildTree(root, { ".hidden.png": image(), ".git/x.png": image() });
    expect((await s.tinify([root])).code).toBe(0);
    expect(isResult(join(root, ".hidden.png"), ".hidden.png")).toBe(true);
    expect(isResult(join(root, ".git", "x.png"), ".git/x.png")).toBe(true);
  });

  test.skipIf(OS !== "linux")("a.png and A.png are separate files", async () => {
    const s = e().sandbox();
    const root = s.path("root");
    buildTree(root, { "a.png": image(), "A.png": image() });
    expect((await s.tinify([root])).code).toBe(0);
    expect(uploads()).toBe(2);
    expect(isResult(join(root, "a.png"), "a.png")).toBe(true);
    expect(isResult(join(root, "A.png"), "A.png")).toBe(true);
  });

  test("a folder symlink inside a walked folder isn't followed", async () => {
    const s = e().sandbox();
    const root = s.path("root");
    buildTree(root, {
      "real/a.png": image(),
      link: { kind: "symlink", target: "real", type: "dir" },
    });
    expect((await s.tinify([root])).code).toBe(0);
    expect(uploads()).toBe(1);
  });

  test.skipIf(OS !== "win32")("a junction inside a walked folder isn't followed", async () => {
    const s = e().sandbox();
    const root = s.path("root");
    buildTree(root, { "real/a.png": image(), junc: { kind: "junction", target: "real" } });
    expect((await s.tinify([root])).code).toBe(0);
    expect(uploads()).toBe(1);
  });

  test("a symlink to its own folder ends the walk", async () => {
    const s = e().sandbox();
    const root = s.path("root");
    buildTree(root, { "a.png": image(), loop: { kind: "symlink", target: ".", type: "dir" } });
    expect((await s.tinify([root])).code).toBe(0);
    expect(uploads()).toBe(1);
  });

  test('two symlinks pointing at each other are "not found"', async () => {
    const s = e().sandbox();
    buildTree(s.work, {
      "x.png": { kind: "symlink", target: "y.png", type: "file" },
      "y.png": { kind: "symlink", target: "x.png", type: "file" },
      "a.png": image(),
    });
    const { stderr } = await s.tinify([s.path("x.png"), s.path("a.png")]);
    expect(stderr).toContain("not found");
    expect(isResult(s.path("a.png"), "a.png")).toBe(true);
  });

  test("a few thousand images, dry run", async () => {
    const s = e().sandbox();
    const root = s.path("root");
    for (let folder = 0; folder < 30; folder++) {
      for (let i = 0; i < 100; i++)
        writeImage(join(root, `f${folder}`, `${i}.png`), "png", "x", 200);
    }
    const { code, stdout } = await s.tinify([root, "--dry-run"]);
    expect(code).toBe(0);
    expect(parseReport(stdout).results).toHaveLength(3000);
  });

  describe.skipIf(OS === "linux")("the same file by its folder and a different-case name", () => {
    const setup = setupOnce(async () => {
      const s = e().sandbox();
      const root = s.path("root");
      buildTree(root, { "a.png": image() });
      checkedRun(await s.tinify([root, join(root, "A.PNG")]), SAME_FILE_TWICE);
      if (uploads() === 0) throw new Error("nothing was uploaded");
      return { uploads: uploads() };
    });
    knownBug(
      "files are deduplicated by path string",
      ["darwin", "win32"],
      "is uploaded once",
      () => {
        const v = setup.get();
        if (!v) return;
        expect(v.uploads).toBe(1);
      },
    );
  });

  describe.skipIf(OS !== "darwin")("the same file in NFC and NFD", () => {
    const setup = setupOnce(async () => {
      const s = e().sandbox();
      const root = s.path("root");
      buildTree(root, { [NFD]: image() });
      checkedRun(await s.tinify([root, join(root, NFC)]), SAME_FILE_TWICE);
      if (uploads() === 0) throw new Error("nothing was uploaded");
      return { uploads: uploads() };
    });
    knownBug("files are deduplicated by path string", ["darwin"], "is uploaded once", () => {
      const v = setup.get();
      if (!v) return;
      expect(v.uploads).toBe(1);
    });
  });

  describe("a folder and a symlink to it", () => {
    const setup = setupOnce(async () => {
      const s = e().sandbox();
      buildTree(s.work, {
        "photos/a.png": image(),
        "photos-link": { kind: "symlink", target: "photos", type: "dir" },
      });
      checkedRun(await s.tinify([s.path("photos"), s.path("photos-link")]), SAME_FILE_TWICE);
      if (uploads() === 0) throw new Error("nothing was uploaded");
      return { uploads: uploads() };
    });
    knownBug("to-fix #14", ["linux", "darwin", "win32"], "upload each image once", () => {
      const v = setup.get();
      if (!v) return;
      expect(v.uploads).toBe(1);
    });
  });

  describe("--output inside the input folder, run twice", () => {
    const setup = setupOnce(async () => {
      const s = e().sandbox();
      const photos = s.path("photos");
      buildTree(photos, { "a.png": image(), "b.png": image() });
      const out = `--output=${join(photos, "min")}`;
      checkedRun(await s.tinify([photos, out]), { codes: [0] });
      const afterFirst = uploads();
      // Fixed or not, the second run refuses to replace the first run's results.
      checkedRun(await s.tinify([photos, out]), { codes: [1], known: /already exists/ });
      return {
        secondUploads: uploads() - afterFirst,
        nested: existsSync(join(photos, "min", "min")),
      };
    });
    knownBug(
      "to-fix #13",
      ["linux", "darwin", "win32"],
      "the second run uploads nothing again",
      () => {
        const v = setup.get();
        if (!v) return;
        expect(v.secondUploads).toBe(0);
        expect(v.nested).toBe(false);
      },
    );
  });

  // The rename takes the name on disk, not the argument's spelling.
  test.skipIf(OS === "linux")(
    "compressing a file named in another case keeps its on-disk name",
    async () => {
      const s = e().sandbox();
      const root = s.path("root");
      buildTree(root, { "a.png": image() });
      expect((await s.tinify([join(root, "A.PNG")])).code).toBe(0);
      expect(readdirSync(root)).toEqual(["a.png"]);
      expect(isResult(join(root, "a.png"), "a.png")).toBe(true);
    },
  );

  test.skipIf(OS !== "darwin")(
    "compressing a file named in NFC whose name on disk is NFD keeps its NFD name",
    async () => {
      const s = e().sandbox();
      const root = s.path("root");
      buildTree(root, { [NFD]: image() });
      expect((await s.tinify([join(root, NFC)])).code).toBe(0);
      expect(readdirSync(root)).toEqual([NFD]);
    },
  );
});
