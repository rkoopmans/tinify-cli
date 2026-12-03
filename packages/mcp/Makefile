.PHONY: npm clean

NAME := tinify-mcp
SRC := src/index.ts
DIST := dist

# On Windows, Git Bash rewrites arguments that look like POSIX paths before running a
# Windows program: the bundle's shebang `#!/usr/bin/env node` would become
# `#!C:/Program Files/Git/usr/bin/env node`, which npm's .cmd shim can't run. Turn that off.
export MSYS_NO_PATHCONV := 1
export MSYS2_ARG_CONV_EXCL := *

# The npm package: src/ and ../core built into one JavaScript file for Node, and its
# tarball. The dependencies in package.json stay external: npm installs them. Not
# --packages=external, which would leave @tinify/core out too, and it isn't on npm.
# The banner is the shebang that lets npm run it as the `tinify-mcp` command.
# npm packs the README and LICENSE only from this folder, so they're copied from the repo's.
DEPENDENCIES = $(shell bun -p 'Object.keys(require("./package.json").dependencies).join(" ")')

npm:
	bun build --target=node $(addprefix --external=,$(DEPENDENCIES)) --banner="#!/usr/bin/env node" $(SRC) --outfile $(DIST)/$(NAME).mjs
	cp ../../README.md ../../LICENSE .
	mkdir -p $(DIST)/npm
	npm pack --pack-destination $(DIST)/npm

clean:
	rm -rf $(DIST) README.md LICENSE
