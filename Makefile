.PHONY: build clean release test typecheck lint check

NAME := tinify
SRC := src/index.ts
DIST := dist

build:
	bun build --compile $(SRC) --outfile $(DIST)/$(NAME)

# macOS binaries must be signed to run on Apple Silicon, and codesign only
# exists on macOS, so releases are built there.
release: clean
	@command -v codesign >/dev/null || { echo "release: codesign not found; run this on macOS" >&2; exit 1; }
	mkdir -p $(DIST)
	bun build --compile --target=bun-darwin-arm64 $(SRC) --outfile $(DIST)/$(NAME)-darwin-arm64
	bun build --compile --target=bun-darwin-x64  $(SRC) --outfile $(DIST)/$(NAME)-darwin-x64
	bun build --compile --target=bun-linux-arm64 $(SRC) --outfile $(DIST)/$(NAME)-linux-arm64
	bun build --compile --target=bun-linux-x64   $(SRC) --outfile $(DIST)/$(NAME)-linux-x64
	codesign -s - $(DIST)/$(NAME)-darwin-arm64
	codesign -s - $(DIST)/$(NAME)-darwin-x64
	cd $(DIST) && shasum -a 256 $(NAME)-* > SHA256SUMS

test:
	bun test

typecheck:
	bun run typecheck

lint:
	bun run lint
	bun run format:check

check: typecheck lint test

clean:
	rm -rf $(DIST)
