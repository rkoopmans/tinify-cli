.PHONY: build clean release

NAME := tinify
SRC := src/index.ts
DIST := dist

build:
	bun build --compile $(SRC) --outfile $(DIST)/$(NAME)

release: clean
	mkdir -p $(DIST)
	bun build --compile --target=bun-darwin-arm64 $(SRC) --outfile $(DIST)/$(NAME)-darwin-arm64
	bun build --compile --target=bun-darwin-x64  $(SRC) --outfile $(DIST)/$(NAME)-darwin-x64
	bun build --compile --target=bun-linux-arm64 $(SRC) --outfile $(DIST)/$(NAME)-linux-arm64
	bun build --compile --target=bun-linux-x64   $(SRC) --outfile $(DIST)/$(NAME)-linux-x64
	codesign -s - $(DIST)/$(NAME)-darwin-arm64
	codesign -s - $(DIST)/$(NAME)-darwin-x64

clean:
	rm -rf $(DIST)
