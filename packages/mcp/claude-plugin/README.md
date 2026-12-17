# Tinify for Claude Code

A Claude Code plugin that adds the Tinify MCP server (`@tinify/mcp`): Claude can compress,
convert and resize PNG, JPEG, WebP and AVIF images with Tinify, the API behind TinyPNG.

It needs Node.js 20.12 or later, which runs the server through `npx`, and a Tinify API key
from https://tinypng.com/developers.

## Set up

In Claude Code, run:

```text
/plugin install tinify --marketplace tinify/tinify-tools
```

When you enable the plugin, Claude Code asks for your API key and keeps it in its
credential store. Leave it empty if you saved a key with the Tinify CLI
(`tinify config --key=...`).

To try the plugin from this folder without installing it:

```bash
claude --plugin-dir .
```

## What Claude can do with it

- `tinify_compress`: compress images or folders into new files, optionally converting and
  resizing them. The originals are never changed.
- `tinify_compress_in_place`: replace images with their compressed versions.
- `tinify_status` and `tinify_stop`: follow or stop a job that is still running.
- `tinify_account`: check the key and how many compressions this month has used.

A call waits up to an hour for its job (`TINIFY_MCP_WAIT_SECONDS=3600`). See
[the server's README](../README.md) for its other settings.
